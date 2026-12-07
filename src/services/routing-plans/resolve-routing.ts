import { logger } from "../../logger.js";
import type { GatewayModel } from "../gateway-inventory-mirror.js";
import { routingInputsOf } from "./inputs.js";
import { routingPlanKey, type RoutingPlanIdentity } from "./key.js";
import {
  buildRoutingPlan,
  ROUTING_POLICIES,
  type RoutingPlan,
} from "./plan.js";
import { defaultRoutingPlanStore, type RoutingPlanStore } from "./store.js";

export type RoutingTargets = Record<string, string | null>;

export interface ResolveRoutingOptions {
  store?: RoutingPlanStore;
}

function targetsOf(plan: RoutingPlan): RoutingTargets {
  const targets: RoutingTargets = {};
  for (const policy of ROUTING_POLICIES) {
    targets[`raiversed/${policy}`] = plan.policies[policy].chat.target;
  }
  return targets;
}

export function emptyRoutingTargets(): RoutingTargets {
  const targets: RoutingTargets = {};
  for (const policy of ROUTING_POLICIES) {
    targets[`raiversed/${policy}`] = null;
  }
  return targets;
}

/**
 * Resolve the chat meta-models for one credential. Redis is a cache: a read or
 * write failure never changes the answer, the plan is recomputed from the
 * entitlement inputs.
 */
export async function resolveRoutingTargets(
  identity: RoutingPlanIdentity,
  models: readonly GatewayModel[],
  options: ResolveRoutingOptions = {},
): Promise<RoutingTargets> {
  const inputs = routingInputsOf(models);
  if (inputs.length === 0) return emptyRoutingTargets();

  const key = routingPlanKey(identity, inputs);
  const store = options.store ?? (await defaultRoutingPlanStore());

  try {
    const cached = await store.get(key);
    if (cached !== null) return targetsOf(cached);
  } catch (err) {
    logger.warn({ err: String(err) }, "[routing] plan cache read failed");
  }

  const plan = buildRoutingPlan(inputs);
  try {
    await store.set(key, plan);
  } catch (err) {
    logger.warn({ err: String(err) }, "[routing] plan cache write failed");
  }
  return targetsOf(plan);
}
