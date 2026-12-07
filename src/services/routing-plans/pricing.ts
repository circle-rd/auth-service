import { z } from "zod";

export type PriceRead =
  | {
      status: "ok";
      inputPerToken: number | null;
      outputPerToken: number | null;
    }
  | { status: "unavailable" };

export type PriceSource = "litellm" | "default-free";

export interface EffectivePricing {
  free: boolean;
  inputPerToken: number;
  outputPerToken: number;
  source: PriceSource;
  stale: boolean;
}

const FREE_BY_DEFAULT: EffectivePricing = {
  free: true,
  inputPerToken: 0,
  outputPerToken: 0,
  source: "default-free",
  stale: false,
};

const storedPricingSchema = z.object({
  free: z.boolean(),
  inputPerToken: z.number().nonnegative(),
  outputPerToken: z.number().nonnegative(),
  source: z.enum(["litellm", "default-free"]),
  stale: z.boolean(),
});

export function storedPricingOf(
  metadata: Record<string, unknown>,
): EffectivePricing | null {
  if (metadata.pricing === undefined) return null;
  return storedPricingSchema.parse(metadata.pricing);
}

export function priceReadOf(
  listing: "ok" | "unavailable",
  tariff: {
    inputPerToken: number | null;
    outputPerToken: number | null;
  } | null,
): PriceRead {
  if (listing === "unavailable") return { status: "unavailable" };
  return {
    status: "ok",
    inputPerToken: tariff?.inputPerToken ?? null,
    outputPerToken: tariff?.outputPerToken ?? null,
  };
}

export function resolvePricing(
  read: PriceRead,
  previous: EffectivePricing | null,
): EffectivePricing {
  if (read.status === "unavailable") {
    if (previous !== null) return { ...previous, stale: true };
    return { ...FREE_BY_DEFAULT, stale: true };
  }
  const { inputPerToken, outputPerToken } = read;
  if (inputPerToken === null && outputPerToken === null) {
    return FREE_BY_DEFAULT;
  }
  const input = inputPerToken ?? 0;
  const output = outputPerToken ?? 0;
  return {
    free: input === 0 && output === 0,
    inputPerToken: input,
    outputPerToken: output,
    source: "litellm",
    stale: false,
  };
}
