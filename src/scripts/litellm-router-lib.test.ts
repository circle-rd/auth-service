import { describe, expect, it } from "vitest";
import {
  routerDeploymentParams,
  routerParamsMismatch,
  routerSentinelFor,
} from "./litellm-router-lib.js";

describe("routerDeploymentParams", () => {
  it("points every tier at the router-specific missing sentinel", () => {
    expect(routerSentinelFor("raiversed/free")).toBe(
      "__router_unrouted__/raiversed/free",
    );
    expect(routerDeploymentParams("raiversed/free")).toEqual({
      model: "auto_router/complexity_router",
      complexity_router_config: {
        tiers: {
          SIMPLE: ["__router_unrouted__/raiversed/free"],
          MEDIUM: ["__router_unrouted__/raiversed/free"],
          COMPLEX: ["__router_unrouted__/raiversed/free"],
          REASONING: ["__router_unrouted__/raiversed/free"],
        },
      },
    });
  });
});

describe("routerParamsMismatch", () => {
  it("accepts the expected params", () => {
    expect(
      routerParamsMismatch(
        "raiversed/free",
        routerDeploymentParams("raiversed/free"),
      ),
    ).toBeNull();
  });

  it("reports missing, wrong-model and wrong-tier params", () => {
    expect(routerParamsMismatch("raiversed/free", undefined)).toMatch(
      /missing/,
    );
    expect(
      routerParamsMismatch("raiversed/free", {
        ...routerDeploymentParams("raiversed/free"),
        model: "openai/gpt-4o",
      }),
    ).toMatch(/unexpected/);
    const params = routerDeploymentParams("raiversed/free");
    const config = params.complexity_router_config as {
      tiers: Record<string, string[]>;
    };
    config.tiers.COMPLEX = ["raiversed/free"];
    expect(routerParamsMismatch("raiversed/free", params)).toMatch(
      /tier COMPLEX/,
    );
  });
});
