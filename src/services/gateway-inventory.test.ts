import { beforeEach, describe, expect, it, vi } from "vitest";
import { config } from "../config.js";

const { selectLinks, accessible } = vi.hoisted(() => ({
  selectLinks: vi.fn(),
  accessible: { items: [] as unknown[] },
}));

vi.mock("../db/index.js", () => ({
  db: {
    select: () => {
      const chain = {
        from: () => chain,
        innerJoin: () => chain,
        where: () => selectLinks(),
      };
      return chain;
    },
  },
}));
vi.mock("./resources/access.js", () => ({
  listAccessibleResources: () => Promise.resolve(accessible.items),
}));
vi.mock("./gateway-inventory-sync.js", () => ({
  syncAndAnnounce: vi.fn(),
}));

const { listGatewayEntitlements } = await import("./gateway-inventory.js");

const CALLER = { id: "app-1", slug: "app-a" };

function modelLink(metadata: Record<string, unknown>) {
  return {
    resourceId: "res-1",
    kind: "model",
    litellmId: "gpt-x",
    objectName: "gpt-x",
    parentName: "",
    metadata,
  };
}

beforeEach(() => {
  accessible.items = [
    {
      resourceId: "res-1",
      resourceUri: "llm://app-a/gpt-x",
      scheme: "llm",
      applicationSlug: "app-a",
      ownerType: "application",
    },
  ];
  Object.assign(config.resources, {
    routerModels: ["raiversed/free", "raiversed/efficient"],
  });
  selectLinks.mockReset();
});

describe("listGatewayEntitlements router models", () => {
  it("does not offer routers when the only free pricing is stale", async () => {
    selectLinks.mockResolvedValue([
      modelLink({
        pricing: {
          free: true,
          inputPerToken: 0,
          outputPerToken: 0,
          source: "default-free",
          stale: true,
        },
      }),
    ]);

    const entitlements = await listGatewayEntitlements("user-1", CALLER);

    expect(entitlements.models).toEqual(["gpt-x"]);
  });

  it("does not offer routers when the only free model is an embedding", async () => {
    selectLinks.mockResolvedValue([
      modelLink({
        mode: "embedding",
        pricing: {
          free: true,
          inputPerToken: 0,
          outputPerToken: 0,
          source: "litellm",
          stale: false,
        },
      }),
    ]);

    const entitlements = await listGatewayEntitlements("user-1", CALLER);

    expect(entitlements.models).toEqual(["gpt-x"]);
  });

  it("does not offer routers when the only free model is completion-only", async () => {
    selectLinks.mockResolvedValue([
      modelLink({
        mode: "completion",
        pricing: {
          free: true,
          inputPerToken: 0,
          outputPerToken: 0,
          source: "litellm",
          stale: false,
        },
      }),
    ]);

    const entitlements = await listGatewayEntitlements("user-1", CALLER);

    expect(entitlements.models).toEqual(["gpt-x"]);
  });

  it("offers routers when a reachable model is currently free", async () => {
    selectLinks.mockResolvedValue([
      modelLink({
        mode: "chat",
        pricing: {
          free: true,
          inputPerToken: 0,
          outputPerToken: 0,
          source: "litellm",
          stale: false,
        },
      }),
    ]);

    const entitlements = await listGatewayEntitlements("user-1", CALLER);

    expect(entitlements.models).toEqual([
      "gpt-x",
      "raiversed/free",
      "raiversed/efficient",
    ]);
  });

  it("offers routers when a reachable model is unpriced", async () => {
    selectLinks.mockResolvedValue([
      modelLink({
        mode: "chat",
        pricing: {
          free: true,
          inputPerToken: 0,
          outputPerToken: 0,
          source: "default-free",
          stale: false,
        },
      }),
    ]);

    const entitlements = await listGatewayEntitlements("user-1", CALLER);

    expect(entitlements.models).toEqual([
      "gpt-x",
      "raiversed/free",
      "raiversed/efficient",
    ]);
  });

  it("does not offer routers for a paid model", async () => {
    selectLinks.mockResolvedValue([
      modelLink({
        pricing: {
          free: false,
          inputPerToken: 0.000002,
          outputPerToken: 0.000006,
          source: "litellm",
          stale: false,
        },
      }),
    ]);

    const entitlements = await listGatewayEntitlements("user-1", CALLER);

    expect(entitlements.models).toEqual(["gpt-x"]);
  });
});
