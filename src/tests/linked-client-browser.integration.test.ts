/**
 * Integration test — the browser-facing registration gate resolves a client
 * linked to an application (the gpuApp SDK client) the same way the API
 * guard does, instead of looking the client id up as a slug.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  makeAuthServer,
  type AuthServerHandle,
} from "./helpers/server.js";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { applications } from "../db/schema.js";
import { cleanDb } from "./helpers/db.js";
import { ensureGpuSdkClient } from "../services/gpu-clients.js";
import { syncBuiltinSchemes } from "../services/resources/scheme-service.js";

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

describe("Browser registration gate for linked clients", () => {
  let handle: AuthServerHandle;
  let dir: string;
  const mutable = config as unknown as { templatesDir: string | null };
  const originalDir = mutable.templatesDir;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "auth-linked-"));
    mkdirSync(join(dir, "default"), { recursive: true });
    writeFileSync(
      join(dir, "default", "register.html"),
      "<h1><%= it.ERROR_CODE || 'REGISTER' %></h1><a href=\"/login\">login</a>",
    );
    mutable.templatesDir = dir;

    handle = await makeAuthServer();
    await cleanDb();
    await syncBuiltinSchemes();
    await db.insert(applications).values({
      name: "gpu-app",
      slug: "gpu-app",
      isPublic: true,
      allowRegister: true,
    });
    await ensureGpuSdkClient();
  });

  afterAll(async () => {
    mutable.templatesDir = originalDir;
    await handle.cleanup();
    rmSync(dir, { recursive: true, force: true });
    delete process.env.OAUTH_DEVICE_GRANT_ENABLED;
    delete process.env.GPU_RELAY_URL;
    delete process.env.RESOURCE_SCHEMES_ENABLED;
    delete process.env.RESOURCE_SHARING_ENABLED;
    delete process.env.REVERSE_AGENT_RESOURCE;
    delete process.env.JWT_PRIMARY_ALG;
    delete process.env.RATE_LIMIT_AUTH_MAX;
  });

  it("serves the registration page for the linked gpu-relay-sdk client", async () => {
    const res = await handle.app.inject({
      method: "GET",
      url: "/register?client_id=gpu-relay-sdk",
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("REGISTER");
  });

  it("still refuses an unknown client id", async () => {
    const res = await handle.app.inject({
      method: "GET",
      url: "/register?client_id=does-not-exist",
    });
    expect(res.statusCode).toBe(302);
    expect(String(res.headers.location)).toContain("error=REGISTRATION_CLOSED");
    expect(String(res.headers.location)).toContain("client_id=does-not-exist");
  });
});
