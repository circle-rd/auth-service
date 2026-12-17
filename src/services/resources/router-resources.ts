import { and, eq, isNull } from "drizzle-orm";
import { db } from "../../db/index.js";
import { resourceGrants, resources } from "../../db/resource-schema.js";
import { logger } from "../../logger.js";
import { findActiveApplicationBySlug } from "./apps.js";
import { insertResourceGrant } from "./grants.js";
import { createResource, markResourceValidated } from "./registry.js";
import { isSchemeEnabledForApplication } from "./scheme-service.js";

export const ROUTER_APPLICATION_SLUG = "raiversed";
export const ROUTER_MODELS = [
  "raiversed/free",
  "raiversed/efficient",
  "raiversed/frontier",
] as const;

const ROUTER_ACTOR = "system:router-resources";

/**
 * The three CIRCLE router resources: `llm://raiversed/<router>` owned by the
 * raiversed application, validated, with an `everyone` read grant. They have
 * no gateway object (a router has no deployment): LiteLLM rewrites the name
 * before its allowlist check, so a router never needs a gateway link.
 * Idempotent and never deletes: a missing resource or grant is created, an
 * existing one is left alone, and a held grant (revoked or not) is not granted
 * again.
 */
export async function ensureRouterResources(): Promise<void> {
  const application = await findActiveApplicationBySlug(
    ROUTER_APPLICATION_SLUG,
  );
  if (!application) {
    logger.info(
      "[res] router application is not registered; router resources skipped",
    );
    return;
  }
  if (!(await isSchemeEnabledForApplication(application.id, "llm"))) {
    logger.warn(
      { application: application.slug },
      "[res] llm scheme is disabled for the router application; router resources skipped",
    );
    return;
  }
  for (const model of ROUTER_MODELS) {
    const uri = `llm://${model}`;
    let [row] = await db
      .select({ id: resources.id, status: resources.status })
      .from(resources)
      .where(eq(resources.uri, uri))
      .limit(1);
    if (!row) {
      const created = await createResource({
        applicationId: application.id,
        scheme: "llm",
        locator: model,
        displayName: model,
        ownerType: "application",
        ownerId: application.id,
      });
      row = { id: created.id, status: created.status };
      logger.info({ resource: uri }, "[res] router resource declared");
    }
    if (row.status !== "validated") {
      await markResourceValidated(row.id);
    }
    const [grant] = await db
      .select({ id: resourceGrants.id })
      .from(resourceGrants)
      .where(
        and(
          eq(resourceGrants.resourceId, row.id),
          eq(resourceGrants.subjectType, "everyone"),
          isNull(resourceGrants.subjectId),
        ),
      )
      .limit(1);
    if (!grant) {
      await insertResourceGrant({
        resourceId: row.id,
        subjectType: "everyone",
        subjectId: null,
        createdBy: ROUTER_ACTOR,
        permission: "read",
      });
    }
  }
}
