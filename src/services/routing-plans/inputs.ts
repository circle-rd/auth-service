import { z } from "zod";
import type { GatewayModel } from "../gateway-inventory-mirror.js";
import { modelFactsOf } from "../model-facts.js";
import { resolvePricing, storedPricingOf } from "./pricing.js";
import type { RoutingCandidateInput } from "./plan.js";

const modelMetadataSchema = z
  .object({
    mode: z.string().nullish(),
    router: z.boolean().optional(),
    qualityTier: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullish(),
    speedTier: z.enum(["fast", "medium", "slow"]).nullish(),
  })
  .passthrough();

/**
 * The routing inputs a mirrored model carries. A router is not itself a
 * candidate. A model without stored pricing is a newly announced model, free
 * by the Q6 rule; the next sync writes its tariff.
 */
export function routingInputOf(
  model: GatewayModel,
): RoutingCandidateInput | null {
  const metadata = modelMetadataSchema.parse(model.metadata);
  if (metadata.router === true) return null;
  const facts = modelFactsOf(model.metadata);
  return {
    model: model.name,
    mode: metadata.mode ?? null,
    pricing:
      storedPricingOf(model.metadata) ??
      resolvePricing(
        { status: "ok", inputPerToken: null, outputPerToken: null },
        null,
      ),
    qualityTier: facts?.qualityTier ?? metadata.qualityTier ?? null,
    speedTier: facts?.speedTier ?? metadata.speedTier ?? null,
  };
}

export function routingInputsOf(
  models: readonly GatewayModel[],
): RoutingCandidateInput[] {
  const inputs: RoutingCandidateInput[] = [];
  for (const model of models) {
    const input = routingInputOf(model);
    if (input !== null) inputs.push(input);
  }
  return inputs;
}
