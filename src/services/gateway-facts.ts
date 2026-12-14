import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.js";
import { gatewayObjects, resourceGatewayLinks } from "../db/gateway-schema.js";
import { logger } from "../logger.js";
import { storedPricingOf } from "./routing-plans/pricing.js";

const MAX_RESOURCES = 500;

const supportsSchema = z
  .object({
    functionCalling: z.boolean().default(false),
    vision: z.boolean().default(false),
    videoInput: z.boolean().default(false),
    audioInput: z.boolean().default(false),
    audioOutput: z.boolean().default(false),
  })
  .loose();

const factsSchema = z
  .object({
    supports: supportsSchema.optional(),
    mode: z.string().max(64).nullish(),
    tags: z.array(z.string().max(64)).max(64).optional(),
    contextLength: z.number().int().positive().nullish(),
  })
  .loose();

/** What a resource's linked gateway object exposes to consumers. */
export interface ResourceGatewayFacts {
  pricing: {
    free: boolean;
    /** USD per token, as mirrored from LiteLLM. */
    inputPerToken: number;
    outputPerToken: number;
  } | null;
  supports: {
    functionCalling: boolean;
    vision: boolean;
    videoInput: boolean;
    audioInput: boolean;
    audioOutput: boolean;
  } | null;
  mode: string | null;
  tags: string[];
  contextLength: number | null;
}

/**
 * Attach the mirrored gateway facts to each resource that has a linked active
 * model. Enrichment only: a failure is logged and the bare listing is returned,
 * because the catalogue stays usable without pricing or capability icons.
 */
export async function listingWithGatewayFacts<T extends { resourceId: string }>(
  resources: readonly T[],
): Promise<readonly (T & { gateway?: ResourceGatewayFacts })[]> {
  let facts: Map<string, ResourceGatewayFacts>;
  try {
    facts = await listGatewayFactsForResources(
      resources.map((resource) => resource.resourceId),
    );
  } catch (error) {
    logger.warn(
      { err: error instanceof Error ? error.message : String(error) },
      "[res] gateway facts unavailable; returning the listing without them",
    );
    return resources;
  }
  if (facts.size === 0) return resources;
  return resources.map((resource) => {
    const factsFor = facts.get(resource.resourceId);
    return factsFor === undefined
      ? resource
      : { ...resource, gateway: factsFor };
  });
}

/**
 * The mirrored gateway metadata for the given resources, for the accessible
 * resources listings. Missing links or malformed metadata are dropped, never
 * surfaced as errors: the listing must stay usable when the gateway mirror is
 * missing or mid-sync.
 */
export async function listGatewayFactsForResources(
  resourceIds: readonly string[],
): Promise<Map<string, ResourceGatewayFacts>> {
  const facts = new Map<string, ResourceGatewayFacts>();
  if (resourceIds.length === 0) return facts;
  const rows = await db
    .select({
      resourceId: resourceGatewayLinks.resourceId,
      metadata: gatewayObjects.metadata,
    })
    .from(resourceGatewayLinks)
    .innerJoin(
      gatewayObjects,
      eq(resourceGatewayLinks.gatewayObjectId, gatewayObjects.id),
    )
    .where(
      and(
        inArray(resourceGatewayLinks.resourceId, [
          ...resourceIds.slice(0, MAX_RESOURCES),
        ]),
        eq(gatewayObjects.kind, "model"),
        eq(gatewayObjects.isActive, true),
      ),
    );
  for (const row of rows) {
    const parsed = factsSchema.safeParse(row.metadata);
    if (!parsed.success) {
      logger.warn(
        { resourceId: row.resourceId, issues: parsed.error.issues.length },
        "[res] gateway metadata for a linked resource did not parse; omitted",
      );
      continue;
    }
    let pricing: ResourceGatewayFacts["pricing"] = null;
    try {
      const parsedPricing = storedPricingOf(row.metadata);
      if (parsedPricing !== null) {
        pricing = {
          free: parsedPricing.free,
          inputPerToken: parsedPricing.inputPerToken,
          outputPerToken: parsedPricing.outputPerToken,
        };
      }
    } catch (error) {
      logger.warn(
        { resourceId: row.resourceId, err: String(error) },
        "[res] gateway pricing for a linked resource did not parse; omitted",
      );
    }
    facts.set(row.resourceId, {
      pricing,
      supports: parsed.data.supports ?? null,
      mode: parsed.data.mode ?? null,
      tags: parsed.data.tags ?? [],
      contextLength: parsed.data.contextLength ?? null,
    });
  }
  return facts;
}
