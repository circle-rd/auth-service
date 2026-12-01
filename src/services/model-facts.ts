import { z } from "zod";

export const modelQualityTierSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
]);
export type ModelQualityTier = z.infer<typeof modelQualityTierSchema>;

export const modelSpeedTierSchema = z.enum(["fast", "medium", "slow"]);
export type ModelSpeedTier = z.infer<typeof modelSpeedTierSchema>;

export const storedModelFactsSchema = z.strictObject({
  qualityTier: modelQualityTierSchema.nullable(),
  speedTier: modelSpeedTierSchema.nullable(),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type StoredModelFacts = z.infer<typeof storedModelFactsSchema>;

export const modelFactSchema = z.strictObject({
  model: z.string().min(1).max(255),
  qualityTier: modelQualityTierSchema.nullable(),
  speedTier: modelSpeedTierSchema.nullable(),
  updatedAt: z.iso.datetime({ offset: true }),
});
export type ModelFact = z.infer<typeof modelFactSchema>;

export const modelFactsBodySchema = z.strictObject({
  generatedAt: z.iso.datetime({ offset: true }),
  facts: z.array(modelFactSchema).max(2_000),
});
export type ModelFactsBody = z.infer<typeof modelFactsBodySchema>;

export function modelFactsOf(
  metadata: Record<string, unknown>,
): StoredModelFacts | null {
  if (metadata.modelFacts === undefined) return null;
  return storedModelFactsSchema.parse(metadata.modelFacts);
}
