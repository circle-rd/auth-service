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
import { user as userTable } from "../db/auth-schema.js";
import { config } from "../config.js";
import { cleanDb } from "./helpers/db.js";

const TENANT_URL = "https://tenant.example.com";
const LANDING_URL = "https://landing.example.com";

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

function decodeJwt(jwt: string): Record<string, unknown> {
  const [, payload] = jwt.split(".");
  return JSON.parse(
    Buffer.from(payload ?? "", "base64url").toString(),
  ) as Record<string, unknown>;
}

async function signInSuperadmin(): Promise<string> {
  const { cookie } = await signUpAndSignIn(handle, {
    email: "admin@example.com",
    password: "Password123!",
    name: "Admin",
  });
  await db
    .update(userTable)
    .set({ role: "superadmin" })
    .where(eq(userTable.email, "admin@example.com"));
  return cookie;
}

async function createApplication(
  cookie: string,
  body: Record<string, unknown>,
): Promise<{ id: string; clientSecret: string }> {
  const res = await handle.app.inject({
    method: "POST",
    url: "/api/admin/applications",
    headers: { cookie, "content-type": "application/json" },
    payload: body,
  });
  expect(res.statusCode).toBe(201);
  const parsed = JSON.parse(res.body) as {
    application: { id: string };
    clientSecret: string;
  };
  return { id: parsed.application.id, clientSecret: parsed.clientSecret };
}

describe("tenant provisioning machine token", () => {
  it("issues the audience and scope expected by auth-tenant", async () => {
    const cookie = await signInSuperadmin();

    // The protected resource owns the audience auth-tenant validates.
    await createApplication(cookie, {
      name: "Tenant provisioning target",
      slug: "auth-tenant-target",
      url: TENANT_URL,
    });

    const landing = await createApplication(cookie, {
      name: "Landing",
      slug: "landing",
      url: LANDING_URL,
      allowedResources: [TENANT_URL],
    });

    const grant = await handle.app.inject({
      method: "PUT",
      url: `/api/admin/applications/${landing.id}/machine-scopes`,
      headers: { cookie, "content-type": "application/json" },
      payload: { scopes: ["tenants:provision"] },
    });
    expect(grant.statusCode).toBe(200);

    const token = await handle.app.inject({
      method: "POST",
      url: "/api/auth/oauth2/token",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization:
          "Basic " +
          Buffer.from(`landing:${landing.clientSecret}`).toString("base64"),
      },
      payload: new URLSearchParams({
        grant_type: "client_credentials",
        scope: "tenants:provision",
        resource: TENANT_URL,
      }).toString(),
    });
    expect(token.statusCode).toBe(200);

    const accessToken = (JSON.parse(token.body) as { access_token: string })
      .access_token;
    const payload = decodeJwt(accessToken);
    expect(payload.iss).toBe(config.betterAuth.url);
    expect(payload.aud).toBe(TENANT_URL);
    expect(payload.scope).toBe("tenants:provision");
    expect(payload.sub).toBe("landing");
    expect(payload.exp).toEqual(expect.any(Number));
  });
});
