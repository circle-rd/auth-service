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

  it("infers chat for an untagged relay model, and a tag still wins", () => {
    expect(routingInputOf({ name: "u-a/x", metadata: { pricing } })?.mode).toBe(
      "chat",
    );
    expect(
      routingInputOf({
        name: "u-a/e",
        metadata: { tags: ["embedding"], pricing },
      })?.mode,
    ).toBe("embedding");
    expect(
      routingInputOf({ name: "u-a/i", metadata: { tags: ["image"], pricing } })
        ?.mode,
    ).toBe("image_generation");
    expect(
      routingInputOf({ name: "u-a/s", metadata: { tags: ["speech"], pricing } })
        ?.mode,
    ).toBe("audio_speech");
    expect(
      routingInputOf({ name: "u-a/v", metadata: { tags: ["video"], pricing } })
        ?.mode,
    ).toBe("video_generation");
    expect(
      routingInputOf({
        name: "u-a/unknown",
        metadata: { tags: ["other"], pricing },
      })?.mode,
    ).toBeNull();
  });

  it("prefers the modelFacts namespace over the legacy top-level fields", () => {
    expect(
      routingInputOf({
        name: "u-a/model",
        metadata: {
          mode: "chat",
          pricing,
          qualityTier: 1,
          speedTier: "slow",
          modelFacts: {
            qualityTier: 3,
            speedTier: "fast",
            updatedAt: "2026-11-30T09:59:30.000Z",
          },
        },
      }),
    ).toMatchObject({ qualityTier: 3, speedTier: "fast" });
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
