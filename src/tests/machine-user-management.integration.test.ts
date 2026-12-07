import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { eq } from "drizzle-orm";
import {
  makeAuthServer,
  signUpAndSignIn,
  type AuthServerHandle,
} from "./helpers/server.js";
import { db } from "../db/index.js";
import { oauthClient, user as userTable } from "../db/auth-schema.js";
import { applications, machineActionEvents } from "../db/schema.js";
import { config } from "../config.js";
import { bootstrap } from "../bootstrap.js";
import { cleanDb } from "./helpers/db.js";

let handle: AuthServerHandle;

beforeAll(async () => {
  handle = await makeAuthServer();
});

afterAll(async () => {
  await handle.cleanup();
});

beforeEach(async () => {
  await cleanDb();
  // Registers auth-service itself as the protected resource machine clients target.
  await bootstrap();
  handle.capture.clear();
});

const originalDeveloper = config.developer;
afterEach(() => {
  (config as unknown as { developer: unknown }).developer = originalDeveloper;
});

let nextIp = 0;

interface Account {
  cookie: string;
  userId: string;
}

async function signInAs(
  email: string,
  role: "user" | "developer" | "admin" | "superadmin",
): Promise<Account> {
  const { cookie } = await signUpAndSignIn(handle, {
    email,
    password: "Password123!",
    name: email,
    remoteAddress: `10.3.0.${++nextIp}`,
  });
  const session = await handle.app.inject({
    method: "GET",
    url: "/api/auth/get-session",
    headers: { cookie },
  });
  const userId = session.json<{ user: { id: string } }>().user.id;
  await db.update(userTable).set({ role }).where(eq(userTable.id, userId));
  return { cookie, userId };
}

interface Reply {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: Record<string, any>;
}

async function call(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  auth: { cookie?: string; token?: string },
  body?: unknown,
): Promise<Reply> {
  const res = await handle.app.inject({
    method,
    url,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(auth.cookie ? { cookie: auth.cookie } : {}),
      ...(auth.token ? { authorization: `Bearer ${auth.token}` } : {}),
    },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  return {
    status: res.statusCode,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    body: res.body ? (JSON.parse(res.body) as Record<string, any>) : {},
  };
}

interface MachineClient {
  id: string;
  slug: string;
  secret: string;
}

async function createMachineClient(
  superadmin: Account,
  slug: string,
  scopes: string[],
): Promise<MachineClient> {
  const created = await call("POST", "/api/admin/applications", superadmin, {
    name: slug,
    slug,
    url: `https://${slug}.example.com`,
    allowedResources: [config.betterAuth.url],
  });
  expect(created.status).toBe(201);
  const id = created.body.application.id as string;
  const granted = await call(
    "PUT",
    `/api/admin/applications/${id}/machine-scopes`,
    superadmin,
    { scopes },
  );
  expect(granted.status).toBe(200);
  return { id, slug, secret: created.body.clientSecret as string };
}

async function machineToken(
  client: MachineClient,
  scope: string,
): Promise<string> {
  const res = await handle.app.inject({
    method: "POST",
    url: "/api/auth/oauth2/token",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization:
        "Basic " +
        Buffer.from(`${client.slug}:${client.secret}`).toString("base64"),
    },
    payload: new URLSearchParams({
      grant_type: "client_credentials",
      scope,
    }).toString(),
  });
  expect(res.statusCode).toBe(200);
  return (JSON.parse(res.body) as { access_token: string }).access_token;
}

async function createDeveloperApp(
  developer: Account,
  slug: string,
  extra: Record<string, unknown> = {},
): Promise<Reply> {
  return call("POST", "/api/developer/applications", developer, {
    name: slug,
    slug,
    isPublic: false,
    ...extra,
  });
}

const ALL_SCOPES = [
  "users:roles:grant",
  "users:limits:manage",
  "applications:mode:write",
  "applications:owned:read",
];

async function boardingClient(superadmin: Account) {
  const client = await createMachineClient(superadmin, "boarding", ALL_SCOPES);
  const set = await call(
    "PUT",
    `/api/admin/applications/${client.id}/grantable-roles`,
    superadmin,
    { roles: ["developer"] },
  );
  expect(set.status).toBe(200);
  return client;
}

describe("grantable roles configuration", () => {
  it("is superadmin-only and capped below the administration roles", async () => {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const admin = await signInAs("admin@example.com", "admin");
    const client = await createMachineClient(superadmin, "boarding", ALL_SCOPES);
    const url = `/api/admin/applications/${client.id}/grantable-roles`;

    expect((await call("PUT", url, admin, { roles: ["developer"] })).status).toBe(
      403,
    );
    for (const role of ["admin", "superadmin", "user"]) {
      expect((await call("PUT", url, superadmin, { roles: [role] })).status).toBe(
        400,
      );
    }
    const ok = await call("PUT", url, superadmin, {
      roles: ["developer", "developer"],
    });
    expect(ok.status).toBe(200);
    expect(ok.body.roles).toEqual(["developer"]);
  });
});

describe("POST /api/internal/users/:userId/roles", () => {
  it("reads the platform roles of a user without changing them", async () => {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const target = await signInAs("target@example.com", "user");
    const client = await boardingClient(superadmin);
    const token = await machineToken(client, "users:roles:grant");
    const url = `/api/internal/users/${target.userId}/roles`;

    const before = await call("GET", url, { token });
    expect(before.status).toBe(200);
    expect(before.body).toEqual({ userId: target.userId, roles: ["user"] });
    expect(await db.select().from(machineActionEvents)).toHaveLength(0);

    await call("POST", url, { token }, { role: "developer", reason: "onboarding" });
    const after = await call("GET", url, { token });
    expect(after.body).toEqual({ userId: target.userId, roles: ["developer"] });

    expect((await call("GET", url, {})).status).toBe(401);
    expect(
      (await call("GET", "/api/internal/users/unknown-user/roles", { token })).status,
    ).toBe(404);
  });

  it("grants a listed role once and audits the change", async () => {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const target = await signInAs("target@example.com", "user");
    const client = await boardingClient(superadmin);
    const token = await machineToken(client, "users:roles:grant");
    const url = `/api/internal/users/${target.userId}/roles`;

    const first = await call("POST", url, { token }, {
      role: "developer",
      reason: "onboarding completed",
    });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ roles: ["developer"], changed: true });
    const [row] = await db
      .select({ role: userTable.role })
      .from(userTable)
      .where(eq(userTable.id, target.userId));
    expect(row?.role).toBe("developer");

    const second = await call("POST", url, { token }, {
      role: "developer",
      reason: "onboarding completed",
    });
    expect(second.body).toMatchObject({ changed: false });

    const audit = await db.select().from(machineActionEvents);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      clientId: "boarding",
      action: "role.grant",
      subjectId: target.userId,
      reason: "onboarding completed",
    });
  });

  it("refuses a role the application is not configured to grant", async () => {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const target = await signInAs("target@example.com", "user");
    const client = await createMachineClient(superadmin, "boarding", ALL_SCOPES);
    const token = await machineToken(client, "users:roles:grant");
    const url = `/api/internal/users/${target.userId}/roles`;

    const unlisted = await call("POST", url, { token }, {
      role: "developer",
      reason: "no allow-list yet",
    });
    expect(unlisted.status).toBe(403);
    expect(unlisted.body.error.code).toBe("PERM_007");

    for (const role of ["admin", "superadmin"]) {
      const refused = await call("POST", url, { token }, { role, reason: "x" });
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe("PERM_007");
    }
    const [row] = await db
      .select({ role: userTable.role })
      .from(userTable)
      .where(eq(userTable.id, target.userId));
    expect(row?.role).toBe("user");
  });

  it("does not turn an administrator into a developer", async () => {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const admin = await signInAs("admin@example.com", "admin");
    const client = await boardingClient(superadmin);
    const token = await machineToken(client, "users:roles:grant");

    const res = await call(
      "POST",
      `/api/internal/users/${admin.userId}/roles`,
      { token },
      { role: "developer", reason: "check" },
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ roles: ["admin"], changed: false });
  });

  it("revokes the role and falls back to a plain user", async () => {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const target = await signInAs("target@example.com", "developer");
    const client = await boardingClient(superadmin);
    const token = await machineToken(client, "users:roles:grant");

    const res = await call(
      "DELETE",
      `/api/internal/users/${target.userId}/roles/developer?reason=abuse`,
      { token },
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ roles: ["user"], changed: true });
  });

  it("needs the scope on the client and a machine token", async () => {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const target = await signInAs("target@example.com", "user");
    const limitsOnly = await createMachineClient(superadmin, "limits-only", [
      "users:limits:manage",
    ]);
    const token = await machineToken(limitsOnly, "users:limits:manage");
    const url = `/api/internal/users/${target.userId}/roles`;
    const body = { role: "developer", reason: "x" };

    expect((await call("POST", url, { token }, body)).status).toBe(403);
    expect((await call("POST", url, {}, body)).status).toBe(401);
    expect((await call("POST", url, { cookie: superadmin.cookie }, body)).status).toBe(
      401,
    );
  });
});

describe("demo application limit", () => {
  it("blocks creation past the user's limit and frees it when raised", async () => {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const developer = await signInAs("dev@example.com", "developer");
    const client = await boardingClient(superadmin);
    const token = await machineToken(client, "users:limits:manage");
    const limits = `/api/internal/users/${developer.userId}/limits`;

    const set = await call("PUT", limits, { token }, {
      maxDemoApps: 1,
      reason: "free tier",
    });
    expect(set.status).toBe(200);
    expect(set.body.maxDemoApps).toMatchObject({ override: 1, effective: 1, used: 0 });

    expect((await createDeveloperApp(developer, "first-app")).status).toBe(201);
    const blocked = await createDeveloperApp(developer, "second-app");
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe("APP_008");
    expect(blocked.body.error.details).toEqual({ limit: 1, current: 1 });

    await call("PUT", limits, { token }, { maxDemoApps: 2, reason: "paid slot" });
    expect((await createDeveloperApp(developer, "second-app")).status).toBe(201);

    const view = await call("GET", limits, { token });
    expect(view.body.maxDemoApps).toMatchObject({ effective: 2, used: 2 });
  });

  it("applies the instance default and lets an override beat it", async () => {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const developer = await signInAs("dev@example.com", "developer");
    const client = await boardingClient(superadmin);
    const token = await machineToken(client, "users:limits:manage");
    (config as unknown as { developer: unknown }).developer = {
      maxDemoApps: 1,
    };

    expect((await createDeveloperApp(developer, "first-app")).status).toBe(201);
    expect((await createDeveloperApp(developer, "second-app")).status).toBe(403);

    await call(
      "PUT",
      `/api/internal/users/${developer.userId}/limits`,
      { token },
      { maxDemoApps: 3, reason: "override" },
    );
    expect((await createDeveloperApp(developer, "second-app")).status).toBe(201);

    await call(
      "PUT",
      `/api/internal/users/${developer.userId}/limits`,
      { token },
      { maxDemoApps: null, reason: "back to default" },
    );
    expect((await createDeveloperApp(developer, "third-app")).status).toBe(403);
  });

  it("lets only one of two parallel creations through at the limit", async () => {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const developer = await signInAs("dev@example.com", "developer");
    const client = await boardingClient(superadmin);
    const token = await machineToken(client, "users:limits:manage");
    await call(
      "PUT",
      `/api/internal/users/${developer.userId}/limits`,
      { token },
      { maxDemoApps: 1, reason: "race" },
    );

    const results = await Promise.all([
      createDeveloperApp(developer, "race-a"),
      createDeveloperApp(developer, "race-b"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 403]);
  });

  it("exempts administrators", async () => {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const admin = await signInAs("admin@example.com", "admin");
    const client = await boardingClient(superadmin);
    const token = await machineToken(client, "users:limits:manage");
    await call(
      "PUT",
      `/api/internal/users/${admin.userId}/limits`,
      { token },
      { maxDemoApps: 0, reason: "exempt check" },
    );
    expect((await createDeveloperApp(admin, "admin-app")).status).toBe(201);
  });

  it("validates the limit and the user", async () => {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const developer = await signInAs("dev@example.com", "developer");
    const client = await boardingClient(superadmin);
    const token = await machineToken(client, "users:limits:manage");

    const negative = await call(
      "PUT",
      `/api/internal/users/${developer.userId}/limits`,
      { token },
      { maxDemoApps: -1, reason: "x" },
    );
    expect(negative.status).toBe(400);
    const unknown = await call(
      "PUT",
      "/api/internal/users/no-such-user/limits",
      { token },
      { maxDemoApps: 1, reason: "x" },
    );
    expect(unknown.status).toBe(404);
  });
});

describe("application state", () => {
  async function setup() {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const developer = await signInAs("dev@example.com", "developer");
    const client = await boardingClient(superadmin);
    const token = await machineToken(client, "applications:mode:write");
    const readToken = await machineToken(client, "applications:owned:read");
    const limitsToken = await machineToken(client, "users:limits:manage");
    const created = await createDeveloperApp(developer, "dev-app", {
      url: "https://dev-app.example.com",
      icon: "https://dev-app.example.com/icon.svg",
    });
    expect(created.status).toBe(201);
    const appId = created.body.application.id as string;
    return { superadmin, developer, token, readToken, limitsToken, appId };
  }

  const mode = (appId: string) => `/api/internal/applications/${appId}/mode`;

  it("lists the applications a user owns with their mode", async () => {
    const { developer, readToken } = await setup();
    const res = await call(
      "GET",
      `/api/internal/users/${developer.userId}/applications`,
      { token: readToken },
    );
    expect(res.status).toBe(200);
    expect(res.body.applications).toEqual([
      expect.objectContaining({
        slug: "dev-app",
        icon: "https://dev-app.example.com/icon.svg",
        url: "https://dev-app.example.com",
        demoMode: true,
        isActive: true,
        suspended: false,
      }),
    ]);
  });

  it("promotes an application to production and audits it", async () => {
    const { developer, token, appId } = await setup();
    const res = await call("PUT", mode(appId), { token }, {
      ownerUserId: developer.userId,
      demoMode: false,
      reason: "slot paid",
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      changed: true,
      application: { demoMode: false, isActive: true },
    });
    const audit = await db.select().from(machineActionEvents);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: "application.state",
      subjectId: appId,
    });

    const again = await call("PUT", mode(appId), { token }, {
      ownerUserId: developer.userId,
      demoMode: false,
      reason: "slot paid",
    });
    expect(again.body.changed).toBe(false);
  });

  it("refuses a user who does not own the application", async () => {
    const { token, appId } = await setup();
    const stranger = await signInAs("stranger@example.com", "developer");
    const res = await call("PUT", mode(appId), { token }, {
      ownerUserId: stranger.userId,
      demoMode: false,
      reason: "not the owner",
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("APP_005");
  });

  it("refuses to put an application back in demo past the owner's limit", async () => {
    const { developer, token, limitsToken, appId } = await setup();
    const limits = `/api/internal/users/${developer.userId}/limits`;
    await call("PUT", limits, { token: limitsToken }, {
      maxDemoApps: 1,
      reason: "free tier",
    });
    await call("PUT", mode(appId), { token }, {
      ownerUserId: developer.userId,
      demoMode: false,
      reason: "slot paid",
    });
    expect((await createDeveloperApp(developer, "second-app")).status).toBe(201);

    const refused = await call("PUT", mode(appId), { token }, {
      ownerUserId: developer.userId,
      demoMode: true,
      reason: "back to demo",
    });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe("APP_008");
    const [row] = await db
      .select({ demoMode: applications.demoMode })
      .from(applications)
      .where(eq(applications.id, appId));
    expect(row?.demoMode).toBe(false);

    await call("PUT", limits, { token: limitsToken }, {
      maxDemoApps: 2,
      reason: "extra demo slot",
    });
    const allowed = await call("PUT", mode(appId), { token }, {
      ownerUserId: developer.userId,
      demoMode: true,
      reason: "back to demo",
    });
    expect(allowed.status).toBe(200);
    expect(allowed.body.application.demoMode).toBe(true);
  });

  it("suspends an application the owner cannot re-enable", async () => {
    const { developer, token, appId } = await setup();
    const suspended = await call("PUT", mode(appId), { token }, {
      ownerUserId: developer.userId,
      suspended: true,
      reason: "renewal unpaid",
    });
    expect(suspended.status).toBe(200);
    expect(suspended.body.application).toMatchObject({
      isActive: false,
      suspended: true,
    });
    const [client] = await db
      .select({ disabled: oauthClient.disabled })
      .from(oauthClient)
      .where(eq(oauthClient.clientId, "dev-app"));
    expect(client?.disabled).toBe(true);

    const reenable = await call(
      "PATCH",
      `/api/developer/applications/${appId}`,
      developer,
      { isActive: true },
    );
    expect(reenable.status).toBe(403);
    expect(reenable.body.error.code).toBe("APP_009");
    const rename = await call(
      "PATCH",
      `/api/developer/applications/${appId}`,
      developer,
      { name: "Renamed" },
    );
    expect(rename.status).toBe(200);

    const lifted = await call("PUT", mode(appId), { token }, {
      ownerUserId: developer.userId,
      suspended: false,
      reason: "renewal paid",
    });
    expect(lifted.body.application).toMatchObject({
      isActive: true,
      suspended: false,
    });
    const [after] = await db
      .select({ disabled: oauthClient.disabled })
      .from(oauthClient)
      .where(eq(oauthClient.clientId, "dev-app"));
    expect(after?.disabled).toBe(false);
  });

  it("needs a state to change", async () => {
    const { developer, token, appId } = await setup();
    const res = await call("PUT", mode(appId), { token }, {
      ownerUserId: developer.userId,
      reason: "nothing",
    });
    expect(res.status).toBe(400);
  });
});

describe("owned application detail", () => {
  async function setup() {
    const superadmin = await signInAs("root@example.com", "superadmin");
    const developer = await signInAs("dev@example.com", "developer");
    const client = await boardingClient(superadmin);
    const readToken = await machineToken(client, "applications:owned:read");
    const created = await createDeveloperApp(developer, "detail-app", {
      name: "Detail app",
      description: "Customer relations for the team.",
      url: "https://detail.example.com",
      icon: "https://detail.example.com/icon.svg",
      allowRegister: true,
      isMfaRequired: true,
      resourceSharingEnabled: true,
    });
    expect(created.status).toBe(201);
    const appId = created.body.application.id as string;
    return { superadmin, developer, readToken, appId };
  }

  const detail = (userId: string, appId: string) =>
    `/api/internal/users/${userId}/applications/${appId}`;

  it("returns the owner-facing detail without secrets", async () => {
    const { developer, readToken, appId } = await setup();
    const res = await call("GET", detail(developer.userId, appId), {
      token: readToken,
    });
    expect(res.status).toBe(200);
    expect(res.body.application).toMatchObject({
      id: appId,
      slug: "detail-app",
      name: "Detail app",
      description: "Customer relations for the team.",
      url: "https://detail.example.com",
      icon: "https://detail.example.com/icon.svg",
      demoMode: true,
      isActive: true,
      isPublic: false,
      isInternal: false,
      allowRegister: true,
      isMfaRequired: true,
      skipConsent: false,
      billingMode: "none",
      resourceSharingEnabled: true,
      teamsEnabled: false,
      autoShareRelayModels: false,
      suspended: false,
    });
    expect(res.body.application.createdAt).toBeTypeOf("string");
    expect(res.body.application.updatedAt).toBeTypeOf("string");
    expect(res.body.application).not.toHaveProperty("resourceWebhookSecret");
    expect(res.body.application).not.toHaveProperty("clientSecret");
  });

  it("hides applications the user does not own", async () => {
    const { readToken, appId } = await setup();
    const other = await signInAs("other@example.com", "developer");
    const res = await call("GET", detail(other.userId, appId), {
      token: readToken,
    });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("APP_002");
  });

  it("answers 404 for an unknown application", async () => {
    const { developer, readToken } = await setup();
    const res = await call(
      "GET",
      detail(developer.userId, "00000000-0000-4000-8000-000000000000"),
      { token: readToken },
    );
    expect(res.status).toBe(404);
  });

  it("requires the owned-applications scope", async () => {
    const { superadmin, developer, appId } = await setup();
    const client = await createMachineClient(superadmin, "other-client", [
      "applications:mode:write",
    ]);
    const token = await machineToken(client, "applications:mode:write");
    const res = await call("GET", detail(developer.userId, appId), { token });
    expect(res.status).toBe(403);
  });
});
