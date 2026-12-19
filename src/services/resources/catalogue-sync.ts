import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db/index.js";
import { resourceGrants, resources } from "../../db/resource-schema.js";
import { logger } from "../../logger.js";
import { linkResourceToGatewayObject } from "../gateway-inventory.js";
import { CATALOGUE_SLUG, findCatalogueApplicationId } from "./catalogue-app.js";
import {
  planCatalogueSync,
  type CatalogueSyncAction,
} from "./catalogue-sync-plan.js";
import { loadSharingApplicationBySlug } from "./application-scope.js";
import { insertResourceGrant } from "./grants.js";
import { createResource, markResourceValidated } from "./registry.js";
import { isSchemeEnabledForApplication } from "./scheme-service.js";

export const CATALOGUE_SYNC_ACTOR = "system:llm-catalogue-sync";
const LLM_URI_PREFIX = "llm://";

export interface CatalogueSyncOptions {
  apply: boolean;
  listed: boolean;
  shares: readonly string[];
}

export interface CatalogueSyncReport {
  applied: boolean;
  shares: string[];
  declared: string[];
  present: string[];
  unlinked: string[];
  invalid: { model: string; reason: string }[];
  failed: { model: string; reason: string }[];
  grantsAdded: number;
}

/**
 * A subject that already has any grant row (active, expired or revoked) is not
 * granted again: a revocation is a decision, and a re-run must not undo it.
 */
async function hasApplicationGrant(
  resourceId: string,
  applicationSlug: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: resourceGrants.id })
    .from(resourceGrants)
    .where(
      and(
        eq(resourceGrants.resourceId, resourceId),
        eq(resourceGrants.subjectType, "application"),
        eq(resourceGrants.subjectId, applicationSlug),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Grant each share target application. No `everyone` grant is created: it only
 * covers active members of the hidden catalogue application, and no ordinary
 * account is enrolled there.
 */
async function ensureShares(
  resourceId: string,
  shares: readonly string[],
): Promise<number> {
  let added = 0;
  for (const slug of shares) {
    if (await hasApplicationGrant(resourceId, slug)) continue;
    await insertResourceGrant({
      resourceId,
      subjectType: "application",
      subjectId: slug,
      createdBy: CATALOGUE_SYNC_ACTOR,
      permission: "read",
    });
    added += 1;
  }
  return added;
}

async function markListed(resourceId: string): Promise<void> {
  await db
    .update(resources)
    .set({ listed: true, updatedAt: new Date() })
    .where(eq(resources.id, resourceId));
}

async function validateAndShare(
  resource: { id: string; scheme: string; locator: string },
  shares: readonly string[],
  listed: boolean,
): Promise<{ linked: boolean; added: number }> {
  const linked = await linkResourceToGatewayObject(resource);
  if (!linked) return { linked: false, added: 0 };
  await markResourceValidated(resource.id);
  if (listed) await markListed(resource.id);
  return { linked: true, added: await ensureShares(resource.id, shares) };
}

/**
 * Every requested slug must be another active application with resource sharing
 * and the `llm` scheme enabled.
 */
async function sharingApplicationSlugs(
  requested: readonly string[],
): Promise<string[]> {
  const unique = [...new Set(requested)];
  if (unique.includes(CATALOGUE_SLUG)) {
    throw new Error(
      `the catalogue application cannot be a share target: ${CATALOGUE_SLUG}`,
    );
  }
  const resolved = await Promise.all(
    unique.map((slug) => loadSharingApplicationBySlug(slug)),
  );
  const missing = unique.filter((_, index) => resolved[index] === null);
  if (missing.length > 0) {
    throw new Error(
      `share target(s) not active with resource sharing: ${missing.join(", ")}`,
    );
  }
  const llmEnabled = await Promise.all(
    resolved.map(
      async (app) =>
        app !== null && (await isSchemeEnabledForApplication(app.id, "llm")),
    ),
  );
  const missingScheme = unique.filter((_, index) => !llmEnabled[index]);
  if (missingScheme.length > 0) {
    throw new Error(
      `the llm scheme is not enabled for share target(s): ${missingScheme.join(", ")}`,
    );
  }
  return unique;
}

/**
 * Declare the gateway models as application-owned `llm` resources of the
 * catalogue application, validate them against the gateway inventory and share
 * them. Dry-run unless `apply` is set; idempotent: an existing resource is left
 * in place and only missing validation or grants are completed. Never deletes.
 */
export async function syncCatalogueResources(
  models: readonly string[],
  options: CatalogueSyncOptions,
): Promise<CatalogueSyncReport> {
  const catalogueId = await findCatalogueApplicationId();
  if (!catalogueId) {
    throw new Error(
      "catalogue application is missing; start auth-service to bootstrap it",
    );
  }
  if (!(await isSchemeEnabledForApplication(catalogueId, "llm"))) {
    throw new Error(
      "the llm scheme is not enabled for the catalogue application",
    );
  }

  const shares = await sharingApplicationSlugs(options.shares);
  const candidates = planCatalogueSync(CATALOGUE_SLUG, models, new Set());
  const candidateUris = candidates.flatMap((a) =>
    a.kind === "declare" ? [a.uri] : [],
  );
  const existing = candidateUris.length
    ? await db
        .select({
          id: resources.id,
          uri: resources.uri,
          status: resources.status,
        })
        .from(resources)
        .where(inArray(resources.uri, candidateUris))
    : [];
  const byUri = new Map(existing.map((row) => [row.uri, row]));
  const plan = planCatalogueSync(CATALOGUE_SLUG, models, new Set(byUri.keys()));

  const report: CatalogueSyncReport = {
    applied: options.apply,
    shares: [...shares],
    declared: [],
    present: [],
    unlinked: [],
    invalid: [],
    failed: [],
    grantsAdded: 0,
  };

  for (const action of plan) {
    try {
      await applyAction(action, catalogueId, byUri, shares, options, report);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      report.failed.push({ model: action.model, reason });
      logger.warn(
        { err, model: action.model },
        "[res] catalogue model could not be synced",
      );
    }
  }
  return report;
}

async function applyAction(
  action: CatalogueSyncAction,
  catalogueId: string,
  byUri: ReadonlyMap<string, { id: string; uri: string; status: string }>,
  shares: readonly string[],
  options: CatalogueSyncOptions,
  report: CatalogueSyncReport,
): Promise<void> {
  if (action.kind === "invalid") {
    report.invalid.push({ model: action.model, reason: action.reason });
    return;
  }
  if (action.kind === "declare") {
    if (!options.apply) {
      report.declared.push(action.model);
      return;
    }
    const resource = await createResource({
      applicationId: catalogueId,
      scheme: "llm",
      locator: action.locator,
      displayName: action.model,
      ownerType: "application",
      ownerId: catalogueId,
    });
    const outcome = await validateAndShare(resource, shares, options.listed);
    if (!outcome.linked) {
      report.unlinked.push(action.model);
      return;
    }
    report.declared.push(action.model);
    report.grantsAdded += outcome.added;
    return;
  }

  report.present.push(action.model);
  if (!options.apply) return;
  const row = byUri.get(action.uri);
  if (!row) return;
  if (row.status === "validated") {
    if (options.listed) await markListed(row.id);
    report.grantsAdded += await ensureShares(row.id, shares);
    return;
  }
  const locator = action.uri.slice(LLM_URI_PREFIX.length);
  const outcome = await validateAndShare(
    { id: row.id, scheme: "llm", locator },
    shares,
    options.listed,
  );
  if (!outcome.linked) report.unlinked.push(action.model);
  report.grantsAdded += outcome.added;
}
