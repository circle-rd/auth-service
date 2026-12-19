import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.js";
import { gatewayObjects, resourceGatewayLinks } from "../db/gateway-schema.js";
import { logger } from "../logger.js";
import { storedPricingOf } from "./model-pricing.js";

const FACTS_BATCH_SIZE = 500;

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
 * Derive the facts a consumer sees from one mirrored metadata row. Returns null
 * when the metadata itself does not parse; a malformed pricing block is dropped
 * but the rest of the facts stay usable.
 */
export function gatewayFactsFromMetadata(
  metadata: unknown,
  context: Record<string, unknown> = {},
): ResourceGatewayFacts | null {
  const parsed = factsSchema.safeParse(metadata);
  if (!parsed.success) {
    logger.warn(
      { ...context, issues: parsed.error.issues.length },
      "[res] gateway metadata for a linked model did not parse; omitted",
    );
    return null;
  }
  let pricing: ResourceGatewayFacts["pricing"] = null;
  try {
    const parsedPricing = storedPricingOf(parsed.data);
    if (parsedPricing !== null) {
      pricing = {
        free: parsedPricing.free,
        inputPerToken: parsedPricing.inputPerToken,
        outputPerToken: parsedPricing.outputPerToken,
      };
    }
  } catch (error) {
    logger.warn(
      { ...context, err: String(error) },
      "[res] gateway pricing for a linked model did not parse; omitted",
    );
  }
  return {
    pricing,
    supports: parsed.data.supports ?? null,
    mode: parsed.data.mode ?? null,
    tags: parsed.data.tags ?? [],
    contextLength: parsed.data.contextLength ?? null,
  };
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
  const uniqueIds = [...new Set(resourceIds)];
  for (let start = 0; start < uniqueIds.length; start += FACTS_BATCH_SIZE) {
    const batch = uniqueIds.slice(start, start + FACTS_BATCH_SIZE);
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
          inArray(resourceGatewayLinks.resourceId, batch),
          eq(gatewayObjects.kind, "model"),
          eq(gatewayObjects.isActive, true),
        ),
      );
    for (const row of rows) {
      const entry = gatewayFactsFromMetadata(row.metadata, {
        resourceId: row.resourceId,
      });
      if (entry === null) continue;
      facts.set(row.resourceId, entry);
    }
  }
  return facts;
}
