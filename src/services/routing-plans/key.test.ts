import { describe, expect, it } from "vitest";
import { routingPlanKey } from "./key.js";
import type { RoutingCandidateInput } from "./plan.js";

const identity = { subjectId: "user-a", applicationId: "acme", pool: "org-1" };

function input(
  model: string,
  overrides: Partial<RoutingCandidateInput> = {},
): RoutingCandidateInput {
  return {
    model,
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

describe("routingPlanKey", () => {
  it("is stable whatever the input order", () => {
    expect(routingPlanKey(identity, [input("a"), input("b")])).toBe(
      routingPlanKey(identity, [input("b"), input("a")]),
    );
  });

  it("changes with the credential", () => {
    expect(routingPlanKey(identity, [input("a")])).not.toBe(
      routingPlanKey({ ...identity, subjectId: "user-b" }, [input("a")]),
    );
    expect(routingPlanKey(identity, [input("a")])).not.toBe(
      routingPlanKey({ ...identity, pool: null }, [input("a")]),
    );
  });

  it("changes with a price, quality or speed change", () => {
    const base = routingPlanKey(identity, [input("a")]);
    expect(
      routingPlanKey(identity, [
        input("a", {
          pricing: { ...input("a").pricing, inputPerToken: 0.000002 },
        }),
      ]),
    ).not.toBe(base);
    expect(routingPlanKey(identity, [input("a", { qualityTier: 3 })])).not.toBe(
      base,
    );
    expect(
      routingPlanKey(identity, [input("a", { speedTier: "fast" })]),
    ).not.toBe(base);
  });

  it("marks the tariff state in the key", () => {
    const stale = input("a", {
      pricing: { ...input("a").pricing, stale: true },
    });
    expect(routingPlanKey(identity, [stale])).not.toBe(
      routingPlanKey(identity, [input("a")]),
    );
  });

  it("is an opaque namespaced key", () => {
    const key = routingPlanKey(identity, [input("a")]);
    expect(key).toMatch(/^raiversed:autorouter:plan:v1:[a-f0-9]{64}$/);
    expect(key).not.toContain("user-a");
  });
});
