import { ERR } from "../../errors.js";

import type { UsdPricing } from "./types.js";

const DECIMAL_RE = /^(0|[1-9][0-9]{0,11})(\.[0-9]{1,18})?$/;
const MICRO_PER_EUR = 1_000_000n;

function parseDecimal(value: string): { units: bigint; scale: number } {
  if (!DECIMAL_RE.test(value)) {
    throw ERR.WAL_004("Cost must be a plain decimal number");
  }
  const [whole = "0", fraction = ""] = value.split(".");
  return { units: BigInt(whole + fraction), scale: fraction.length };
}

/**
 * Price a provider cost in US dollars into micro-euros: exchange rate, then
 * margin. Exact integer arithmetic, rounded up, never below one micro-euro for
 * a positive cost, so a billable call is never free.
 */
export function usdToMicroEur(costUsd: string, pricing: UsdPricing): bigint {
  const cost = parseDecimal(costUsd);
  if (cost.units === 0n) {
    throw ERR.WAL_004("Cost must be greater than zero");
  }
  const rate = parseDecimal(pricing.usdToEurRate);

  const numerator =
    cost.units *
    rate.units *
    BigInt(100 + pricing.marginPercent) *
    MICRO_PER_EUR;
  const denominator = 100n * 10n ** BigInt(cost.scale + rate.scale);
  const priced = (numerator + denominator - 1n) / denominator;
  return priced > 0n ? priced : 1n;
}

/**
 * Provider earnings exclude the platform margin and are rounded half up. The
 * result may be zero for a cost below half a micro-euro: only the payout leaves
 * a fixed euro behind, so no cent rounding is applied here.
 */
export function providerEarningsMicroEur(
  costUsd: string,
  usdToEurRate: string,
): bigint {
  const cost = parseDecimal(costUsd);
  const rate = parseDecimal(usdToEurRate);
  const numerator = cost.units * rate.units * MICRO_PER_EUR;
  const denominator = 10n ** BigInt(cost.scale + rate.scale);
  return (numerator + denominator / 2n) / denominator;
}
