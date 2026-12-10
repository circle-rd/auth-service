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
  process.env.OAUTH_DEVICE_GRANT_ENABLED = "true";
  process.env.REVERSE_AGENT_RESOURCE = "https://relay.example";
});

const RELAY_URL = "https://relay.example";

let handle: AuthServerHandle;
let superadmin: Actor;
let owner: Actor;
let machineToken: string;
let attachOnlyToken: string;

beforeAll(async () => {
  handle = await makeAuthServer();
  await cleanDb();
  superadmin = await signInAs(handle, "root@example.com", "superadmin", null);
  owner = await signInAs(handle, "owner@example.com", "user", "owner");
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

  machineToken = await createMachineClient(handle, superadmin, "gpu-enroller", [
    "gateway:gpu:attach",
    "resources:read",
  ]);
  attachOnlyToken = await createMachineClient(
    handle,
    superadmin,
    "gpu-attach-only",
    ["gateway:gpu:attach"],
  );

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
    const token = await userRelayToken(handle, owner, RELAY_URL);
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
    expect(body.resources.map((resource) => resource.resourceUri)).toContain(
      "gpu://u-owner/rig-1",
    );
  });

  it("narrows by pool and by scheme", async () => {
    const token = await userRelayToken(handle, owner, RELAY_URL);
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
    const byOrg = await call({
      scheme: "gpu",
      pool: "00000000-0000-0000-0000-000000000000",
    });
    expect(byOrg.statusCode).toBe(200);
    expect(
      (
        byOrg.json() as { resources: Array<{ resourceUri: string }> }
      ).resources.map((resource) => resource.resourceUri),
    ).toEqual(["gpu://u-owner/rig-1"]);

    const otherScheme = await call({ scheme: "llm" });
    expect(otherScheme.statusCode).toBe(200);
    expect((otherScheme.json() as { resources: unknown[] }).resources).toEqual(
      [],
    );
  });

  it("rejects a machine client without resources:read", async () => {
    const token = await userRelayToken(handle, owner, RELAY_URL);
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
