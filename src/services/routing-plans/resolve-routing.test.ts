import { describe, expect, it } from "vitest";
import type { GatewayModel } from "../gateway-inventory-mirror.js";
import {
  emptyRoutingTargets,
  resolveRoutingTargets,
} from "./resolve-routing.js";
import { MemoryRoutingPlanStore, type RoutingPlanStore } from "./store.js";
import type { RoutingPlan } from "./plan.js";

const identity = { subjectId: "user-a", applicationId: "acme", pool: null };

function priced(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    mode: "chat",
    pricing: {
      free: false,
      inputPerToken: 0.000001,
      outputPerToken: 0.000001,
      source: "litellm",
      stale: false,
    },
    qualityTier: 2,
    speedTier: "medium",
    ...overrides,
  };
}

const models: GatewayModel[] = [
  { name: "u-a/top", metadata: priced({ qualityTier: 3, speedTier: "fast" }) },
  {
    name: "u-a/free",
    metadata: priced({
      qualityTier: 2,
      pricing: {
        free: true,
        inputPerToken: 0,
        outputPerToken: 0,
        source: "default-free",
        stale: false,
      },
    }),
  },
  { name: "u-a/router", metadata: priced({ router: true }) },
];

class CountingStore implements RoutingPlanStore {
  readonly inner = new MemoryRoutingPlanStore();
  gets = 0;
  sets = 0;
  async get(key: string): Promise<RoutingPlan | null> {
    this.gets += 1;
    return this.inner.get(key);
  }
  async set(key: string, plan: RoutingPlan): Promise<void> {
    this.sets += 1;
    return this.inner.set(key, plan);
  }
}

describe("resolveRoutingTargets", () => {
  it("builds the three chat targets and caches the plan", async () => {
    const store = new CountingStore();
    const first = await resolveRoutingTargets(identity, models, { store });
    expect(first).toEqual({
      "raiversed/free": "u-a/free",
      "raiversed/efficient": "u-a/top",
      "raiversed/frontier": "u-a/top",
    });
    expect(store.sets).toBe(1);

    const second = await resolveRoutingTargets(identity, models, { store });
    expect(second).toEqual(first);
    expect(store.gets).toBe(2);
    expect(store.sets).toBe(1);
  });

  it("returns no target when nothing is routable", async () => {
    const store = new CountingStore();
    await expect(
      resolveRoutingTargets(identity, [], { store }),
    ).resolves.toEqual(emptyRoutingTargets());
    expect(store.gets).toBe(0);
    expect(store.sets).toBe(0);
  });

  it("recomputes when the cache read fails, then still returns the plan", async () => {
    const failing: RoutingPlanStore = {
      async get() {
        throw new Error("redis down");
      },
      async set() {
        throw new Error("redis down");
      },
    };
    await expect(
      resolveRoutingTargets(identity, models, { store: failing }),
    ).resolves.toEqual({
      "raiversed/free": "u-a/free",
      "raiversed/efficient": "u-a/top",
      "raiversed/frontier": "u-a/top",
    });
  });
});
