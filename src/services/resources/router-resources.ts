import { and, eq, isNull } from "drizzle-orm";
import { config } from "../../config.js";
import { db } from "../../db/index.js";
import { resourceGrants, resources } from "../../db/resource-schema.js";
import { logger } from "../../logger.js";
import { insertResourceGrant } from "./grants.js";
import { findActiveApplicationBySlug } from "./apps.js";
import { createResource, markResourceValidated } from "./registry.js";
import { isSchemeEnabledForApplication } from "./scheme-service.js";

const ROUTER_ACTOR = "system:router-resources";

/**
 * The configured gateway router resources: `llm://<model>` owned by the
 * configured application, validated, with an `everyone` read grant. They have
 * no gateway object (a router has no deployment): the routing hook rewrites
 * the name before its allowlist check, so a router never needs a gateway link.
 * Idempotent and never deletes: a missing resource or grant is created, an
 * existing one is left alone, and a held grant (revoked or not) is not granted
 * again. Nothing happens when GATEWAY_ROUTER_MODELS is unset.
 */
export async function ensureRouterResources(): Promise<void> {
  const models = config.resources.routerModels;
  const slug = config.resources.routerApplicationSlug;
  if (models.length === 0) return;
  if (slug === null) {
    logger.warn(
      "[res] GATEWAY_ROUTER_APPLICATION_SLUG is unset; router resources skipped",
    );
    return;
  }
  const application = await findActiveApplicationBySlug(slug);
  if (!application) {
    logger.info(
      { application: slug },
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
  for (const model of models) {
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
    if (
      row.status === "pending_validation" ||
      row.status === "validation_failed"
    ) {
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
