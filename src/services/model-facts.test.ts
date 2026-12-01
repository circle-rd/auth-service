import { describe, expect, it } from "vitest";
import { modelFactsBodySchema, modelFactsOf } from "./model-facts.js";

const STORED = {
  qualityTier: 3 as const,
  speedTier: "fast" as const,
  updatedAt: "2026-11-30T09:59:30.000Z",
};

describe("modelFactsOf", () => {
  it("returns null when the mirror carries no facts", () => {
    expect(modelFactsOf({ mode: "chat" })).toBeNull();
  });

  it("parses the stored namespace", () => {
    expect(modelFactsOf({ modelFacts: STORED })).toEqual(STORED);
  });

  it("refuses a corrupt fact instead of reading a partial value", () => {
    expect(() =>
      modelFactsOf({ modelFacts: { ...STORED, qualityTier: 4 } }),
    ).toThrow();
  });
});

describe("modelFactsBodySchema", () => {
  it("accepts the payload raiversed sends", () => {
    expect(
      modelFactsBodySchema.parse({
        generatedAt: "2026-11-30T10:00:00.000Z",
        facts: [{ model: "u-a/qwen", ...STORED }],
      }).facts,
    ).toHaveLength(1);
  });

  it("refuses an unknown field and a malformed model", () => {
    expect(() =>
      modelFactsBodySchema.parse({
        generatedAt: "2026-11-30T10:00:00.000Z",
        facts: [{ model: "", ...STORED }],
      }),
    ).toThrow();
    expect(() =>
      modelFactsBodySchema.parse({
        generatedAt: "2026-11-30T10:00:00.000Z",
        facts: [{ model: "u-a/qwen", ...STORED, extra: true }],
      }),
    ).toThrow();
  });
});
