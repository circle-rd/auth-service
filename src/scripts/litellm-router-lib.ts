import { z } from "zod";

const ROUTER_MODEL = "auto_router/complexity_router";
const UNROUTED_SENTINEL_PREFIX = "__router_unrouted__";
const ROUTER_TIERS = ["SIMPLE", "MEDIUM", "COMPLEX", "REASONING"] as const;

/**
 * A reserved, router-specific model name that provisioning verifies is absent
 * from the gateway, so a call that bypasses the routing hook fails closed on a
 * missing model instead of reaching a real deployment.
 */
export function routerSentinelFor(model: string): string {
  return `${UNROUTED_SENTINEL_PREFIX}/${model}`;
}

export function routerDeploymentParams(model: string): Record<string, unknown> {
  const sentinel = routerSentinelFor(model);
  return {
    model: ROUTER_MODEL,
    complexity_router_config: {
      tiers: {
        SIMPLE: [sentinel],
        MEDIUM: [sentinel],
        COMPLEX: [sentinel],
        REASONING: [sentinel],
      },
    },
  };
}

const routerParamsSchema = z.object({
  model: z.literal(ROUTER_MODEL),
  complexity_router_config: z.object({
    tiers: z
      .object({
        SIMPLE: z.array(z.string()),
        MEDIUM: z.array(z.string()),
        COMPLEX: z.array(z.string()),
        REASONING: z.array(z.string()),
      })
      .strict(),
  }),
});

/** Why an existing deployment is not the expected fail-closed router, or null. */
export function routerParamsMismatch(
  model: string,
  params: Record<string, unknown> | undefined,
): string | null {
  if (params === undefined) return "missing litellm_params";
  const parsed = routerParamsSchema.safeParse(params);
  if (!parsed.success) return "unexpected litellm_params shape";
  const expected = routerSentinelFor(model);
  const tiers = parsed.data.complexity_router_config.tiers;
  for (const tier of ROUTER_TIERS) {
    const values = tiers[tier];
    if (values.length !== 1 || values[0] !== expected) {
      return `tier ${tier} does not point at the missing sentinel '${expected}'`;
    }
  }
  return null;
}
