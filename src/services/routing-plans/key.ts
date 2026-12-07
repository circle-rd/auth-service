import { createHash } from "node:crypto";
import type { RoutingCandidateInput } from "./plan.js";

export const ROUTING_PLAN_POLICY_VERSION = 1;

export interface RoutingPlanIdentity {
  subjectId: string;
  applicationId: string;
  pool: string | null;
}

/**
 * The cache key is a fingerprint of everything the plan depends on. A price,
 * quality, speed or entitlement change produces a new key; no separate
 * revision row has to be kept in sync.
 */
export function routingPlanKey(
  identity: RoutingPlanIdentity,
  inputs: readonly RoutingCandidateInput[],
): string {
  const canonical = [...inputs]
    .sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1 : 0))
    .map((input) => [
      input.model,
      input.mode,
      input.pricing.free,
      input.pricing.inputPerToken,
      input.pricing.outputPerToken,
      input.pricing.source,
      input.pricing.stale,
      input.qualityTier,
      input.speedTier,
    ]);
  const payload = JSON.stringify({
    policyVersion: ROUTING_PLAN_POLICY_VERSION,
    subjectId: identity.subjectId,
    applicationId: identity.applicationId,
    pool: identity.pool,
    inputs: canonical,
  });
  const digest = createHash("sha256").update(payload).digest("hex");
  return `raiversed:autorouter:plan:v1:${digest}`;
}
