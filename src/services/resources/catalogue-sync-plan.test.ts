import { describe, expect, it } from "vitest";
import {
  catalogueLocatorOf,
  planCatalogueSync,
} from "./catalogue-sync-plan.js";

describe("catalogueLocatorOf", () => {
  it("prefixes the owner slug so the gateway name survives the first-segment split", () => {
    expect(catalogueLocatorOf("catalogue", "openai/gpt-5.6-sol")).toBe(
      "catalogue/openai/gpt-5.6-sol",
    );
  });

  it("projects names with whitespace the way the gateway mirror does", () => {
    expect(catalogueLocatorOf("catalogue", "FRONTIER Router")).toBe(
      "catalogue/FRONTIER_Router",
    );
  });
});

describe("planCatalogueSync", () => {
  it("declares a model whose resource does not exist yet", () => {
    const plan = planCatalogueSync(
      "catalogue",
      ["openai/gpt-5.6-sol"],
      new Set(),
    );
    expect(plan).toEqual([
      {
        kind: "declare",
        model: "openai/gpt-5.6-sol",
        uri: "llm://catalogue/openai/gpt-5.6-sol",
        locator: "catalogue/openai/gpt-5.6-sol",
      },
    ]);
  });

  it("reports a model whose resource already exists as present", () => {
    const plan = planCatalogueSync(
      "catalogue",
      ["openai/gpt-5.6-sol"],
      new Set(["llm://catalogue/openai/gpt-5.6-sol"]),
    );
    expect(plan).toEqual([
      {
        kind: "present",
        model: "openai/gpt-5.6-sol",
        uri: "llm://catalogue/openai/gpt-5.6-sol",
      },
    ]);
  });

  it("does not match a resource owned by another application", () => {
    const plan = planCatalogueSync(
      "catalogue",
      ["openai/gpt-5.6-sol"],
      new Set(["llm://raiversed/openai/gpt-5.6-sol"]),
    );
    expect(plan[0]?.kind).toBe("declare");
  });

  it("rejects a duplicate model name instead of declaring it twice", () => {
    const plan = planCatalogueSync(
      "catalogue",
      ["openai/gpt-5.6-sol", "openai/gpt-5.6-sol"],
      new Set(),
    );
    expect(plan.map((a) => a.kind)).toEqual(["declare", "invalid"]);
  });

  it("rejects model names that canonicalise to the same locator", () => {
    const plan = planCatalogueSync(
      "catalogue",
      ["FRONTIER Router", "FRONTIER_Router"],
      new Set(),
    );
    expect(plan.map((a) => a.kind)).toEqual(["declare", "invalid"]);
    expect(plan[1]).toMatchObject({ reason: "duplicate model locator" });
  });

  it("marks a name that cannot form a locator as invalid", () => {
    const plan = planCatalogueSync(
      "catalogue",
      ["bad name with\u0000nul"],
      new Set(),
    );
    expect(plan[0]?.kind).toBe("invalid");
  });
});
