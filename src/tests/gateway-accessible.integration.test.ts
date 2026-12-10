import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  makeAuthServer,
  signUpAndSignIn,
  type AuthServerHandle,
} from "./helpers/server.js";
import { bootstrap } from "../bootstrap.js";
import { config } from "../config.js";
import {
  ensureCatalogueApplication,
} from "../services/resources/catalogue-app.js";
import { ensureGpuSdkClient } from "../services/gpu-clients.js";
import { syncBuiltinSchemes } from "../services/resources/scheme-service.js";
import { db } from "../db/index.js";
import { user as userTable } from "../db/auth-schema.js";
import { cleanDb } from "./helpers/db.js";

vi.hoisted(() => {
  process.env.RESOURCE_SCHEMES_ENABLED = "llm,agent,mcp,ssh,gpu";
  process.env.RESOURCE_SHARING_ENABLED = "true";
  process.env.GPU_RELAY_URL = "https://relay.example";
  process.env.OAUTH_DEVICE_GRANT_ENABLED = "true";
  process.env.REVERSE_AGENT_RESOURCE = "https://relay.example";
});

const RELAY_URL = "https://relay.example";

let handle: AuthServerHandle;
let superadmin: Actor;
let owner: Actor;
let machineToken: string;
let attachOnlyToken: string;

interface Actor {
  id: string;
  cookie: string;
}

async function signInAs(
  email: string,
  role: "user" | "superadmin",
  username: string | null,
): Promise<Actor> {
  const { cookie } = await signUpAndSignIn(handle, {
    email,
    password: "Password123!",
    name: email,
  });
  await db
    .update(userTable)
    .set({ role, username })
    .where(eq(userTable.email, email));
  const [row] = await db
    .select({ id: userTable.id })
    .from(userTable)
    .where(eq(userTable.email, email));
  return { id: row!.id, cookie };
}

function form(values: Record<string, string>) {
  return {
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: new URLSearchParams(values).toString(),
  };
}

async function createMachineClient(slug: string, scopes: string[]): Promise<string> {
  const created = await handle.app.inject({
    method: "POST",
    url: "/api/admin/applications",
    headers: {
      cookie: superadmin.cookie,
      "content-type": "application/json",
    },
    payload: JSON.stringify({
      name: slug,
      slug,
      allowedResources: [config.betterAuth.url],
    }),
  });
  expect(created.statusCode).toBe(201);
  const app = created.json().application as { id: string };
  const granted = await handle.app.inject({
    method: "PUT",
    url: `/api/admin/applications/${app.id}/machine-scopes`,
    headers: {
      cookie: superadmin.cookie,
      "content-type": "application/json",
    },
    payload: JSON.stringify({ scopes }),
  });
  expect(granted.statusCode).toBe(200);
  const clientSecret = created.json().clientSecret as string;
  const token = await handle.app.inject({
    method: "POST",
    url: "/api/auth/oauth2/token",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization:
        "Basic " + Buffer.from(`${slug}:${clientSecret}`).toString("base64"),
    },
    payload: `grant_type=client_credentials&scope=${scopes.join(" ")}`,
  });
  expect(token.statusCode).toBe(200);
  return token.json().access_token as string;
}

async function userRelayToken(actor: Actor): Promise<string> {
  const code = await handle.app.inject({
    method: "POST",
    url: "/api/auth/device/code",
    ...form({
      client_id: "raiversed-sdk",
      scope: "openid profile offline_access gpu:execute",
      resource: RELAY_URL,
    }),
  });
  expect(code.statusCode).toBe(200);
  const grant = code.json<{ device_code: string; user_code: string }>();
  const verify = await handle.app.inject({
    method: "GET",
    url: `/api/auth/device?user_code=${encodeURIComponent(grant.user_code)}`,
    headers: { cookie: actor.cookie },
  });
  expect(verify.statusCode).toBe(200);
  const approve = await handle.app.inject({
    method: "POST",
    url: "/api/auth/device/approve",
    headers: { cookie: actor.cookie, "content-type": "application/json" },
    payload: { userCode: grant.user_code },
  });
  expect(approve.statusCode).toBe(200);
  const token = await handle.app.inject({
    method: "POST",
    url: "/api/auth/oauth2/token",
    ...form({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: grant.device_code,
      client_id: "raiversed-sdk",
    }),
  });
  expect(token.statusCode).toBe(200);
  return token.json().access_token as string;
}

beforeAll(async () => {
  handle = await makeAuthServer();
  await cleanDb();
  superadmin = await signInAs("root@example.com", "superadmin", null);
  owner = await signInAs("owner@example.com", "user", "owner");
  await bootstrap();
  await syncBuiltinSchemes();
  await ensureCatalogueApplication();

  const raiversed = await handle.app.inject({
    method: "POST",
    url: "/api/admin/applications",
    headers: {
      cookie: superadmin.cookie,
      "content-type": "application/json",
    },
    payload: JSON.stringify({
      name: "raiversed",
      slug: "raiversed",
      isPublic: true,
      resourceSharingEnabled: true,
      autoShareRelayModels: true,
    }),
  });
  expect(raiversed.statusCode).toBe(201);
  await ensureGpuSdkClient();

  machineToken = await createMachineClient("gpu-enroller", [
    "gateway:gpu:attach",
    "resources:read",
  ]);
  attachOnlyToken = await createMachineClient("gpu-attach-only", [
    "gateway:gpu:attach",
  ]);

  const attached = await handle.app.inject({
    method: "POST",
    url: "/api/internal/gateway/gpu/attach",
    headers: {
      authorization: `Bearer ${machineToken}`,
      "content-type": "application/json",
    },
    payload: JSON.stringify({
      ownerSub: owner.id,
      resourceName: "rig-1",
    }),
  });
  expect(attached.statusCode).toBe(200);
});

afterAll(async () => {
  await handle.cleanup();
});

describe("gateway accessible-resources", () => {
  it("lists the GPU resources the forwarded user token may reach", async () => {
    const token = await userRelayToken(owner);
    const response = await handle.app.inject({
      method: "POST",
      url: "/api/internal/gateway/accessible-resources",
      headers: {
        authorization: `Bearer ${machineToken}`,
        "content-type": "application/json",
      },
      payload: JSON.stringify({ token, scheme: "gpu" }),
    });
    expect(response.statusCode).toBe(200);
    const body = response.json() as {
      resources: Array<{ resourceUri: string; scheme: string }>;
    };
    expect(
      body.resources.map((resource) => resource.resourceUri),
    ).toContain("gpu://u-owner/rig-1");
  });

  it("narrows by pool and by scheme", async () => {
    const token = await userRelayToken(owner);
    const call = (body: Record<string, string>) =>
      handle.app.inject({
        method: "POST",
        url: "/api/internal/gateway/accessible-resources",
        headers: {
          authorization: `Bearer ${machineToken}`,
          "content-type": "application/json",
        },
        payload: JSON.stringify({ token, ...body }),
      });

    const own = await call({ scheme: "gpu", pool: "@user" });
    expect(own.statusCode).toBe(200);
    expect(
      (own.json() as { resources: unknown[] }).resources.length,
    ).toBeGreaterThan(0);

    // An org pool narrows the grants that apply, never the caller's ownership.
    const byOrg = await call({ scheme: "gpu", pool: "00000000-0000-0000-0000-000000000000" });
    expect(byOrg.statusCode).toBe(200);
    expect(
      (byOrg.json() as { resources: Array<{ resourceUri: string }> }).resources.map(
        (resource) => resource.resourceUri,
      ),
    ).toEqual(["gpu://u-owner/rig-1"]);

    const otherScheme = await call({ scheme: "llm" });
    expect(otherScheme.statusCode).toBe(200);
    expect((otherScheme.json() as { resources: unknown[] }).resources).toEqual([]);
  });

  it("rejects a machine client without resources:read", async () => {
    const token = await userRelayToken(owner);
    const response = await handle.app.inject({
      method: "POST",
      url: "/api/internal/gateway/accessible-resources",
      headers: {
        authorization: `Bearer ${attachOnlyToken}`,
        "content-type": "application/json",
      },
      payload: JSON.stringify({ token, scheme: "gpu" }),
    });
    expect(response.statusCode).toBe(403);
  });

  it("rejects a forwarded token that is not a first-party access token", async () => {
    const response = await handle.app.inject({
      method: "POST",
      url: "/api/internal/gateway/accessible-resources",
      headers: {
        authorization: `Bearer ${machineToken}`,
        "content-type": "application/json",
      },
      payload: JSON.stringify({ token: "not-a-real-token-0000000000" }),
    });
    expect(response.statusCode).toBe(401);
  });
});
