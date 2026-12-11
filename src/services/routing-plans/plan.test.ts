import { describe, expect, it } from "vitest";
import type { EffectivePricing } from "./pricing.js";
import {
  buildRoutingPlan,
  modalityOfMode,
  type RoutingCandidateInput,
} from "./plan.js";

function paid(perToken: number): EffectivePricing {
  return {
    free: false,
    inputPerToken: perToken,
    outputPerToken: perToken,
    source: "litellm",
    stale: false,
  };
}

const FREE: EffectivePricing = {
  free: true,
  inputPerToken: 0,
  outputPerToken: 0,
  source: "default-free",
  stale: false,
};

function chat(
  model: string,
  overrides: Partial<RoutingCandidateInput> = {},
): RoutingCandidateInput {
  return {
    model,
    mode: "chat",
    pricing: paid(1),
    qualityTier: 2,
    speedTier: "medium",
    ...overrides,
  };
}

describe("modalityOfMode", () => {
  it("maps LiteLLM modes to routing modalities", () => {
    expect(modalityOfMode("chat")).toBe("chat");
    expect(modalityOfMode("embedding")).toBe("embedding");
    expect(modalityOfMode("image_generation")).toBe("image");
    expect(modalityOfMode("audio_speech")).toBe("speech");
    expect(modalityOfMode("video_generation")).toBe("video");
    expect(modalityOfMode("moderation")).toBeNull();
    expect(modalityOfMode(null)).toBeNull();
  });
});

describe("buildRoutingPlan", () => {
  it("selects the free policy among zero-cost models, best quality first", () => {
    const plan = buildRoutingPlan([
      chat("u-a/paid-top", { pricing: paid(5), qualityTier: 3 }),
      chat("u-a/free-mid", { pricing: FREE, qualityTier: 2 }),
      chat("u-a/free-top", { pricing: FREE, qualityTier: 3 }),
      chat("u-a/free-unknown", { pricing: FREE, qualityTier: null }),
    ]);
    const free = plan.policies.free.chat;
    expect(free.target).toBe("u-a/free-top");
    expect(free.candidates.map((c) => c.model)).toEqual([
      "u-a/free-top",
      "u-a/free-mid",
      "u-a/free-unknown",
    ]);
  });

  it("keeps unknown quality as a fallback behind known quality", () => {
    const plan = buildRoutingPlan([
      chat("u-a/unknown", { qualityTier: null }),
      chat("u-a/known", { qualityTier: 2 }),
    ]);
    expect(plan.policies.frontier.chat.candidates.map((c) => c.model)).toEqual([
      "u-a/known",
      "u-a/unknown",
    ]);
    expect(plan.policies.efficient.chat.candidates.map((c) => c.model)).toEqual(
      ["u-a/known", "u-a/unknown"],
    );
  });

  it("routes both paid policies to a lone free model of unknown quality", () => {
    const plan = buildRoutingPlan([
      chat("u-a/free-unknown", {
        pricing: FREE,
        qualityTier: null,
        speedTier: "fast",
      }),
    ]);
    expect(plan.policies.efficient.chat.target).toBe("u-a/free-unknown");
    expect(plan.policies.frontier.chat.target).toBe("u-a/free-unknown");
  });

  it("shortcuts both paid policies to a free fast model of top quality", () => {
    const plan = buildRoutingPlan([
      chat("u-a/paid-top", {
        pricing: paid(5),
        qualityTier: 3,
        speedTier: "fast",
      }),
      chat("u-a/free-top", {
        pricing: FREE,
        qualityTier: 3,
        speedTier: "fast",
      }),
      chat("u-a/paid-mid", {
        pricing: paid(1),
        qualityTier: 2,
        speedTier: "fast",
      }),
    ]);
    expect(plan.policies.efficient.chat.target).toBe("u-a/free-top");
    expect(plan.policies.frontier.chat.target).toBe("u-a/free-top");
  });

  it("prefers paid models over a free model that is not fast", () => {
    const plan = buildRoutingPlan([
      chat("u-a/free-top-slow", {
        pricing: FREE,
        qualityTier: 3,
        speedTier: "slow",
      }),
      chat("u-a/paid-mid", {
        pricing: paid(1),
        qualityTier: 2,
        speedTier: "medium",
      }),
    ]);
    expect(plan.policies.efficient.chat.target).toBe("u-a/paid-mid");
    expect(plan.policies.frontier.chat.target).toBe("u-a/paid-mid");
    expect(plan.policies.frontier.chat.candidates.map((c) => c.model)).toEqual([
      "u-a/paid-mid",
      "u-a/free-top-slow",
    ]);
  });

  it("uses a slow free model when it is the only one", () => {
    const plan = buildRoutingPlan([
      chat("u-a/free-slow", {
        pricing: FREE,
        qualityTier: 3,
        speedTier: "slow",
      }),
    ]);
    expect(plan.policies.efficient.chat.target).toBe("u-a/free-slow");
    expect(plan.policies.frontier.chat.target).toBe("u-a/free-slow");
  });

  it("gives a free fast model of lower quality no shortcut for frontier", () => {
    const plan = buildRoutingPlan([
      chat("u-a/free-fast-q2", {
        pricing: FREE,
        qualityTier: 2,
        speedTier: "fast",
      }),
      chat("u-a/paid-q3", {
        pricing: paid(5),
        qualityTier: 3,
        speedTier: "medium",
      }),
    ]);
    expect(plan.policies.frontier.chat.target).toBe("u-a/paid-q3");
  });

  it("picks the highest quality for frontier, then speed, then cost", () => {
    const plan = buildRoutingPlan([
      chat("u-a/q3-slow", { qualityTier: 3, speedTier: "slow" }),
      chat("u-a/q3-fast", { qualityTier: 3, speedTier: "fast" }),
      chat("u-a/q2", { qualityTier: 2, speedTier: "fast" }),
    ]);
    expect(plan.policies.frontier.chat.target).toBe("u-a/q3-fast");
    expect(plan.policies.frontier.chat.candidates.map((c) => c.model)).toEqual([
      "u-a/q3-fast",
      "u-a/q3-slow",
      "u-a/q2",
    ]);
  });

  it("drops quality 1 from efficient and scores the rest", () => {
    const plan = buildRoutingPlan([
      chat("u-a/cheap-q1", { pricing: FREE, qualityTier: 1 }),
      chat("u-a/mid-q2", {
        pricing: paid(2),
        qualityTier: 2,
        speedTier: "fast",
      }),
      chat("u-a/pricey-q3", {
        pricing: paid(10),
        qualityTier: 3,
        speedTier: "fast",
      }),
    ]);
    const efficient = plan.policies.efficient.chat.candidates;
    expect(efficient.map((c) => c.model)).not.toContain("u-a/cheap-q1");
    expect(efficient.every((c) => c.score !== null)).toBe(true);
    expect(efficient[0]?.score).toBeGreaterThanOrEqual(
      efficient[1]?.score ?? 0,
    );
  });

  it("treats a missing speed as medium", () => {
    const plan = buildRoutingPlan([
      chat("u-a/unknown-speed", { speedTier: null, qualityTier: 3 }),
    ]);
    expect(plan.policies.frontier.chat.candidates[0]?.speed).toBe("medium");
  });

  it("excludes models whose mode is unknown or not routable", () => {
    const plan = buildRoutingPlan([
      chat("u-a/no-mode", { mode: null }),
      chat("u-a/moderation", { mode: "moderation" }),
    ]);
    expect(plan.policies.free.chat).toEqual({ target: null, candidates: [] });
  });

  it("separates modalities in the plan", () => {
    const plan = buildRoutingPlan([
      chat("u-a/chat"),
      { ...chat("u-a/embed", { mode: "embedding" }) },
    ]);
    expect(plan.policies.frontier.chat.target).toBe("u-a/chat");
    expect(plan.policies.frontier.embedding.target).toBe("u-a/embed");
    expect(plan.policies.frontier.image.target).toBeNull();
  });

  it("returns the same plan whatever the input order", () => {
    const inputs = [
      chat("u-a/one", { qualityTier: 3, speedTier: "fast" }),
      chat("u-a/two", { qualityTier: 3, speedTier: "fast" }),
      chat("u-a/three", { pricing: FREE, qualityTier: 2 }),
    ];
    expect(buildRoutingPlan(inputs)).toEqual(
      buildRoutingPlan([...inputs].reverse()),
    );
  });

  it("rejects duplicate models instead of choosing one", () => {
    expect(() => buildRoutingPlan([chat("u-a/x"), chat("u-a/x")])).toThrow(
      "duplicate model",
    );
  });

  it("returns an empty selection for every policy when no model qualifies", () => {
    const plan = buildRoutingPlan([]);
    expect(plan.schema).toBe(1);
    expect(plan.policies.efficient.chat).toEqual({
      target: null,
      candidates: [],
    });
  });
});
