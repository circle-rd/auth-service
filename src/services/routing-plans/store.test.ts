import { afterEach, describe, expect, it, vi } from "vitest";
import { buildRoutingPlan } from "./plan.js";
import { MemoryRoutingPlanStore, ROUTING_PLAN_TTL_SECONDS } from "./store.js";

const plan = buildRoutingPlan([
  {
    model: "u-a/x",
    mode: "chat",
    pricing: {
      free: true,
      inputPerToken: 0,
      outputPerToken: 0,
      source: "default-free",
      stale: false,
    },
    qualityTier: 2,
    speedTier: "fast",
  },
]);

afterEach(() => {
  vi.useRealTimers();
});

describe("MemoryRoutingPlanStore", () => {
  it("round-trips a plan", async () => {
    const store = new MemoryRoutingPlanStore();
    await store.set("k", plan);
    await expect(store.get("k")).resolves.toEqual(plan);
  });

  it("expires a plan after its TTL", async () => {
    vi.useFakeTimers();
    const store = new MemoryRoutingPlanStore();
    await store.set("k", plan);
    vi.advanceTimersByTime(ROUTING_PLAN_TTL_SECONDS * 1000 + 1);
    await expect(store.get("k")).resolves.toBeNull();
  });

  it("returns null for an unknown key", async () => {
    await expect(
      new MemoryRoutingPlanStore().get("missing"),
    ).resolves.toBeNull();
  });
});
