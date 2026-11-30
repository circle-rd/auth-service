import { describe, expect, it } from "vitest";
import { routingInputOf, routingInputsOf } from "./inputs.js";

const pricing = {
  free: false,
  inputPerToken: 0.000001,
  outputPerToken: 0.000002,
  source: "litellm",
  stale: false,
};

describe("routingInputOf", () => {
  it("reads mode, pricing, quality and speed from the mirror metadata", () => {
    expect(
      routingInputOf({
        name: "u-a/model",
        metadata: {
          mode: "chat",
          pricing,
          qualityTier: 3,
          speedTier: "fast",
        },
      }),
    ).toEqual({
      model: "u-a/model",
      mode: "chat",
      pricing,
      qualityTier: 3,
      speedTier: "fast",
    });
  });

  it("treats a model without stored pricing as newly announced and free", () => {
    expect(
      routingInputOf({ name: "u-a/new", metadata: { mode: "chat" } }),
    ).toEqual({
      model: "u-a/new",
      mode: "chat",
      pricing: {
        free: true,
        inputPerToken: 0,
        outputPerToken: 0,
        source: "default-free",
        stale: false,
      },
      qualityTier: null,
      speedTier: null,
    });
  });

  it("never makes a router itself a candidate", () => {
    expect(
      routingInputOf({
        name: "FRONTIER_Router",
        metadata: { mode: "chat", router: true, pricing },
      }),
    ).toBeNull();
  });

  it("leaves an unknown mode to the plan builder", () => {
    expect(
      routingInputOf({
        name: "u-a/x",
        metadata: { mode: "moderation", pricing },
      })?.mode,
    ).toBe("moderation");
  });

  it("refuses corrupt stored pricing instead of reading it as free", () => {
    expect(() =>
      routingInputOf({
        name: "u-a/x",
        metadata: { mode: "chat", pricing: { ...pricing, free: "yes" } },
      }),
    ).toThrow();
  });

  it("drops routers from a model list", () => {
    const inputs = routingInputsOf([
      { name: "u-a/x", metadata: { mode: "chat", pricing } },
      { name: "router", metadata: { mode: "chat", router: true } },
    ]);
    expect(inputs.map((input) => input.model)).toEqual(["u-a/x"]);
  });
});
