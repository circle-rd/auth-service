import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  beforeEach,
} from "vitest";
import type * as BetterAuthModule from "better-auth";
import { applicationRoutes } from "../routes/admin/applications.js";
import { createTestApp } from "./helpers/app.js";
import { db } from "../db/index.js";
import {
  applications,
  appRoles,
  subscriptionPlans,
  userApplications,
  userAppRoles,
  userSubscriptions,
} from "../db/schema.js";
import { oauthClient, user as userTable } from "../db/auth-schema.js";
import { and, eq } from "drizzle-orm";
import { cleanDb, ensureUser } from "./helpers/db.js";
import { makeAdminSession, makeSuperadminSession } from "./helpers/auth.js";
import { auth } from "../auth.js";
import { reconcileTokenAuthMethod } from "../compat/token-auth.js";

// ── Mocks ──────────────────────────────────────────────────────────────────

vi.mock("better-auth/node", () => ({ fromNodeHeaders: vi.fn(() => ({})) }));
// `generateId` feeds the `oauth_client` primary key, so a constant would make a
// test that creates two applications collide on that key.
let generatedIds = 0;
vi.mock("better-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof BetterAuthModule>();
  return { ...actual, generateId: vi.fn(() => `mock-oauth-id-${++generatedIds}`) };
});

// ── App ────────────────────────────────────────────────────────────────────

const app = createTestApp();

beforeAll(async () => {
  await app.register(applicationRoutes);
  await app.ready();
});

afterAll(() => app.close());

beforeEach(async () => {
  await cleanDb();
  vi.restoreAllMocks();
});

// ── Helpers ────────────────────────────────────────────────────────────────

type SessionLike = ReturnType<typeof auth.api.getSession> extends Promise<infer T> ? T : never;

function asAdmin() {
  vi.spyOn(auth.api, "getSession").mockResolvedValue(
    makeSuperadminSession() as unknown as SessionLike,
  );
}

async function createApp(slug = "test-app") {
  asAdmin();
  await ensureUser("superadmin-1", "superadmin");
  const res = await app.inject({
    method: "POST",
    url: "/",
    payload: {
      name: "Test App",
      slug,
      isPublic: false,
    },
  });
  return res;
}

/** Create an application as the given session and return the created row id. */
async function createAppAs(
  session: SessionLike,
  slug: string,
): Promise<string> {
  vi.spyOn(auth.api, "getSession").mockResolvedValue(session);
  if (!session) throw new Error("createAppAs requires a session");
  await ensureUser(
    session.user.id,
    (session.user as { role?: string | null }).role ?? "user",
  );
  const res = await app.inject({
    method: "POST",
    url: "/",
    payload: { name: "Test App", slug, isPublic: false },
  });
  expect(res.statusCode).toBe(201);
  return res.json<{ application: { id: string } }>().application.id;
}

function asSession(session: ReturnType<typeof makeAdminSession>) {
  return session as unknown as SessionLike;
}

/** Seed a global-role user row so it can be the caller of a request. */
async function seedUser(id: string, role: string, email = `${id}@example.com`) {
  await db.insert(userTable).values({
    id,
    name: id,
    email,
    emailVerified: true,
    role,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("applicationRoutes integration", () => {
  it("401 when not authenticated", async () => {
    vi.spyOn(auth.api, "getSession").mockResolvedValue(null);
    const res = await app.inject({ method: "GET", url: "/" });
    expect(res.statusCode).toBe(401);
  });

  it("GET / → returns empty list initially", async () => {
    asAdmin();
    const res = await app.inject({ method: "GET", url: "/" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ applications: unknown[] }>();
    expect(body.applications).toHaveLength(0);
  });

  it("POST / → creates an application with default roles and plan", async () => {
    const res = await createApp("my-app");
    expect(res.statusCode).toBe(201);
    const body = res.json<{ application: { id: string; slug: string }; clientId: string; clientSecret: string }>();
    expect(body.application.slug).toBe("my-app");
    expect(body.clientId).toBe("my-app");
    expect(body.clientSecret).toBeTruthy();

    // Verify default roles were created
    const roles = await db
      .select()
      .from(appRoles)
      .where(eq(appRoles.applicationId, body.application.id));
    expect(roles).toHaveLength(3);
    const roleNames = roles.map((r) => r.name).sort();
    expect(roleNames).toEqual(["admin", "guest", "user"]);
    expect(roles.find((r) => r.name === "user")?.isDefault).toBe(true);
    expect(roles.find((r) => r.name === "guest")?.isDefault).toBe(false);

    // Verify default plan was created
    const plans = await db
      .select()
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.applicationId, body.application.id));
    expect(plans).toHaveLength(1);
    expect(plans[0]!.name).toBe("free");
    expect(plans[0]!.isDefault).toBe(true);
  });

  it("POST / → a confidential app may request its own billing and consumption scopes, never the wallet's", async () => {
    const res = await createApp("scoped-app");
    expect(res.statusCode).toBe(201);
    const [client] = await db
      .select({ scopes: oauthClient.clientCredentialsScopes })
      .from(oauthClient)
      .where(eq(oauthClient.clientId, "scoped-app"));
    expect([...(client?.scopes ?? [])].sort()).toEqual([
      "billing:read",
      "consumption:read",
      "consumption:write",
      "m2m",
      "resources:validate",
    ]);
  });

  it("POST / → a public app has no machine scope", async () => {
    asAdmin();
    await ensureUser("superadmin-1", "superadmin");
    await app.inject({
      method: "POST",
      url: "/",
      payload: { name: "Public Scopes", slug: "pub-scopes", isPublic: true },
    });
    const [client] = await db
      .select({ scopes: oauthClient.clientCredentialsScopes })
      .from(oauthClient)
      .where(eq(oauthClient.clientId, "pub-scopes"));
    expect(client?.scopes).toEqual([]);
  });

  it("POST / starts in demo mode and only a PATCH switches it to production", async () => {
    const created = await createApp("demo-flag");
    expect(created.statusCode).toBe(201);
    const id = created.json<{ application: { id: string } }>().application.id;
    expect(
      created.json<{ application: { demoMode: boolean } }>().application.demoMode,
    ).toBe(true);

    const production = await app.inject({
      method: "PATCH",
      url: `/${id}`,
      payload: { demoMode: false },
    });
    expect(production.statusCode).toBe(200);
    expect(
      production.json<{ application: { demoMode: boolean } }>().application
        .demoMode,
    ).toBe(false);

    const [row] = await db
      .select({ demoMode: applications.demoMode })
      .from(applications)
      .where(eq(applications.id, id));
    expect(row?.demoMode).toBe(false);
  });

  it("POST and PATCH / round-trip the per-application resource sharing flag", async () => {
    asAdmin();
    await ensureUser("superadmin-1", "superadmin");
    const created = await app.inject({
      method: "POST",
      url: "/",
      payload: {
        name: "Sharing App",
        slug: "sharing-app",
        isPublic: false,
        resourceSharingEnabled: true,
      },
    });
    expect(created.statusCode).toBe(201);
    const createdBody = created.json<{
      application: { id: string; resourceSharingEnabled: boolean };
    }>();
    expect(createdBody.application.resourceSharingEnabled).toBe(true);

    const id = createdBody.application.id;
    const read = await app.inject({ method: "GET", url: `/${id}` });
    expect(
      read.json<{ application: { resourceSharingEnabled: boolean } }>()
        .application.resourceSharingEnabled,
    ).toBe(true);

    const disabled = await app.inject({
      method: "PATCH",
      url: `/${id}`,
      payload: { resourceSharingEnabled: false },
    });
    expect(disabled.statusCode).toBe(200);
    expect(
      disabled.json<{ application: { resourceSharingEnabled: boolean } }>()
        .application.resourceSharingEnabled,
    ).toBe(false);

    // A patch omitting the flag must not reset it to the create-time default.
    const renamed = await app.inject({
      method: "PATCH",
      url: `/${id}`,
      payload: { name: "Renamed Sharing App" },
    });
    expect(
      renamed.json<{ application: { resourceSharingEnabled: boolean } }>()
        .application.resourceSharingEnabled,
    ).toBe(false);

    const defaulted = await app.inject({
      method: "POST",
      url: "/",
      payload: { name: "Plain App", slug: "plain-app", isPublic: false },
    });
    expect(
      defaulted.json<{ application: { resourceSharingEnabled: boolean } }>()
        .application.resourceSharingEnabled,
    ).toBe(false);
  });

  it("POST / → 409 on duplicate slug", async () => {
    await createApp("dup-slug");
    asAdmin();
    const res = await app.inject({
      method: "POST",
      url: "/",
      payload: { name: "Another", slug: "dup-slug" },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("APP_003");
  });

  it("POST / → public app has no clientSecret", async () => {
    asAdmin();
    await ensureUser("superadmin-1", "superadmin");
    const res = await app.inject({
      method: "POST",
      url: "/",
      payload: { name: "Public App", slug: "pub-app", isPublic: true },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<{ clientSecret?: string }>();
    expect(body.clientSecret).toBeUndefined();
  });

  it("POST / → stores PKCE and token endpoint authentication settings", async () => {
    asAdmin();
    await ensureUser("superadmin-1", "superadmin");
    const res = await app.inject({
      method: "POST",
      url: "/",
      payload: {
        name: "Conformance App",
        slug: "conformance-app",
        requirePKCE: false,
        tokenEndpointAuthMethod: "client_secret_post",
      },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<{
      application: {
        requirePKCE: boolean;
        tokenEndpointAuthMethod: string;
      };
    }>();
    expect(body.application.requirePKCE).toBe(false);
    expect(body.application.tokenEndpointAuthMethod).toBe(
      "client_secret_post",
    );

    const [client] = await db
      .select({
        requirePKCE: oauthClient.requirePKCE,
        method: oauthClient.tokenEndpointAuthMethod,
        metadata: oauthClient.metadata,
      })
      .from(oauthClient)
      .where(eq(oauthClient.clientId, "conformance-app"));
    expect(client?.requirePKCE).toBe(false);
    expect(client?.method).toBe("client_secret_post");
    expect(
      (client?.metadata as Record<string, string>)
        .tokenEndpointAuthMethodExplicit,
    ).toBe("true");
  });

  it("POST / → public clients cannot disable PKCE or choose a secret auth method", async () => {
    asAdmin();
    await ensureUser("superadmin-1", "superadmin");
    const noPkce = await app.inject({
      method: "POST",
      url: "/",
      payload: {
        name: "Public No PKCE",
        slug: "public-no-pkce",
        isPublic: true,
        requirePKCE: false,
      },
    });
    expect(noPkce.statusCode).toBe(400);

    const method = await app.inject({
      method: "POST",
      url: "/",
      payload: {
        name: "Public Method",
        slug: "public-method",
        isPublic: true,
        tokenEndpointAuthMethod: "client_secret_post",
      },
    });
    expect(method.statusCode).toBe(400);
  });

  it("PATCH /:id → updates PKCE and token endpoint authentication settings", async () => {
    const created = await createApp("patch-oauth-settings");
    const appId = created.json<{ application: { id: string } }>().application.id;

    asAdmin();
    const res = await app.inject({
      method: "PATCH",
      url: `/${appId}`,
      payload: {
        requirePKCE: false,
        tokenEndpointAuthMethod: "client_secret_post",
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      application: {
        requirePKCE: boolean;
        tokenEndpointAuthMethod: string;
      };
    }>();
    expect(body.application.requirePKCE).toBe(false);
    expect(body.application.tokenEndpointAuthMethod).toBe(
      "client_secret_post",
    );

    const [client] = await db
      .select({
        requirePKCE: oauthClient.requirePKCE,
        method: oauthClient.tokenEndpointAuthMethod,
      })
      .from(oauthClient)
      .where(eq(oauthClient.clientId, "patch-oauth-settings"));
    expect(client?.requirePKCE).toBe(false);
    expect(client?.method).toBe("client_secret_post");
  });

  it("PATCH /:id → an explicit token auth choice survives reconciliation", async () => {
    asAdmin();
    await ensureUser("superadmin-1", "superadmin");
    const created = await app.inject({
      method: "POST",
      url: "/",
      payload: {
        name: "Explicit Auth",
        slug: "explicit-auth",
      },
    });
    const appId = created.json<{ application: { id: string } }>().application.id;

    const patched = await app.inject({
      method: "PATCH",
      url: `/${appId}`,
      payload: { tokenEndpointAuthMethod: "client_secret_post" },
    });
    expect(patched.statusCode).toBe(200);

    await reconcileTokenAuthMethod();

    const [client] = await db
      .select({
        method: oauthClient.tokenEndpointAuthMethod,
        metadata: oauthClient.metadata,
      })
      .from(oauthClient)
      .where(eq(oauthClient.clientId, "explicit-auth"));
    expect(client?.method).toBe("client_secret_post");
    expect(
      (client?.metadata as Record<string, string>)
        .tokenEndpointAuthMethodExplicit,
    ).toBe("true");
  });

  it("PATCH /:id → public clients cannot disable PKCE", async () => {
    asAdmin();
    await ensureUser("superadmin-1", "superadmin");
    const created = await app.inject({
      method: "POST",
      url: "/",
      payload: { name: "Public Patch", slug: "public-patch", isPublic: true },
    });
    const appId = created.json<{ application: { id: string } }>().application.id;

    const res = await app.inject({
      method: "PATCH",
      url: `/${appId}`,
      payload: { requirePKCE: false },
    });
    expect(res.statusCode).toBe(400);
  });

  it("POST / auto-assigns superadmins to new app", async () => {
    // Seed a superadmin and make it the creator, as a real caller always is.
    await seedUser("sa-1", "superadmin", "sa@example.com");

    const appId = await createAppAs(
      asSession(makeSuperadminSession("sa-1")),
      "sa-app",
    );

    // The superadmin should have access to the app
    const access = await db
      .select()
      .from(userApplications)
      .where(eq(userApplications.applicationId, appId));
    expect(access).toHaveLength(1);
    expect(access[0]!.userId).toBe("sa-1");
    expect(access[0]!.isActive).toBe(true);
  });

  it("POST / → the superadmin creator is attached exactly once", async () => {
    // The creator is itself a superadmin, so it is listed by the superadmin
    // query AND added as creator: the two must collapse into one set of rows.
    await seedUser("sa-1", "superadmin", "sa@example.com");
    const appId = await createAppAs(
      asSession(makeSuperadminSession("sa-1")),
      "sa-self",
    );

    const access = await db
      .select()
      .from(userApplications)
      .where(eq(userApplications.applicationId, appId));
    const roles = await db
      .select()
      .from(userAppRoles)
      .where(eq(userAppRoles.applicationId, appId));
    const subs = await db
      .select()
      .from(userSubscriptions)
      .where(eq(userSubscriptions.applicationId, appId));

    expect(access).toHaveLength(1);
    expect(roles).toHaveLength(1);
    expect(subs).toHaveLength(1);
    expect(access[0]!.userId).toBe("sa-1");
  });

  it("POST / → attaches the admin creator with the app admin role and free plan", async () => {
    await seedUser("admin-1", "admin");

    const appId = await createAppAs(
      asSession(makeAdminSession("admin-1")),
      "admin-app",
    );

    const [freePlan] = await db
      .select({ id: subscriptionPlans.id })
      .from(subscriptionPlans)
      .where(eq(subscriptionPlans.applicationId, appId));

    // Access row: active, on the free plan.
    const access = await db
      .select()
      .from(userApplications)
      .where(eq(userApplications.applicationId, appId));
    expect(access).toHaveLength(1);
    expect(access[0]!.userId).toBe("admin-1");
    expect(access[0]!.isActive).toBe(true);
    expect(access[0]!.subscriptionPlanId).toBe(freePlan!.id);

    // Application role: the `admin` one, not the default `user`.
    const roles = await db
      .select({ name: appRoles.name })
      .from(userAppRoles)
      .innerJoin(appRoles, eq(userAppRoles.roleId, appRoles.id))
      .where(eq(userAppRoles.applicationId, appId));
    expect(roles).toHaveLength(1);
    expect(roles[0]!.name).toBe("admin");

    // Subscription: the free plan.
    const subs = await db
      .select()
      .from(userSubscriptions)
      .where(eq(userSubscriptions.applicationId, appId));
    expect(subs).toHaveLength(1);
    expect(subs[0]!.userId).toBe("admin-1");
    expect(subs[0]!.planId).toBe(freePlan!.id);
  });

  it("POST / → an admin creator is admin only on the application it created", async () => {
    await seedUser("admin-1", "admin");
    await seedUser("sa-1", "superadmin", "sa@example.com");

    const ownAppId = await createAppAs(
      asSession(makeAdminSession("admin-1")),
      "admin-own-app",
    );
    // Someone else creates a second application.
    const otherAppId = await createAppAs(
      asSession(makeSuperadminSession("sa-1")),
      "other-app",
    );

    // Exactly one application role row exists for this admin, on its own app.
    const roleRows = await db
      .select({ applicationId: userAppRoles.applicationId })
      .from(userAppRoles)
      .where(eq(userAppRoles.userId, "admin-1"));
    expect(roleRows).toHaveLength(1);
    expect(roleRows[0]!.applicationId).toBe(ownAppId);

    // Nothing leaked onto the application it did not create.
    const accessRows = await db
      .select({ applicationId: userApplications.applicationId })
      .from(userApplications)
      .where(eq(userApplications.userId, "admin-1"));
    expect(accessRows).toHaveLength(1);
    expect(accessRows[0]!.applicationId).toBe(ownAppId);
    expect(otherAppId).not.toBe(ownAppId);
  });

  it("POST /:id/users → replaces the role of a user who already has access", async () => {
    await seedUser("sa-1", "superadmin", "sa@example.com");
    await seedUser("target-1", "user", "target@example.com");
    const appId = await createAppAs(
      asSession(makeSuperadminSession("sa-1")),
      "role-update-app",
    );

    const roles = await db
      .select({ id: appRoles.id, name: appRoles.name })
      .from(appRoles)
      .where(eq(appRoles.applicationId, appId));
    const userRole = roles.find((role) => role.name === "user")!;
    const adminRole = roles.find((role) => role.name === "admin")!;

    asSession(makeSuperadminSession("sa-1"));
    const first = await app.inject({
      method: "POST",
      url: `/${appId}/users`,
      payload: { userId: "target-1", roleId: userRole.id },
    });
    expect(first.statusCode).toBe(201);
    const [planBefore] = await db
      .select({ planId: userSubscriptions.planId })
      .from(userSubscriptions)
      .where(
        and(
          eq(userSubscriptions.userId, "target-1"),
          eq(userSubscriptions.applicationId, appId),
        ),
      );

    const second = await app.inject({
      method: "POST",
      url: `/${appId}/users`,
      payload: { userId: "target-1", roleId: adminRole.id },
    });
    expect(second.statusCode).toBe(201);

    const assigned = await db
      .select({ roleId: userAppRoles.roleId })
      .from(userAppRoles)
      .where(
        and(
          eq(userAppRoles.userId, "target-1"),
          eq(userAppRoles.applicationId, appId),
        ),
      );
    expect(assigned).toEqual([{ roleId: adminRole.id }]);

    const [planAfter] = await db
      .select({ planId: userSubscriptions.planId })
      .from(userSubscriptions)
      .where(
        and(
          eq(userSubscriptions.userId, "target-1"),
          eq(userSubscriptions.applicationId, appId),
        ),
      );
    expect(planAfter?.planId).toBe(planBefore?.planId);
  });

  it("DELETE /:id → removes the application", async () => {
    const createRes = await createApp("to-delete");
    const appId = createRes.json<{ application: { id: string } }>().application.id;

    asAdmin();
    const deleteRes = await app.inject({
      method: "DELETE",
      url: `/${appId}`,
    });
    expect(deleteRes.statusCode).toBe(204);

    // Verify gone
    const rows = await db
      .select()
      .from(applications)
      .where(eq(applications.id, appId));
    expect(rows).toHaveLength(0);
  });

  it("GET /:id → 404 for unknown application", async () => {
    asAdmin();
    const res = await app.inject({
      method: "GET",
      url: "/00000000-0000-0000-0000-000000000000",
    });
    expect(res.statusCode).toBe(404);
  });
});
