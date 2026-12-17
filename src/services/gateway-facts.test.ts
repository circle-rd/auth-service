import { describe, expect, it } from "vitest";
import { gatewayFactsFromMetadata } from "./gateway-facts.js";

describe("gatewayFactsFromMetadata", () => {
  it("derives pricing, capabilities and context length from mirrored metadata", () => {
    expect(
      gatewayFactsFromMetadata({
        pricing: {
          free: false,
          inputPerToken: 0.000002,
          outputPerToken: 0.000006,
          source: "litellm",
          stale: false,
        },
        supports: { functionCalling: true, vision: true },
        mode: "chat",
        tags: ["text", "tools"],
        contextLength: 128000,
      }),
    ).toEqual({
      pricing: {
        free: false,
        inputPerToken: 0.000002,
        outputPerToken: 0.000006,
      },
      supports: {
        functionCalling: true,
        vision: true,
        videoInput: false,
        audioInput: false,
        audioOutput: false,
      },
      mode: "chat",
      tags: ["text", "tools"],
      contextLength: 128000,
    });
  });

  it("keeps the facts but drops a malformed pricing block", () => {
    expect(
      gatewayFactsFromMetadata({
        pricing: { free: "yes" },
        mode: "chat",
        tags: ["text"],
      }),
    ).toEqual({
      pricing: null,
      supports: null,
      mode: "chat",
      tags: ["text"],
      contextLength: null,
    });
  });

  it("omits the whole row when the metadata does not parse", () => {
    expect(gatewayFactsFromMetadata("not-an-object")).toBeNull();
    expect(gatewayFactsFromMetadata({ mode: "x".repeat(65) })).toBeNull();
  });

  it("returns empty facts for an empty metadata row", () => {
    expect(gatewayFactsFromMetadata({})).toEqual({
      pricing: null,
      supports: null,
      mode: null,
      tags: [],
      contextLength: null,
    });
  });
});
