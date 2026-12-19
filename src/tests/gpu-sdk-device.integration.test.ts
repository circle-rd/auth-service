import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  makeAuthServer,
  signUpAndSignIn,
  type AuthServerHandle,
} from "./helpers/server.js";
import { db } from "../db/index.js";
import { oauthClient, user as userTable } from "../db/auth-schema.js";
import { applications } from "../db/schema.js";
import { cleanDb } from "./helpers/db.js";
import { ensureGpuSdkClient } from "../services/gpu-clients.js";
import { syncBuiltinSchemes } from "../services/resources/scheme-service.js";

const RELAY_URL = "https://relay.example";
const SDK_CLIENT_ID = "gpu-relay-sdk";

vi.hoisted(() => {
  process.env.OAUTH_DEVICE_GRANT_ENABLED = "true";
  process.env.GPU_RELAY_URL = "https://relay.example";
  process.env.GPU_SDK_CLIENT_ID = "gpu-relay-sdk";
  process.env.GPU_APPLICATION_SLUG = "gpu-app";
  process.env.RESOURCE_SCHEMES_ENABLED = "llm,agent,mcp,ssh,gpu";
  process.env.RESOURCE_SHARING_ENABLED = "true";
  process.env.REVERSE_AGENT_RESOURCE = "https://relay.example";
  process.env.JWT_PRIMARY_ALG = "EdDSA";
  process.env.RATE_LIMIT_AUTH_MAX = "100";
});


let handle: AuthServerHandle;

beforeAll(async () => {
  handle = await makeAuthServer();
  await cleanDb();
  const { cookie } = await signUpAndSignIn(handle, {
    email: "root@example.com",
    password: "Password123!",
    name: "Root Admin",
  });
  await db
    .update(userTable)
    .set({ role: "superadmin" })
    .where(eq(userTable.email, "root@example.com"));
  const created = await handle.app.inject({
    method: "POST",
    url: "/api/admin/applications",
    headers: { cookie, "content-type": "application/json" },
    payload: JSON.stringify({
      name: "gpu-app",
      slug: "gpu-app",
      isPublic: true,
    }),
  });
  expect(created.statusCode).toBe(201);
  await syncBuiltinSchemes();
  await ensureGpuSdkClient();
});

afterAll(async () => {
  await handle.cleanup();
  delete process.env.OAUTH_DEVICE_GRANT_ENABLED;
  delete process.env.GPU_RELAY_URL;
  delete process.env.REVERSE_AGENT_RESOURCE;
  delete process.env.RESOURCE_SCHEMES_ENABLED;
  delete process.env.RESOURCE_SHARING_ENABLED;
  delete process.env.JWT_PRIMARY_ALG;
  delete process.env.RATE_LIMIT_AUTH_MAX;
});

function form(values: Record<string, string>) {
  return {
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams(values).toString(),
  };
}

async function mintedTokens(userCode: string) {
  const { cookie } = await signUpAndSignIn(handle, {
    email: `gpu-${crypto.randomUUID()}@example.com`,
    password: "Password123!",
    name: "Gpu User",
  });
  const verify = await handle.app.inject({
    method: "GET",
    url: `/api/auth/device?user_code=${encodeURIComponent(userCode)}`,
    headers: { cookie },
  });
  expect(verify.statusCode).toBe(200);
  const approve = await handle.app.inject({
    method: "POST",
    url: "/api/auth/device/approve",
    headers: { cookie, "content-type": "application/json" },
    payload: { userCode },
  });
  expect(approve.statusCode).toBe(200);
}

describe("gpuApp SDK device flow", () => {
  it("issues a token bound to the linked gpuApp application", async () => {
    const code = await handle.app.inject({
      method: "POST",
      url: "/api/auth/device/code",
      ...form({
        client_id: SDK_CLIENT_ID,
        scope: "openid profile offline_access gpu:execute",
        resource: RELAY_URL,
      }),
    });
    expect(code.statusCode).toBe(200);
    const grant = code.json<{ device_code: string; user_code: string }>();

    await mintedTokens(grant.user_code);

    const token = await handle.app.inject({
      method: "POST",
      url: "/api/auth/oauth2/token",
      ...form({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: grant.device_code,
        client_id: SDK_CLIENT_ID,
      }),
    });
    expect(token.statusCode).toBe(200);
    const body = token.json<{ access_token: string; scope: string }>();
    expect(body.scope).toContain("gpu:execute");
    const [, payload] = body.access_token.split(".");
    const claims = JSON.parse(
      Buffer.from(payload ?? "", "base64url").toString(),
    ) as { azp: string; aud: string | string[] };
    expect(claims.azp).toBe(SDK_CLIENT_ID);
    expect(Array.isArray(claims.aud) ? claims.aud : [claims.aud]).toContain(
      RELAY_URL,
    );
    const [app] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.slug, "gpu-app"))
      .limit(1);
    const [client] = await db
      .select({ metadata: oauthClient.metadata })
      .from(oauthClient)
      .where(eq(oauthClient.clientId, SDK_CLIENT_ID))
      .limit(1);
    expect(client?.metadata).toMatchObject({ applicationId: app?.id });
  });

  it("allows the SDK application to request the relay audience", async () => {
    const [app] = await db
      .select({ allowedResources: applications.allowedResources })
      .from(applications)
      .where(eq(applications.slug, "gpu-app"))
      .limit(1);
    expect(app?.allowedResources).toContain(RELAY_URL);
  });

  it("refuses issuance when the client link points at a missing application", async () => {
    await db
      .update(oauthClient)
      .set({ metadata: { clientId: SDK_CLIENT_ID, applicationId: crypto.randomUUID() } })
      .where(eq(oauthClient.clientId, SDK_CLIENT_ID));
    try {
      const code = await handle.app.inject({
        method: "POST",
        url: "/api/auth/device/code",
        ...form({
          client_id: SDK_CLIENT_ID,
          scope: "openid gpu:execute",
          resource: RELAY_URL,
        }),
      });
      expect(code.statusCode).toBe(200);
      const grant = code.json<{ device_code: string; user_code: string }>();
      await mintedTokens(grant.user_code);
      const token = await handle.app.inject({
        method: "POST",
        url: "/api/auth/oauth2/token",
        ...form({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          device_code: grant.device_code,
          client_id: SDK_CLIENT_ID,
        }),
      });
      expect(token.statusCode).toBe(403);
    } finally {
      const [app] = await db
        .select({ id: applications.id })
        .from(applications)
        .where(eq(applications.slug, "gpu-app"))
        .limit(1);
      const [row] = await db
        .select({ metadata: oauthClient.metadata })
        .from(oauthClient)
        .where(eq(oauthClient.clientId, SDK_CLIENT_ID));
      const meta = (row?.metadata ?? {}) as Record<string, unknown>;
      await db
        .update(oauthClient)
        .set({
          metadata: { ...meta, applicationId: app?.id },
        })
        .where(eq(oauthClient.clientId, SDK_CLIENT_ID));
    }
  });

  it("does not restore a relay audience an admin removed from the application", async () => {
    await db
      .update(applications)
      .set({ allowedResources: [] })
      .where(eq(applications.slug, "gpu-app"));
    await ensureGpuSdkClient();
    const [app] = await db
      .select({ allowedResources: applications.allowedResources })
      .from(applications)
      .where(eq(applications.slug, "gpu-app"))
      .limit(1);
    expect(app?.allowedResources).toEqual([]);
  });
});
