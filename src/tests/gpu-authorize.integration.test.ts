import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeAuthServer, type AuthServerHandle } from "./helpers/server.js";
import { bootstrap } from "../bootstrap.js";
import { ensureCatalogueApplication } from "../services/resources/catalogue-app.js";
import { ensureGpuSdkClient } from "../services/gpu-clients.js";
import { syncBuiltinSchemes } from "../services/resources/scheme-service.js";
import { cleanDb } from "./helpers/db.js";
import {
  createMachineClient,
  signInAs,
  userRelayToken,
  type Actor,
} from "./helpers/relay.js";

vi.hoisted(() => {
  process.env.RESOURCE_SCHEMES_ENABLED = "llm,agent,mcp,ssh,gpu";
  process.env.RESOURCE_SHARING_ENABLED = "true";
  process.env.GPU_RELAY_URL = "https://relay.example";
  process.env.GPU_SDK_CLIENT_ID = "gpu-relay-sdk";
  process.env.GPU_APPLICATION_SLUG = "gpu-app";
  process.env.OAUTH_DEVICE_GRANT_ENABLED = "true";
  process.env.REVERSE_AGENT_RESOURCE = "https://relay.example";
});

const RELAY_URL = "https://relay.example";
const NODE_URI = "gpu://u-owner/rig-1";

let handle: AuthServerHandle;
let superadmin: Actor;
let owner: Actor;
let other: Actor;
let machineToken: string;

function authorizeCall(body: Record<string, unknown>) {
  return handle.app.inject({
    method: "POST",
    url: "/api/internal/gateway/gpu/authorize",
    headers: {
      authorization: `Bearer ${machineToken}`,
      "content-type": "application/json",
    },
    payload: JSON.stringify(body),
  });
}

beforeAll(async () => {
  handle = await makeAuthServer();
  await cleanDb();
  superadmin = await signInAs(handle, "root@example.com", "superadmin", null);
  owner = await signInAs(handle, "owner@example.com", "user", "owner");
  other = await signInAs(handle, "other@example.com", "user", "other");
  await bootstrap();
  await syncBuiltinSchemes();
  await ensureCatalogueApplication();

  const gpuApp = await handle.app.inject({
    method: "POST",
    url: "/api/admin/applications",
    headers: {
      cookie: superadmin.cookie,
      "content-type": "application/json",
    },
    payload: JSON.stringify({
      name: "gpu-app",
      slug: "gpu-app",
      isPublic: true,
      resourceSharingEnabled: true,
      autoShareRelayModels: true,
      allowedResources: [RELAY_URL],
    }),
  });
  expect(gpuApp.statusCode).toBe(201);
  await ensureGpuSdkClient();

  machineToken = await createMachineClient(handle, superadmin, "gpu-relay", [
    "gateway:gpu:authorize",
    "gateway:gpu:attach",
  ]);

  const attached = await handle.app.inject({
    method: "POST",
    url: "/api/internal/gateway/gpu/attach",
    headers: {
      authorization: `Bearer ${machineToken}`,
      "content-type": "application/json",
    },
    payload: JSON.stringify({ ownerSub: owner.id, resourceName: "rig-1" }),
  });
  expect(attached.statusCode).toBe(200);
});

afterAll(async () => {
  await handle.cleanup();
});

describe("gateway gpu authorize", () => {
  it("allows the owner of the node", async () => {
    const token = await userRelayToken(handle, owner, RELAY_URL);
    const res = await authorizeCall({ token, resource: NODE_URI });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      decision: "allow",
      subjectId: owner.id,
      applicationSlug: "gpu-app",
      resourceUri: NODE_URI,
    });
  });

  it("denies a user with no grant on the node", async () => {
    const token = await userRelayToken(handle, other, RELAY_URL);
    const res = await authorizeCall({ token, resource: NODE_URI });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ decision: "deny" });
  });

  it("refuses a resource URI that is not a gpu one", async () => {
    const token = await userRelayToken(handle, owner, RELAY_URL);
    const res = await authorizeCall({
      token,
      resource: "llm://u-owner/model",
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: { code: string } };
    expect(body.error.code).toBe("APP_001");
  });

  it("refuses the legacy pool body", async () => {
    const token = await userRelayToken(handle, owner, RELAY_URL);
    const res = await authorizeCall({
      token,
      resource: NODE_URI,
      pool: "team-a",
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as {
      error: { code: string; details?: { formErrors?: string[] } };
    };
    expect(body.error.code).toBe("APP_001");
    expect(body.error.details?.formErrors).toEqual([
      expect.stringContaining("pool"),
    ]);
  });
});
