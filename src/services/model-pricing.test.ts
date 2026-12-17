import { describe, expect, it } from "vitest";
import {
  priceReadOf,
  resolvePricing,
  storedPricingOf,
  type EffectivePricing,
} from "./model-pricing.js";

const priced: EffectivePricing = {
  free: false,
  inputPerToken: 0.000001,
  outputPerToken: 0.000002,
  source: "litellm",
  stale: false,
};

describe("resolvePricing", () => {
  it("treats a model with no tariff as free by default", () => {
    expect(
      resolvePricing(
        { status: "ok", inputPerToken: null, outputPerToken: null },
        null,
      ),
    ).toEqual({
      free: true,
      inputPerToken: 0,
      outputPerToken: 0,
      source: "default-free",
      stale: false,
    });
  });

  it("keeps an explicit zero tariff as a declared free model", () => {
    expect(
      resolvePricing(
        { status: "ok", inputPerToken: 0, outputPerToken: 0 },
        priced,
      ),
    ).toEqual({
      free: true,
      inputPerToken: 0,
      outputPerToken: 0,
      source: "litellm",
      stale: false,
    });
  });

  it("prices a model from a successful read", () => {
    expect(
      resolvePricing(
        { status: "ok", inputPerToken: 0.000001, outputPerToken: 0.000002 },
        null,
      ),
    ).toEqual(priced);
  });

  it("reads a missing output tariff as zero, as LiteLLM does", () => {
    expect(
      resolvePricing(
        { status: "ok", inputPerToken: 0.000001, outputPerToken: null },
        null,
      ),
    ).toEqual({ ...priced, outputPerToken: 0 });
  });

  it("keeps the last known tariff, marked stale, when the read fails", () => {
    expect(resolvePricing({ status: "unavailable" }, priced)).toEqual({
      ...priced,
      stale: true,
    });
  });

  it("never turns a priced model into a free one because a read failed", () => {
    expect(resolvePricing({ status: "unavailable" }, priced).free).toBe(false);
  });

  it("marks a model first seen during a failed read as free and stale", () => {
    expect(resolvePricing({ status: "unavailable" }, null)).toEqual({
      free: true,
      inputPerToken: 0,
      outputPerToken: 0,
      source: "default-free",
      stale: true,
    });
  });
});

describe("priceReadOf", () => {
  it("reports unavailable when the listing failed, whatever the tariff", () => {
    expect(
      priceReadOf("unavailable", { inputPerToken: 1, outputPerToken: 1 }),
    ).toEqual({ status: "unavailable" });
  });

  it("reads a model absent from the details as unpriced", () => {
    expect(priceReadOf("ok", null)).toEqual({
      status: "ok",
      inputPerToken: null,
      outputPerToken: null,
    });
  });
});

describe("storedPricingOf", () => {
  it("returns null when no pricing was stored yet", () => {
    expect(storedPricingOf({ mode: "chat" })).toBeNull();
  });

  it("round-trips a stored tariff", () => {
    expect(storedPricingOf({ pricing: priced })).toEqual(priced);
  });

  it("refuses a corrupt stored tariff instead of reading it as free", () => {
    expect(() =>
      storedPricingOf({ pricing: { ...priced, inputPerToken: "1" } }),
    ).toThrow();
  });
});
