import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  INVENTORY_KEY_ALIAS,
  INVENTORY_ROUTES,
  RELAY_KEY_ALIAS,
  RELAY_ROUTES,
  loadProvisionEnv,
  provisionInventoryKey,
  provisionKeys,
  provisionRelayKey,
  provisionRouterDeployments,
  type ProvisionEnv,
} from "./litellm-provision-lib.js";
import {
  routerDeploymentParams,
  routerSentinelFor,
} from "./litellm-router-lib.js";

let env: ProvisionEnv;
let calls: Array<{
  method: string;
  path: string;
  body: unknown;
  auth: string | null;
}>;
let answers: Record<string, Array<{ status: number; body: unknown }>>;
let models: Array<{
  model_name: string;
  litellm_params?: Record<string, unknown>;
  model_info: { id: string };
}>;
let modelInfoStatuses: number[];
let modelNewStatuses: number[];
let modelDeleteStatuses: number[];
let nextModelId: number;

function nextStatus(queue: number[], fallback: number): number {
  if (queue.length === 0) return fallback;
  return queue.length > 1 ? queue.shift()! : queue[0]!;
}

function answer(
  method: string,
  path: string,
): { status: number; body: unknown } {
  const queue = answers[`${method} ${path}`];
  if (!queue || queue.length === 0) return { status: 403, body: {} };
  return queue.length > 1 ? queue.shift()! : queue[0]!;
}

beforeEach(() => {
  const dir = mkdtempSync(join(tmpdir(), "prov-"));
  mkdirSync(join(dir, "sub"), { recursive: true });
  env = {
    gatewayUrl: "http://gw:4000",
    inventoryKeyFile: join(dir, "sub", "inventory-key"),
    relayKeyFile: join(dir, "sub", "relay-key"),
    stateFile: join(dir, "secrets.env"),
    routerModels: [],
  };
  writeFileSync(env.stateFile, "A=1\nLITELLM_MASTER_KEY=sk-master\n");
  calls = [];
  models = [];
  modelInfoStatuses = [];
  modelNewStatuses = [];
  modelDeleteStatuses = [];
  nextModelId = 0;
  answers = {
    "POST /user/new": [{ status: 200, body: {} }],
    "POST /key/delete": [{ status: 200, body: {} }],
    "POST /key/generate": [
      { status: 200, body: { key: "sk-inventory" } },
      { status: 403, body: {} },
      { status: 200, body: { key: "sk-relay" } },
      { status: 403, body: {} },
    ],
    "GET /v1/models": [{ status: 200, body: { data: [] } }],
    "GET /v1/agents": [{ status: 200, body: [] }],
    "GET /v1/mcp/server": [{ status: 200, body: [] }],
    "GET /key/info": [{ status: 403, body: {} }],
    "POST /team/new": [{ status: 403, body: {} }],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const path = url.replace("http://gw:4000", "");
      const method = init.method ?? "GET";
      calls.push({
        method,
        path,
        body: init.body ? JSON.parse(init.body as string) : undefined,
        auth: new Headers(init.headers).get("Authorization"),
      });
      const body = init.body ? JSON.parse(init.body as string) : undefined;
      if (method === "GET" && path === "/model/info") {
        const status = nextStatus(modelInfoStatuses, 200);
        return new Response(
          JSON.stringify(status === 200 ? { data: models } : { data: [] }),
          { status },
        );
      }
      if (method === "POST" && path === "/model/new") {
        const status = nextStatus(modelNewStatuses, 200);
        if (
          status === 200 &&
          typeof body === "object" &&
          body !== null &&
          "model_name" in body &&
          "litellm_params" in body
        ) {
          nextModelId += 1;
          models.push({
            model_name: String(body.model_name),
            model_info: { id: `deployment-${nextModelId}` },
          });
        }
        return new Response(JSON.stringify({}), { status });
      }
      if (method === "POST" && path === "/model/delete") {
        const status = nextStatus(modelDeleteStatuses, 200);
        if (status === 200) {
          const id =
            typeof body === "object" && body !== null && "id" in body
              ? String(body.id)
              : "";
          const index = models.findIndex((m) => m.model_info.id === id);
          if (index < 0) {
            return new Response(JSON.stringify({}), { status: 404 });
          }
          models.splice(index, 1);
        }
        return new Response(JSON.stringify({}), { status });
      }
      const a = answer(method, path);
      return new Response(JSON.stringify(a.body), { status: a.status });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("provisionInventoryKey", () => {
  it("creates a read-only viewer key limited to inventory routes", async () => {
    expect(await provisionInventoryKey(env)).toBe("created");
    expect(readFileSync(env.inventoryKeyFile, "utf8")).toBe("sk-inventory\n");
    const gen = calls.find((c) => c.path === "/key/generate")!;
    expect(gen.auth).toBe("Bearer sk-master");
    expect(gen.body).toEqual({
      user_id: "auth-service-inventory",
      key_alias: INVENTORY_KEY_ALIAS,
      allowed_routes: INVENTORY_ROUTES,
    });
    expect(calls.find((c) => c.path === "/user/new")!.body).toMatchObject({
      user_role: "proxy_admin_viewer",
    });
    expect(INVENTORY_ROUTES).toEqual([
      "/v1/models",
      "/model/info",
      "/v1/agents",
      "/v1/mcp/server",
    ]);
  });

  it("keeps a key whose read probes pass and write probes are refused", async () => {
    await provisionInventoryKey(env);
    calls.length = 0;
    answers["POST /key/generate"] = [{ status: 403, body: {} }];
    expect(await provisionInventoryKey(env)).toBe("kept");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /v1/models",
      "GET /model/info",
      "GET /v1/agents",
      "GET /v1/mcp/server",
      "POST /v1/mcp/server",
      "POST /team/new",
      "POST /key/generate",
    ]);
  });

  it("replaces a key that no longer works, revoking the old one first", async () => {
    await provisionInventoryKey(env);
    calls.length = 0;
    answers["GET /v1/models"] = [
      { status: 401, body: {} },
      { status: 200, body: { data: [] } },
    ];
    answers["POST /key/generate"] = [
      { status: 200, body: { key: "sk-newer" } },
      { status: 403, body: {} },
    ];
    expect(await provisionInventoryKey(env)).toBe("created");
    expect(calls.map((c) => c.path)).toContain("/key/delete");
    expect(readFileSync(env.inventoryKeyFile, "utf8")).toBe("sk-newer\n");
  });

  it("refuses a key that can still write inventory", async () => {
    answers["POST /key/generate"] = [
      { status: 200, body: { key: "sk-wide" } },
      { status: 403, body: {} },
    ];
    answers["POST /v1/mcp/server"] = [{ status: 200, body: [] }];
    await expect(provisionInventoryKey(env)).rejects.toThrow(
      /does not enforce its read-only inventory scope/,
    );
    expect(calls.at(-1)).toMatchObject({
      path: "/key/delete",
      body: { key_aliases: [INVENTORY_KEY_ALIAS] },
    });
  });

  it("accepts an owner that already exists, refuses other failures", async () => {
    answers["POST /user/new"] = [
      { status: 400, body: { error: "User already exists" } },
    ];
    expect(await provisionInventoryKey(env)).toBe("created");
    rmSync(env.inventoryKeyFile);
    answers["POST /user/new"] = [{ status: 500, body: { error: "boom" } }];
    await expect(provisionInventoryKey(env)).rejects.toThrow(
      /user creation failed/,
    );
  });

  it("fails loud without the master key", async () => {
    writeFileSync(env.stateFile, "A=1\n");
    await expect(provisionInventoryKey(env)).rejects.toThrow(
      /LITELLM_MASTER_KEY not found/,
    );
  });
});

describe("provisionRelayKey", () => {
  it("creates a proxy_admin key limited to the model management routes", async () => {
    answers["POST /key/generate"] = [
      { status: 200, body: { key: "sk-relay" } },
      { status: 403, body: {} },
    ];
    expect(await provisionRelayKey(env)).toBe("created");
    expect(readFileSync(env.relayKeyFile, "utf8")).toBe("sk-relay\n");
    const user = calls.find((c) => c.path === "/user/new")!;
    expect(user.body).toEqual({
      user_id: "auth-service-relay",
      user_role: "proxy_admin",
      auto_create_key: false,
    });
    const gen = calls.find((c) => c.path === "/key/generate")!;
    expect(gen.body).toEqual({
      user_id: "auth-service-relay",
      key_alias: RELAY_KEY_ALIAS,
      allowed_routes: RELAY_ROUTES,
    });
    expect(RELAY_ROUTES).toEqual([
      "/model/info",
      "/model/new",
      "/model/delete",
    ]);
  });

  it("probes all three routes and refuses key generation and team creation", async () => {
    answers["POST /key/generate"] = [
      { status: 200, body: { key: "sk-relay" } },
      { status: 403, body: {} },
    ];
    await provisionRelayKey(env);
    calls.length = 0;
    answers["POST /key/generate"] = [{ status: 403, body: {} }];
    expect(await provisionRelayKey(env)).toBe("kept");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /model/info",
      "POST /model/new",
      "GET /model/info",
      "POST /model/delete",
      "GET /model/info",
      "POST /key/generate",
      "POST /team/new",
      "GET /key/info",
    ]);
    expect(readFileSync(env.relayKeyFile, "utf8")).toBe("sk-relay\n");
    expect(models).toEqual([]);
    expect(calls.some((c) => c.path === "/user/new")).toBe(false);
    expect(
      calls.some(
        (c) =>
          c.path === "/key/delete" &&
          JSON.stringify(c.body).includes("auth-service-relay"),
      ),
    ).toBe(false);
  });

  it("reissues a key that no longer works, revoking the old alias", async () => {
    writeFileSync(env.relayKeyFile, "sk-stale\n");
    modelInfoStatuses = [401, 200];
    answers["POST /key/generate"] = [
      { status: 200, body: { key: "sk-relay-new" } },
      { status: 403, body: {} },
    ];
    expect(await provisionRelayKey(env)).toBe("reissued");
    expect(calls.map((c) => c.path)).toContain("/key/delete");
    expect(readFileSync(env.relayKeyFile, "utf8")).toBe("sk-relay-new\n");
  });

  it("reissues a key that can generate keys", async () => {
    writeFileSync(env.relayKeyFile, "sk-too-wide\n");
    answers["POST /key/generate"] = [
      { status: 200, body: {} },
      { status: 200, body: { key: "sk-relay-new" } },
      { status: 403, body: {} },
    ];
    await provisionRelayKey(env);
    expect(calls.filter((c) => c.path === "/model/info")).toHaveLength(6);
    expect(calls.find((c) => c.path === "/key/delete")).toMatchObject({
      body: { key_aliases: [RELAY_KEY_ALIAS] },
    });
    expect(models).toEqual([]);
  });

  it("reissues a key when the create probe answers 500", async () => {
    writeFileSync(env.relayKeyFile, "sk-old\n");
    modelNewStatuses = [500, 200];
    answers["POST /key/generate"] = [
      { status: 200, body: { key: "sk-relay-new" } },
      { status: 403, body: {} },
    ];
    expect(await provisionRelayKey(env)).toBe("reissued");
    expect(readFileSync(env.relayKeyFile, "utf8")).toBe("sk-relay-new\n");
    expect(models).toEqual([]);
  });

  it("fails closed and cleans up when the new key still gets a 500", async () => {
    modelNewStatuses = [500];
    answers["POST /key/generate"] = [{ status: 200, body: { key: "sk-bad" } }];
    await expect(provisionRelayKey(env)).rejects.toThrow(
      /does not enforce its relay management scope/,
    );
    expect(existsSync(env.relayKeyFile)).toBe(false);
    expect(models).toEqual([]);
    expect(calls.at(-1)).toMatchObject({
      path: "/key/delete",
      body: { key_aliases: [RELAY_KEY_ALIAS] },
    });
  });

  it("removes a probe deployment left by an earlier run", async () => {
    writeFileSync(env.relayKeyFile, "sk-relay\n");
    models = [
      { model_name: "relay-key-probe", model_info: { id: "leftover" } },
    ];
    answers["POST /key/generate"] = [{ status: 403, body: {} }];
    expect(await provisionRelayKey(env)).toBe("kept");
    expect(calls).toContainEqual(
      expect.objectContaining({
        path: "/model/delete",
        body: { id: "leftover" },
      }),
    );
    expect(models).toEqual([]);
  });

  it("refuses and deletes a key whose scope is wider than requested", async () => {
    answers["POST /key/generate"] = [
      { status: 200, body: { key: "sk-wide" } },
      { status: 200, body: {} },
    ];
    await expect(provisionRelayKey(env)).rejects.toThrow(
      /does not enforce its relay management scope/,
    );
    expect(existsSync(env.relayKeyFile)).toBe(false);
    expect(models).toEqual([]);
    expect(calls.at(-1)).toMatchObject({
      path: "/key/delete",
      body: { key_aliases: [RELAY_KEY_ALIAS] },
    });
  });
});

describe("provisionKeys", () => {
  it("issues both keys", async () => {
    expect(await provisionKeys(env)).toEqual({
      inventory: "created",
      relay: "created",
    });
    expect(readFileSync(env.inventoryKeyFile, "utf8")).toBe("sk-inventory\n");
    expect(readFileSync(env.relayKeyFile, "utf8")).toBe("sk-relay\n");
  });
});

describe("provisionRouterDeployments", () => {
  it("does nothing when no router is configured", async () => {
    const outcome = await provisionRouterDeployments(env);
    expect(outcome).toEqual({ created: [], kept: [] });
    expect(calls).toEqual([]);
  });

  it("creates the missing auto-router deployments and keeps existing ones", async () => {
    env.routerModels = [
      "raiversed/free",
      "raiversed/efficient",
      "raiversed/frontier",
    ];
    models.push({
      model_name: "raiversed/free",
      litellm_params: routerDeploymentParams("raiversed/free"),
      model_info: { id: "deployment-existing" },
    });

    const outcome = await provisionRouterDeployments(env);

    expect(outcome).toEqual({
      created: ["raiversed/efficient", "raiversed/frontier"],
      kept: ["raiversed/free"],
    });
    const created = calls.filter(
      (call) => call.method === "POST" && call.path === "/model/new",
    );
    expect(
      created.map((call) => (call.body as { model_name: string }).model_name),
    ).toEqual(["raiversed/efficient", "raiversed/frontier"]);
    for (const call of created) {
      const name = (call.body as { model_name: string }).model_name;
      expect(routerSentinelFor(name)).toBe(`__router_unrouted__/${name}`);
      expect(call.body).toMatchObject({
        litellm_params: routerDeploymentParams(name),
      });
    }
  });

  it("refuses a sentinel that collides with a real deployment", async () => {
    env.routerModels = ["raiversed/free"];
    models.push({
      model_name: "__router_unrouted__/raiversed/free",
      litellm_params: { model: "openai/gpt-4o" },
      model_info: { id: "real-model" },
    });
    await expect(provisionRouterDeployments(env)).rejects.toThrow(
      /sentinel '.*' for 'raiversed\/free' already exists/,
    );
    expect(
      calls.some(
        (call) => call.method === "POST" && call.path === "/model/new",
      ),
    ).toBe(false);
  });

  it("refuses to keep an existing router with wrong params", async () => {
    env.routerModels = ["raiversed/free"];
    models.push({
      model_name: "raiversed/free",
      litellm_params: { model: "openai/gpt-4o" },
      model_info: { id: "deployment-existing" },
    });
    await expect(provisionRouterDeployments(env)).rejects.toThrow(
      /not the expected fail-closed auto-router/,
    );
  });

  it("validates every router before creating any deployment", async () => {
    env.routerModels = ["raiversed/efficient", "raiversed/free"];
    models.push({
      model_name: "raiversed/free",
      litellm_params: { model: "openai/gpt-4o" },
      model_info: { id: "deployment-existing" },
    });
    await expect(provisionRouterDeployments(env)).rejects.toThrow(
      /not the expected fail-closed auto-router/,
    );
    expect(
      calls.some(
        (call) => call.method === "POST" && call.path === "/model/new",
      ),
    ).toBe(false);
  });

  it("refuses an existing router whose tiers point elsewhere", async () => {
    env.routerModels = ["raiversed/free"];
    const params = routerDeploymentParams("raiversed/free");
    const config = params.complexity_router_config as {
      tiers: Record<string, string[]>;
    };
    config.tiers.SIMPLE = ["raiversed/unrouted"];
    models.push({
      model_name: "raiversed/free",
      litellm_params: params,
      model_info: { id: "deployment-existing" },
    });
    await expect(provisionRouterDeployments(env)).rejects.toThrow(
      /tier SIMPLE does not point at the missing sentinel/,
    );
  });

  it("fails loud when the gateway refuses a router deployment", async () => {
    env.routerModels = ["raiversed/free"];
    modelNewStatuses = [500];
    await expect(provisionRouterDeployments(env)).rejects.toThrow(
      /router deployment/,
    );
  });

  it("fails loud when the gateway model list is unavailable", async () => {
    env.routerModels = ["raiversed/free"];
    modelInfoStatuses = [500];
    await expect(provisionRouterDeployments(env)).rejects.toThrow(
      /model list unavailable/,
    );
  });
});

describe("loadProvisionEnv", () => {
  it("requires every variable and trims the trailing slash", () => {
    expect(() => loadProvisionEnv({})).toThrow(/LITELLM_URL/);
    expect(
      loadProvisionEnv({
        LITELLM_URL: "http://litellm:4000/",
        LITELLM_INVENTORY_KEY_FILE: "/k/inventory",
        LITELLM_STATE_FILE: "/s",
      }).gatewayUrl,
    ).toBe("http://litellm:4000");
  });

  it("keeps the configured inventory key path", () => {
    expect(
      loadProvisionEnv({
        LITELLM_URL: "http://litellm:4000",
        LITELLM_INVENTORY_KEY_FILE: "/run/keys/inventory",
        LITELLM_STATE_FILE: "/s",
      }).inventoryKeyFile,
    ).toBe("/run/keys/inventory");
  });

  it("defaults the relay key path and accepts an override", () => {
    const base = {
      LITELLM_URL: "http://litellm:4000",
      LITELLM_INVENTORY_KEY_FILE: "/k/inventory",
      LITELLM_STATE_FILE: "/s",
    };
    expect(loadProvisionEnv(base).relayKeyFile).toBe(
      "/run/litellm-provisioner/relay-key",
    );
    expect(
      loadProvisionEnv({
        ...base,
        LITELLM_RELAY_KEY_FILE: "/run/keys/relay",
      }).relayKeyFile,
    ).toBe("/run/keys/relay");
  });

  it("parses the configured router models, empty by default", () => {
    const base = {
      LITELLM_URL: "http://litellm:4000",
      LITELLM_INVENTORY_KEY_FILE: "/k/inventory",
      LITELLM_STATE_FILE: "/s",
    };
    expect(loadProvisionEnv(base).routerModels).toEqual([]);
    expect(
      loadProvisionEnv({
        ...base,
        GATEWAY_ROUTER_MODELS: "acme/free, acme/efficient, acme/free",
      }).routerModels,
    ).toEqual(["acme/free", "acme/efficient"]);
  });
});
