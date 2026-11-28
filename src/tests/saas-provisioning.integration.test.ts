import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import {
  makeAuthServer,
  type AuthServerHandle,
} from "./helpers/server.js";
import { db } from "../db/index.js";
import {
  saasInstances,
  saasProvisioningRequests,
} from "../db/schema.js";
import { cleanDb } from "./helpers/db.js";
import { config } from "../config.js";
import { signLandingPayload } from "../services/landing-signature.js";

const SECRET = "landing-saas-test-secret-0123456789";
const PROVISIONER_SECRET = "provisioner-secret-0123456789abcdef";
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
  (config as unknown as { landing: Record<string, unknown> }).landing = {
    ...(config as unknown as { landing: Record<string, unknown> }).landing,
    internalSecret: SECRET,
  };
  (config as unknown as { saas: Record<string, unknown> }).saas = {
    baseDomain: "circle-cyber.com",
    provisionerUrl: "http://provisioner:8099",
    provisionerSecret: PROVISIONER_SECRET,
    requestTimeoutMs: 5000,
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  (config as unknown as { landing: Record<string, unknown> }).landing = {
    ...(config as unknown as { landing: Record<string, unknown> }).landing,
    internalSecret: undefined,
  };
});

function request(overrides: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    user_id: randomUUID(),
    email: "buyer@example.com",
    plan: "saas_dedicated",
    billing_cycle: "monthly",
    auth_host: "auth.acme.circle-cyber.com",
    llm_host: "llm.acme.circle-cyber.com",
    litellm_enabled: true,
    resource_sharing_enabled: true,
    team_enabled: false,
    reverse_relay: false,
    stripe_key_present: false,
    status: "pending",
    checkout_session_id: `cs_${randomUUID()}`,
    ...overrides,
  };
}

function post(payload: unknown, signature = true) {
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  return handle.app.inject({
    method: "POST",
    url: "/api/internal/landing/saas",
    headers: {
      "content-type": "application/json",
      "x-circle-timestamp": timestamp,
      "x-circle-signature": signature
        ? signLandingPayload(SECRET, timestamp, body)
        : "deadbeef",
    },
    payload: body,
  });
}

describe("SaaS provisioning", () => {
  it("deploys once, returns the admin password, and never stores it", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          status: "provisioned",
          url: "https://auth.acme.circle-cyber.com",
          adminPassword: "generated-admin-password",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const payload = request();
    const res = await post(payload);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      status: "provisioned",
      url: "https://auth.acme.circle-cyber.com",
      adminEmail: "buyer@example.com",
      adminPassword: "generated-admin-password",
    });

    const [row] = await db
      .select()
      .from(saasProvisioningRequests)
      .where(eq(saasProvisioningRequests.id, payload.id));
    expect(row).toMatchObject({
      status: "provisioned",
      clientName: "acme",
      authHost: "auth.acme.circle-cyber.com",
    });
    expect(JSON.stringify(row)).not.toContain("generated-admin-password");

    const [instance] = await db
      .select()
      .from(saasInstances)
      .where(eq(saasInstances.requestId, payload.id));
    expect(instance).toMatchObject({
      status: "active",
      authHost: "auth.acme.circle-cyber.com",
    });
    expect(JSON.stringify(instance)).not.toContain("generated-admin-password");

    const replay = await post(payload);
    expect(replay.statusCode).toBe(200);
    expect(replay.json()).toMatchObject({
      alreadyProvisioned: true,
      adminPassword: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a bad signature without touching the database", async () => {
    const res = await post(request(), false);
    expect(res.statusCode).toBe(403);
    const rows = await db.select().from(saasProvisioningRequests);
    expect(rows).toHaveLength(0);
  });

  it("rejects a host outside the platform domain", async () => {
    const res = await post(
      request({
        auth_host: "auth.acme.example.com",
        llm_host: "llm.acme.example.com",
      }),
    );
    expect(res.statusCode).toBe(400);
  });

  it("records a failed deployment for manual review", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ status: "failed", error: "boom" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    const payload = request();
    const res = await post(payload);
    expect(res.statusCode).toBe(502);
    const [row] = await db
      .select()
      .from(saasProvisioningRequests)
      .where(eq(saasProvisioningRequests.id, payload.id));
    expect(row?.status).toBe("failed");
    const instances = await db.select().from(saasInstances);
    expect(instances).toHaveLength(0);
  });
});
