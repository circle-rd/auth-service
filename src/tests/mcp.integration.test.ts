import { createHash, randomBytes, randomUUID } from "node:crypto";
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
import { applications, userApplications } from "../db/schema.js";
import { oauthResource, user as userTable } from "../db/auth-schema.js";
import { cleanDb } from "./helpers/db.js";
import { config } from "../config.js";

const REDIRECT = "https://mcp-client.example/callback";
const MCP_CLIENT = "mcp-client";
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
  await db.insert(oauthResource).values({
    id: randomUUID(),
    identifier: config.mcp.resourceUrl,
    name: "auth-service MCP",
  });
  handle.capture.clear();
});

let nextIp = 0;

async function signIn(
  email: string,
  role: "developer" | "superadmin",
): Promise<{ cookie: string; userId: string }> {
  const { cookie } = await signUpAndSignIn(handle, {
    email,
    password: "Password123!",
    name: email,
    remoteAddress: `10.4.0.${++nextIp}`,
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

async function createMcpClient(adminCookie: string): Promise<string> {
  const res = await handle.app.inject({
    method: "POST",
    url: "/api/admin/applications",
    headers: { cookie: adminCookie, "content-type": "application/json" },
    payload: {
      name: "MCP Client",
      slug: MCP_CLIENT,
      isPublic: false,
      redirectUris: [REDIRECT],
      skipConsent: true,
      allowedScopes: ["openid", "mcp:invoke", "applications:write"],
      allowedResources: [config.mcp.resourceUrl],
    },
  });
  expect(res.statusCode).toBe(201);
  return res.json<{ clientSecret: string }>().clientSecret;
}

async function mintMcpToken(
  developerCookie: string,
  clientSecret: string,
): Promise<string> {
  const verifier = randomBytes(32).toString("base64url");
  const authorize = await handle.app.inject({
    method: "GET",
    url:
      "/api/auth/oauth2/authorize?" +
      new URLSearchParams({
        client_id: MCP_CLIENT,
        response_type: "code",
        redirect_uri: REDIRECT,
        scope: "openid mcp:invoke applications:write",
        resource: config.mcp.resourceUrl,
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        code_challenge_method: "S256",
      }),
    headers: { cookie: developerCookie },
  });
  expect(authorize.statusCode).toBe(302);
  const code = new URL(
    String(authorize.headers.location),
    config.betterAuth.url,
  ).searchParams.get("code");
  if (!code) throw new Error(`no code: ${String(authorize.headers.location)}`);

  const token = await handle.app.inject({
    method: "POST",
    url: "/api/auth/oauth2/token",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization:
        "Basic " +
        Buffer.from(`${MCP_CLIENT}:${clientSecret}`).toString("base64"),
    },
    payload: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    }).toString(),
  });
  expect(token.statusCode).toBe(200);
  return token.json<{ access_token: string }>().access_token;
}

function mcpCall(
  token: string,
  body: Record<string, unknown>,
): Promise<{ statusCode: number; body: unknown }> {
  return handle.app
    .inject({
      method: "POST",
      url: "/mcp",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      payload: body,
    })
    .then((res) => ({ statusCode: res.statusCode, body: res.json() }));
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

describe("MCP server", () => {
  it("publishes protected-resource metadata", async () => {
    const res = await handle.app.inject({
      method: "GET",
      url: "/.well-known/oauth-protected-resource",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      resource: config.mcp.resourceUrl,
      scopes_supported: ["mcp:invoke", "applications:write"],
    });
  });

  it("rejects an unauthenticated request with an OAuth challenge", async () => {
    const res = await handle.app.inject({
      method: "POST",
      url: "/mcp",
      headers: { "content-type": "application/json" },
      payload: INITIALIZE,
    });
    expect(res.statusCode).toBe(401);
    expect(String(res.headers["www-authenticate"])).toContain(
      "resource_metadata=",
    );
  });

  it("creates an application through a tool and keeps credentials only in the response", async () => {
    const admin = await signIn("mcp-admin@example.com", "superadmin");
    const clientSecret = await createMcpClient(admin.cookie);
    const developer = await signIn("mcp-dev@example.com", "developer");
    const [clientApp] = await db
      .select({ id: applications.id })
      .from(applications)
      .where(eq(applications.slug, MCP_CLIENT));
    await db
      .insert(userApplications)
      .values({
        userId: developer.userId,
        applicationId: clientApp!.id,
        isActive: true,
      })
      .onConflictDoNothing();
    const token = await mintMcpToken(developer.cookie, clientSecret);

    const init = await mcpCall(token, INITIALIZE);
    expect(init.statusCode).toBe(200);

    const tools = await mcpCall(token, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    expect(tools.statusCode).toBe(200);

    const call = await mcpCall(token, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "create_application",
        arguments: {
          name: "Generated App",
          clientType: "spa",
          domain: "https://app.example.com",
          language: "typescript",
        },
      },
    });
    expect(call.statusCode).toBe(200);
    const result = call.body as {
      result?: { content: Array<{ text: string }>; isError?: boolean };
    };
    expect(result.result?.isError).toBeUndefined();
    const payload = JSON.parse(result.result?.content[0]?.text ?? "{}") as {
      clientId: string;
      clientSecret?: string;
      issuer: string;
      redirectUris: string[];
      integration: { sdk: { package: string } | null };
    };
    expect(payload.clientId).toBe("generated-app");
    expect(payload.clientSecret).toBeUndefined();
    expect(payload.issuer).toBe(config.betterAuth.url);
    expect(payload.redirectUris).toEqual(["https://app.example.com/callback"]);
    expect(payload.integration.sdk?.package).toBe("@circle-rd/auth-ai");

    const [row] = await db
      .select({
        id: applications.id,
        slug: applications.slug,
        name: applications.name,
        demoMode: applications.demoMode,
        createdBy: applications.createdBy,
      })
      .from(applications)
      .where(eq(applications.slug, "generated-app"));
    expect(row).toMatchObject({
      name: "Generated App",
      demoMode: true,
      createdBy: developer.userId,
    });

    const memberships = await db
      .select({ userId: userApplications.userId })
      .from(userApplications)
      .where(eq(userApplications.applicationId, row!.id));
    expect(memberships.map((row) => row.userId)).toEqual([developer.userId]);

    const renamed = await mcpCall(token, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "rename_application",
        arguments: { clientId: "generated-app", name: "Renamed App" },
      },
    });
    const renameResult = renamed.body as {
      result: { content: Array<{ text: string }> };
    };
    expect(JSON.parse(renameResult.result.content[0]!.text)).toMatchObject({
      clientId: "generated-app",
      name: "Renamed App",
    });
    const [after] = await db
      .select({ slug: applications.slug, name: applications.name })
      .from(applications)
      .where(eq(applications.id, row!.id));
    expect(after).toEqual({ slug: "generated-app", name: "Renamed App" });
  });
});
