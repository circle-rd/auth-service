import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  makeAuthServer,
  signUpAndSignIn,
  type AuthServerHandle,
} from "./helpers/server.js";
import { db } from "../db/index.js";
import { oauthResource, user as userTable } from "../db/auth-schema.js";
import { developerMcpKeys } from "../db/mcp-key-schema.js";
import { machineActionEvents } from "../db/schema.js";
import { cleanDb } from "./helpers/db.js";
import { bootstrap } from "../bootstrap.js";
import { config } from "../config.js";
import { hashMcpKey, maskMcpKey } from "../services/mcp-keys.js";

const MCP_KEY_SCOPE = "users:mcp-key:manage";
let handle: AuthServerHandle;

beforeAll(async () => {
  (config as unknown as { mcp: Record<string, unknown> }).mcp = {
    ...(config as unknown as { mcp: Record<string, unknown> }).mcp,
    enabled: true,
  };
  handle = await makeAuthServer();
});

afterAll(async () => {
  await handle.cleanup();
});

beforeEach(async () => {
  await cleanDb();
  await bootstrap();
  await db.insert(oauthResource).values({
    id: randomUUID(),
    identifier: config.mcp.resourceUrl,
    name: "auth-service MCP",
  });
  handle.capture.clear();
});

let nextIp = 0;

interface Account {
  cookie: string;
  userId: string;
}

async function signInAs(
  email: string,
  role: "user" | "developer" | "superadmin",
): Promise<Account> {
  const { cookie } = await signUpAndSignIn(handle, {
    email,
    password: "Password123!",
    name: email,
    remoteAddress: `10.5.0.${++nextIp}`,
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

async function call(
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  headers: Record<string, string>,
  payload?: unknown,
) {
  const res = await handle.app.inject({
    method,
    url,
    headers: {
      ...headers,
      ...(payload !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(payload !== undefined ? { payload: JSON.stringify(payload) } : {}),
  });
  return {
    status: res.statusCode,
    headers: res.headers,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    body: res.body ? (JSON.parse(res.body) as Record<string, any>) : {},
  };
}

/** A machine client that holds only the MCP key management scope. */
async function portalToken(): Promise<string> {
  const superadmin = await signInAs("mcp-keys-admin@example.com", "superadmin");
  const created = await call(
    "POST",
    "/api/admin/applications",
    { cookie: superadmin.cookie },
    {
      name: "auth-tenant",
      slug: "auth-tenant",
      url: "https://auth-tenant.example.com",
      allowedResources: [config.betterAuth.url],
    },
  );
  expect(created.status).toBe(201);
  const granted = await call(
    "PUT",
    `/api/admin/applications/${created.body.application.id as string}/machine-scopes`,
    { cookie: superadmin.cookie },
    { scopes: [MCP_KEY_SCOPE] },
  );
  expect(granted.status).toBe(200);
  const res = await handle.app.inject({
    method: "POST",
    url: "/api/auth/oauth2/token",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization:
        "Basic " +
        Buffer.from(
          `auth-tenant:${created.body.clientSecret as string}`,
        ).toString("base64"),
    },
    payload: new URLSearchParams({
      grant_type: "client_credentials",
      scope: MCP_KEY_SCOPE,
    }).toString(),
  });
  expect(res.statusCode).toBe(200);
  return (JSON.parse(res.body) as { access_token: string }).access_token;
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1.0.0" },
  },
};

function mcpWithKey(key: string, body: Record<string, unknown>) {
  return handle.app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    payload: body,
  });
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

describe("developer MCP keys", () => {
  it("issues a key once and afterwards exposes only the masked form", async () => {
    const token = await portalToken();
    const dev = await signInAs("dev-issue@example.com", "developer");

    const issued = await call(
      "POST",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
      { lifetime: "90d", reason: "developer activation" },
    );
    expect(issued.status).toBe(201);
    expect(issued.headers["cache-control"]).toBe("no-store");
    const key = issued.body.key as string;
    expect(key).toMatch(/^cmk_/);
    expect(issued.body.maskedKey).toBe(maskMcpKey(key));
    expect(issued.body.replaced).toBe(false);

    const status = await call(
      "GET",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
    );
    expect(status.status).toBe(200);
    expect(status.body.state).toBe("active");
    expect(status.body.maskedKey).toBe(maskMcpKey(key));
    expect(JSON.stringify(status.body)).not.toContain(key);
  });

  it("stores only the SHA-256 digest, never the plaintext", async () => {
    const token = await portalToken();
    const dev = await signInAs("dev-hash@example.com", "developer");
    const issued = await call(
      "POST",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
      { lifetime: "never", reason: "developer activation" },
    );
    const key = issued.body.key as string;

    const [row] = await db
      .select()
      .from(developerMcpKeys)
      .where(eq(developerMcpKeys.userId, dev.userId));
    expect(row?.keyHash).toBe(hashMcpKey(key));
    expect(JSON.stringify(row)).not.toContain(key);
    expect(row?.expiresAt).toBeNull();
  });

  it("authenticates MCP requests with the key", async () => {
    const token = await portalToken();
    const dev = await signInAs("dev-mcp@example.com", "developer");
    const issued = await call(
      "POST",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
      { lifetime: "30d", reason: "developer activation" },
    );

    const res = await mcpWithKey(issued.body.key as string, INITIALIZE);
    expect(res.statusCode).toBe(200);
  });

  it("replaces the previous key on regeneration", async () => {
    const token = await portalToken();
    const dev = await signInAs("dev-replace@example.com", "developer");
    const first = await call(
      "POST",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
      { lifetime: "30d", reason: "developer activation" },
    );
    const second = await call(
      "POST",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
      { lifetime: "365d", reason: "self-service rotation" },
    );
    expect(second.body.replaced).toBe(true);

    const oldKey = await mcpWithKey(first.body.key as string, INITIALIZE);
    expect(oldKey.statusCode).toBe(401);
    const newKey = await mcpWithKey(second.body.key as string, INITIALIZE);
    expect(newKey.statusCode).toBe(200);
  });

  it("refuses the key once it is deleted", async () => {
    const token = await portalToken();
    const dev = await signInAs("dev-delete@example.com", "developer");
    const issued = await call(
      "POST",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
      { lifetime: "30d", reason: "developer activation" },
    );

    const deleted = await call(
      "DELETE",
      `/api/internal/users/${dev.userId}/mcp-key?reason=user%20request`,
      bearer(token),
    );
    expect(deleted.status).toBe(204);
    const status = await call(
      "GET",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
    );
    expect(status.body.state).toBe("none");
    expect((await mcpWithKey(issued.body.key as string, INITIALIZE)).statusCode).toBe(401);

    const again = await call(
      "DELETE",
      `/api/internal/users/${dev.userId}/mcp-key?reason=user%20request`,
      bearer(token),
    );
    expect(again.status).toBe(404);
    expect(again.body.error.code).toBe("MCP_002");
  });

  it("honours the chosen lifetime and refuses an expired key", async () => {
    const token = await portalToken();
    const dev = await signInAs("dev-expiry@example.com", "developer");
    const issued = await call(
      "POST",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
      { lifetime: "30d", reason: "developer activation" },
    );
    const expiresAt = new Date(issued.body.expiresAt as string).getTime();
    const thirtyDays = 30 * 24 * 60 * 60 * 1000;
    expect(Math.abs(expiresAt - (Date.now() + thirtyDays))).toBeLessThan(60_000);

    await db
      .update(developerMcpKeys)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(developerMcpKeys.userId, dev.userId));
    expect((await mcpWithKey(issued.body.key as string, INITIALIZE)).statusCode).toBe(401);
  });

  it("rejects an unknown lifetime", async () => {
    const token = await portalToken();
    const dev = await signInAs("dev-lifetime@example.com", "developer");
    const res = await call(
      "POST",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
      { lifetime: "2y", reason: "developer activation" },
    );
    expect(res.status).toBe(400);
  });

  it("refuses the key of a banned account", async () => {
    const token = await portalToken();
    const dev = await signInAs("dev-banned@example.com", "developer");
    const issued = await call(
      "POST",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
      { lifetime: "never", reason: "developer activation" },
    );
    await db
      .update(userTable)
      .set({ banned: true })
      .where(eq(userTable.id, dev.userId));
    expect((await mcpWithKey(issued.body.key as string, INITIALIZE)).statusCode).toBe(401);
  });

  it("refuses the key once the developer role is gone", async () => {
    const token = await portalToken();
    const dev = await signInAs("dev-demoted@example.com", "developer");
    const issued = await call(
      "POST",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
      { lifetime: "never", reason: "developer activation" },
    );
    await db
      .update(userTable)
      .set({ role: "user" })
      .where(eq(userTable.id, dev.userId));
    expect((await mcpWithKey(issued.body.key as string, INITIALIZE)).statusCode).toBe(403);
  });

  it("does not expose rotation or deletion tools to a key", async () => {
    const token = await portalToken();
    const dev = await signInAs("dev-tools@example.com", "developer");
    const issued = await call(
      "POST",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
      { lifetime: "never", reason: "developer activation" },
    );
    const res = await mcpWithKey(issued.body.key as string, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    const names = (
      JSON.parse(res.body).result.tools as Array<{ name: string }>
    ).map((tool) => tool.name);
    expect(names).toContain("create_application");
    expect(names).not.toContain("rotate_client_secret");
    expect(names).not.toContain("delete_application");
  });

  it("audits issuance and revocation without the key", async () => {
    const token = await portalToken();
    const dev = await signInAs("dev-audit@example.com", "developer");
    const issued = await call(
      "POST",
      `/api/internal/users/${dev.userId}/mcp-key`,
      bearer(token),
      { lifetime: "never", reason: "developer activation" },
    );
    await call(
      "DELETE",
      `/api/internal/users/${dev.userId}/mcp-key?reason=user%20request`,
      bearer(token),
    );
    const events = await db
      .select({ action: machineActionEvents.action, detail: machineActionEvents.detail })
      .from(machineActionEvents)
      .where(eq(machineActionEvents.subjectId, dev.userId));
    expect(events.map((event) => event.action).sort()).toEqual([
      "mcp-key.issue",
      "mcp-key.revoke",
    ]);
    expect(JSON.stringify(events)).not.toContain(issued.body.key as string);
  });

  it("refuses a machine client without the scope", async () => {
    const dev = await signInAs("dev-noscope@example.com", "developer");
    const res = await call(
      "GET",
      `/api/internal/users/${dev.userId}/mcp-key`,
      { authorization: "Bearer not-a-token" },
    );
    expect(res.status).toBe(401);
  });

  it("answers 404 for an unknown user", async () => {
    const token = await portalToken();
    const res = await call(
      "POST",
      "/api/internal/users/does-not-exist/mcp-key",
      bearer(token),
      { lifetime: "30d", reason: "developer activation" },
    );
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("USR_001");
  });
});
