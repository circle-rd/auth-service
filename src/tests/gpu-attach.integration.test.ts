import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  makeAuthServer,
  signUpAndSignIn,
  type AuthServerHandle,
} from "./helpers/server.js";
import { bootstrap } from "../bootstrap.js";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { user as userTable } from "../db/auth-schema.js";
import { cleanDb } from "./helpers/db.js";
import { vi } from "vitest";

vi.hoisted(() => {
  process.env.RESOURCE_SCHEMES_ENABLED = "llm,agent,mcp,ssh,gpu";
  process.env.RESOURCE_SHARING_ENABLED = "true";
  process.env.GPU_RELAY_URL = "https://relay.example";
  process.env.OAUTH_DEVICE_GRANT_ENABLED = "true";
  process.env.REVERSE_AGENT_RESOURCE = "https://relay.example";
});

let handle: AuthServerHandle;
let superadmin: Actor;
let owner: Actor;
let outsider: Actor;
let machineToken: string;
let teamSlug: string;

interface Actor {
  id: string;
  cookie: string;
}

async function signInAs(
  email: string,
  role: "user" | "superadmin",
): Promise<Actor> {
  const { cookie } = await signUpAndSignIn(handle, {
    email,
    password: "Password123!",
    name: email,
  });
  await db.update(userTable).set({ role }).where(eq(userTable.email, email));
  const [row] = await db
    .select({ id: userTable.id })
    .from(userTable)
    .where(eq(userTable.email, email));
  return { id: row!.id, cookie };
}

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
    ...(opts.body === undefined
      ? {}
      : { payload: JSON.stringify(opts.body) }),
  });
}

beforeAll(async () => {
  handle = await makeAuthServer();
  await cleanDb();
  superadmin = await signInAs("root@example.com", "superadmin");
  owner = await signInAs("owner@example.com", "user");
  outsider = await signInAs("outsider@example.com", "user");
  await bootstrap();

  const created = await api("POST", "/api/admin/applications", {
    cookie: superadmin.cookie,
    body: {
      name: "GPU relay",
      slug: "gpu-relay-attach",
      allowedResources: [config.betterAuth.url],
    },
  });
  expect(created.statusCode).toBe(201);
  const app = created.json().application as { id: string };
  const granted = await api(
    "PUT",
    `/api/admin/applications/${app.id}/machine-scopes`,
    { cookie: superadmin.cookie, body: { scopes: ["gateway:gpu:attach"] } },
  );
  expect(granted.statusCode).toBe(200);
  const clientSecret = created.json().clientSecret as string;
  const token = await handle.app.inject({
    method: "POST",
    url: "/api/auth/oauth2/token",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization:
        "Basic " +
        Buffer.from(`gpu-relay-attach:${clientSecret}`).toString("base64"),
    },
    payload: "grant_type=client_credentials&scope=gateway:gpu:attach",
  });
  expect(token.statusCode).toBe(200);
  machineToken = token.json().access_token as string;

  const team = await api("POST", "/api/user/organizations", {
    cookie: owner.cookie,
    body: { name: "Gpu Attach Team" },
  });
  expect(team.statusCode).toBe(201);
  teamSlug = team.json().organization.slug as string;
});

afterAll(async () => {
  await handle.cleanup();
});

describe("gateway gpu attach", () => {
  it("admits the team owner", async () => {
    const res = await api("POST", "/api/internal/gateway/gpu/attach", {
      bearer: machineToken,
      body: { ownerSub: owner.id, teamSlug },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ teamSlug });
  });

  it("refuses an unknown team", async () => {
    const res = await api("POST", "/api/internal/gateway/gpu/attach", {
      bearer: machineToken,
      body: { ownerSub: owner.id, teamSlug: "missing-team" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: "RES_021" } });
  });

  it("refuses an owner who is not a member", async () => {
    const res = await api("POST", "/api/internal/gateway/gpu/attach", {
      bearer: machineToken,
      body: { ownerSub: outsider.id, teamSlug },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: { code: "RES_022" } });
  });
});
