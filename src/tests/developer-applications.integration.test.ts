import {
  afterAll,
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
import { applications } from "../db/schema.js";
import { user as userTable } from "../db/auth-schema.js";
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
  handle.capture.clear();
});

let nextIp = 0;

async function signInAs(
  email: string,
  role: "developer" | "superadmin",
): Promise<{ cookie: string; userId: string }> {
  const { cookie } = await signUpAndSignIn(handle, {
    email,
    password: "Password123!",
    name: email,
    remoteAddress: `10.1.0.${++nextIp}`,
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

function jsonHeaders(cookie: string): Record<string, string> {
  return { "content-type": "application/json", cookie };
}

describe("developer application routes", () => {
  it("creates an application owned by the developer alone", async () => {
    const developer = await signInAs("dev@example.com", "developer");
    const res = await handle.app.inject({
      method: "POST",
      url: "/api/developer/applications",
      headers: jsonHeaders(developer.cookie),
      payload: { name: "Dev App", slug: "dev-app", isPublic: false },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json<{
      application: { id: string; slug: string; demoMode: boolean };
      clientId: string;
      clientSecret: string;
    }>();
    expect(body.clientId).toBe("dev-app");
    expect(body.clientSecret).toBeTruthy();
    expect(body.application.demoMode).toBe(true);

    const [row] = await db
      .select({ createdBy: applications.createdBy })
      .from(applications)
      .where(eq(applications.id, body.application.id));
    expect(row?.createdBy).toBe(developer.userId);
  });

  it("isolates applications between developers", async () => {
    const owner = await signInAs("owner@example.com", "developer");
    const other = await signInAs("other@example.com", "developer");

    const created = await handle.app.inject({
      method: "POST",
      url: "/api/developer/applications",
      headers: jsonHeaders(owner.cookie),
      payload: { name: "Owner App", slug: "owner-app", isPublic: false },
    });
    const id = created.json<{ application: { id: string } }>().application.id;

    const otherList = await handle.app.inject({
      method: "GET",
      url: "/api/developer/applications",
      headers: { cookie: other.cookie },
    });
    expect(
      otherList.json<{ applications: unknown[] }>().applications,
    ).toHaveLength(0);

    for (const [method, url, payload] of [
      ["GET", `/api/developer/applications/${id}`, undefined],
      ["PATCH", `/api/developer/applications/${id}`, { name: "Stolen" }],
      ["DELETE", `/api/developer/applications/${id}`, undefined],
    ] as const) {
      const res = await handle.app.inject({
        method,
        url,
        headers: payload ? jsonHeaders(other.cookie) : { cookie: other.cookie },
        ...(payload ? { payload } : {}),
      });
      expect(res.statusCode).toBe(404);
    }
  });

  it("lets the owner rename without changing the client id, but not toggle demo", async () => {
    const developer = await signInAs("rename@example.com", "developer");
    const created = await handle.app.inject({
      method: "POST",
      url: "/api/developer/applications",
      headers: jsonHeaders(developer.cookie),
      payload: { name: "Before", slug: "fixed-slug", isPublic: false },
    });
    const id = created.json<{ application: { id: string } }>().application.id;

    const renamed = await handle.app.inject({
      method: "PATCH",
      url: `/api/developer/applications/${id}`,
      headers: jsonHeaders(developer.cookie),
      payload: { name: "After" },
    });
    expect(renamed.statusCode).toBe(200);
    expect(
      renamed.json<{ application: { name: string; slug: string } }>().application,
    ).toMatchObject({ name: "After", slug: "fixed-slug" });

    const demo = await handle.app.inject({
      method: "PATCH",
      url: `/api/developer/applications/${id}`,
      headers: jsonHeaders(developer.cookie),
      payload: { demoMode: false },
    });
    expect(demo.statusCode).toBe(403);

    const superadmin = await signInAs("root@example.com", "superadmin");
    const promoted = await handle.app.inject({
      method: "PATCH",
      url: `/api/admin/applications/${id}`,
      headers: jsonHeaders(superadmin.cookie),
      payload: { demoMode: false },
    });
    expect(promoted.statusCode).toBe(200);
    expect(
      promoted.json<{ application: { demoMode: boolean } }>().application
        .demoMode,
    ).toBe(false);
  });

  it("lets the owner delete its application", async () => {
    const developer = await signInAs("delete@example.com", "developer");
    const created = await handle.app.inject({
      method: "POST",
      url: "/api/developer/applications",
      headers: jsonHeaders(developer.cookie),
      payload: { name: "Delete Me", slug: "delete-me", isPublic: true },
    });
    const id = created.json<{ application: { id: string } }>().application.id;

    const res = await handle.app.inject({
      method: "DELETE",
      url: `/api/developer/applications/${id}`,
      headers: { cookie: developer.cookie },
    });
    expect(res.statusCode).toBe(204);
    const [row] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.id, id));
    expect(row).toBeUndefined();
  });
});

describe("developer application settings policy", () => {
  const refused: Array<[string, Record<string, unknown>, number]> = [
    ["skipConsent", { skipConsent: true }, 403],
    ["a wallet scope", { allowedScopes: ["openid", "wallet:self:read"] }, 403],
    [
      "a back-channel logout URI",
      { backchannelLogoutUri: "https://app.example.com/logout" },
      403,
    ],
    ["relay model sharing", { autoShareRelayModels: true }, 403],
    ["an insecure redirect URI", { redirectUris: ["http://app.example.com/cb"] }, 400],
  ];

  it.each(refused)("refuses %s on creation", async (_label, extra, status) => {
    const developer = await signInAs("policy-create@example.com", "developer");
    const res = await handle.app.inject({
      method: "POST",
      url: "/api/developer/applications",
      headers: jsonHeaders(developer.cookie),
      payload: { name: "Policy", slug: "policy-app", isPublic: false, ...extra },
    });
    expect(res.statusCode).toBe(status);
    const rows = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.slug, "policy-app"));
    expect(rows).toEqual([]);
  });

  it.each(refused)("refuses %s on update", async (_label, extra, status) => {
    const developer = await signInAs("policy-update@example.com", "developer");
    const created = await handle.app.inject({
      method: "POST",
      url: "/api/developer/applications",
      headers: jsonHeaders(developer.cookie),
      payload: { name: "Policy", slug: "policy-update", isPublic: false },
    });
    const id = created.json<{ application: { id: string } }>().application.id;
    const res = await handle.app.inject({
      method: "PATCH",
      url: `/api/developer/applications/${id}`,
      headers: jsonHeaders(developer.cookie),
      payload: extra,
    });
    expect(res.statusCode).toBe(status);
  });

  it("accepts https and local http redirect URIs", async () => {
    const developer = await signInAs("policy-ok@example.com", "developer");
    const res = await handle.app.inject({
      method: "POST",
      url: "/api/developer/applications",
      headers: jsonHeaders(developer.cookie),
      payload: {
        name: "Policy OK",
        slug: "policy-ok",
        isPublic: true,
        redirectUris: [
          "https://app.example.com/callback",
          "http://localhost:5173/callback",
        ],
      },
    });
    expect(res.statusCode).toBe(201);
  });

  it("leaves the administrator surface unrestricted", async () => {
    const superadmin = await signInAs("policy-root@example.com", "superadmin");
    const res = await handle.app.inject({
      method: "POST",
      url: "/api/admin/applications",
      headers: jsonHeaders(superadmin.cookie),
      payload: {
        name: "Trusted",
        slug: "trusted-app",
        isPublic: false,
        skipConsent: true,
        allowedScopes: ["openid", "wallet:self:read"],
      },
    });
    expect(res.statusCode).toBe(201);
  });
});
