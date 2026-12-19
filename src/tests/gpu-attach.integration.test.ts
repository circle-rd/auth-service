import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { makeAuthServer, type AuthServerHandle } from "./helpers/server.js";
import { bootstrap } from "../bootstrap.js";
import { ensureCatalogueApplication } from "../services/resources/catalogue-app.js";
import { syncBuiltinSchemes } from "../services/resources/scheme-service.js";
import { cleanDb } from "./helpers/db.js";
import { createMachineClient, signInAs, type Actor } from "./helpers/relay.js";

vi.hoisted(() => {
  process.env.RESOURCE_SCHEMES_ENABLED = "llm,agent,mcp,ssh,gpu";
  process.env.RESOURCE_SHARING_ENABLED = "true";
  process.env.GPU_RELAY_URL = "https://relay.example";
  process.env.GPU_SDK_CLIENT_ID = "gpu-relay-sdk";
  process.env.GPU_APPLICATION_SLUG = "gpu-app";
  process.env.OAUTH_DEVICE_GRANT_ENABLED = "true";
  process.env.REVERSE_AGENT_RESOURCE = "https://relay.example";
});

let handle: AuthServerHandle;
let superadmin: Actor;
let owner: Actor;
let machineToken: string;
let usernameless: Actor;

function api(
  method: "GET" | "POST" | "PATCH" | "PUT",
  url: string,
  opts: { cookie?: string; bearer?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  return handle.app.inject({
    method,
    url,
    headers,
    ...(opts.body === undefined ? {} : { payload: JSON.stringify(opts.body) }),
  });
}

beforeAll(async () => {
  handle = await makeAuthServer();
  await cleanDb();
  superadmin = await signInAs(handle, "root@example.com", "superadmin", null);
  owner = await signInAs(handle, "owner@example.com", "user", "owner");
  usernameless = await signInAs(handle, "noname@example.com", "user", null);
  await bootstrap();
  await syncBuiltinSchemes();
  await ensureCatalogueApplication();

  machineToken = await createMachineClient(
    handle,
    superadmin,
    "gpu-relay-attach",
    ["gateway:gpu:attach"],
  );
});

afterAll(async () => {
  await handle.cleanup();
});

describe("gateway gpu attach", () => {
  it("declares a user-owned resource and is idempotent", async () => {
    const res = await api("POST", "/api/internal/gateway/gpu/attach", {
      bearer: machineToken,
      body: { ownerSub: owner.id, resourceName: "rig-1a2b" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      resourceUri: "gpu://u-owner/rig-1a2b",
      resourceName: "rig-1a2b",
      created: true,
    });

    const again = await api("POST", "/api/internal/gateway/gpu/attach", {
      bearer: machineToken,
      body: { ownerSub: owner.id, resourceName: "rig-1a2b" },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ created: false });
  });

  it("refuses an owner without a username", async () => {
    const res = await api("POST", "/api/internal/gateway/gpu/attach", {
      bearer: machineToken,
      body: { ownerSub: usernameless.id, resourceName: "rig-1a2b" },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: { code: string } };
    expect(body.error.code).toBe("RES_017");
  });

  it("refuses an invalid node name", async () => {
    const res = await api("POST", "/api/internal/gateway/gpu/attach", {
      bearer: machineToken,
      body: { ownerSub: owner.id, resourceName: "Bad_Name" },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as {
      error: { code: string; details?: { fieldErrors?: unknown } };
    };
    expect(body.error.code).toBe("APP_001");
    expect(body.error.details?.fieldErrors).toMatchObject({
      resourceName: expect.any(Array),
    });
  });
});
