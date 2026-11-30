import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { gatewayObjects } from "../db/gateway-schema.js";
import {
  modelFactsBodySchema,
  modelFactsOf,
  type ModelFactsBody,
} from "./model-facts.js";

export interface ApplyFactsResult {
  readonly updated: number;
  readonly ignored: number;
}

/**
 * Merge curated routing facts into the mirrored model metadata. The facts live
 * under `metadata.modelFacts`, a namespace the inventory sync preserves, so no
 * schema migration is needed and the mirrored pricing, mode and capabilities
 * keep their own fields.
 */
export async function applyGatewayModelFacts(
  body: ModelFactsBody,
  now: Date,
): Promise<ApplyFactsResult> {
  const parsed = modelFactsBodySchema.parse(body);
  return db.transaction(async (tx) => {
    let updated = 0;
    let ignored = 0;
    for (const fact of parsed.facts) {
      const [row] = await tx
        .select({ id: gatewayObjects.id, metadata: gatewayObjects.metadata })
        .from(gatewayObjects)
        .where(
          and(
            eq(gatewayObjects.kind, "model"),
            eq(gatewayObjects.objectName, fact.model),
            eq(gatewayObjects.isActive, true),
          ),
        )
        .limit(1);
      if (!row) {
        ignored += 1;
        continue;
      }
      const previous = modelFactsOf(row.metadata);
      if (
        previous !== null &&
        Date.parse(previous.updatedAt) > Date.parse(fact.updatedAt)
      ) {
        ignored += 1;
        continue;
      }
      const value = {
        qualityTier: fact.qualityTier,
        speedTier: fact.speedTier,
        updatedAt: fact.updatedAt,
      };
      await tx
        .update(gatewayObjects)
        .set({
          metadata: sql`jsonb_set(${gatewayObjects.metadata}, '{modelFacts}', ${JSON.stringify(value)}::jsonb, true)`,
          updatedAt: now,
        })
        .where(eq(gatewayObjects.id, row.id));
      updated += 1;
    }
    return { updated, ignored };
  });
}
