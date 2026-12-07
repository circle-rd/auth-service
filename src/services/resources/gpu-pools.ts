import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { organization } from "../../db/auth-schema.js";
import { applications } from "../../db/schema.js";
import { ApiError, ERR } from "../../errors.js";
import { logger } from "../../logger.js";
import { isOrganizationMember } from "./authority.js";
import { listAutoShareApplicationSlugs } from "./auto-share.js";
import { CATALOGUE_SLUG } from "./catalogue-app.js";
import { insertResourceGrant } from "./grants.js";
import {
  createResource,
  findResourceByUri,
  markResourceValidated,
  type ResourceView,
} from "./registry.js";
import { buildResourceUri } from "./uri.js";

/**
 * Audit actor for the grants the relay's pool sync creates. Grants are inserted
 * through the low-level path because no user owns an application-declared pool.
 */
export const GPU_POOL_SYSTEM_ACTOR = "system:gpu-pools";

export interface GpuTeam {
  id: string;
  slug: string;
  name: string;
}

export interface GpuPoolView {
  teamId: string;
  teamSlug: string;
  teamName: string;
  resourceId: string;
  uri: string;
}

/** A team is an organization with the `team` flag; other organizations have no pool. */
export async function findGpuTeam(slug: string): Promise<GpuTeam | null> {
  const [row] = await db
    .select({
      id: organization.id,
      slug: organization.slug,
      name: organization.name,
      team: organization.team,
    })
    .from(organization)
    .where(eq(organization.slug, slug))
    .limit(1);
  if (!row?.team) return null;
  return { id: row.id, slug: row.slug, name: row.name };
}

export async function isTeamMemberOfPool(
  userId: string,
  slug: string,
): Promise<boolean> {
  const team = await findGpuTeam(slug);
  if (!team) return false;
  return isOrganizationMember(userId, team.id);
}

async function loadCatalogue(): Promise<string> {
  const [row] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(eq(applications.slug, CATALOGUE_SLUG))
    .limit(1);
  if (!row) throw ERR.RES_004();
  return row.id;
}

async function createGrant(
  resourceId: string,
  subjectType: "organization" | "application",
  subjectId: string,
): Promise<void> {
  try {
    await insertResourceGrant({
      resourceId,
      subjectType,
      subjectId,
      createdBy: GPU_POOL_SYSTEM_ACTOR,
      permission: "read",
    });
  } catch (err) {
    if (err instanceof ApiError && err.code === "RES_008") return;
    throw err;
  }
}

/** An auto-share refusal (disabled application, missing scheme) is logged and skipped. */
async function shareWithApplication(
  resourceId: string,
  applicationSlug: string,
): Promise<void> {
  try {
    await createGrant(resourceId, "application", applicationSlug);
  } catch (err) {
    logger.warn(
      { err, resourceId, application: applicationSlug },
      "[res] GPU pool could not be shared with application",
    );
  }
}

async function ensurePoolResource(
  catalogueId: string,
  team: GpuTeam,
): Promise<ResourceView> {
  const uri = buildResourceUri("gpu", team.slug);
  const existing = await findResourceByUri(uri);
  if (existing) {
    return existing.status === "validated"
      ? existing
      : await markResourceValidated(existing.id);
  }
  const created = await createResource({
    applicationId: catalogueId,
    scheme: "gpu",
    locator: team.slug,
    displayName: team.name,
    ownerType: "application",
    ownerId: catalogueId,
    metadata: { teamId: team.id, teamSlug: team.slug },
  });
  return markResourceValidated(created.id);
}

/**
 * Declare a `gpu://<team-slug>` resource for every team the relay reports, then
 * share it with the team organization and the applications that opted into
 * relay-declared resources. Idempotent: an existing pool is left in place and
 * its active grants are not duplicated.
 */
export async function declareGpuPools(
  teamSlugs: readonly string[],
): Promise<GpuPoolView[]> {
  if (teamSlugs.length === 0) return [];
  const catalogueId = await loadCatalogue();
  const autoShare = await listAutoShareApplicationSlugs();
  const pools: GpuPoolView[] = [];
  for (const slug of [...new Set(teamSlugs)]) {
    const team = await findGpuTeam(slug);
    if (!team) throw ERR.RES_021();
    const resource = await ensurePoolResource(catalogueId, team);
    await createGrant(resource.id, "organization", team.id);
    for (const applicationSlug of autoShare) {
      if (applicationSlug === CATALOGUE_SLUG) continue;
      await shareWithApplication(resource.id, applicationSlug);
    }
    pools.push({
      teamId: team.id,
      teamSlug: team.slug,
      teamName: team.name,
      resourceId: resource.id,
      uri: resource.uri,
    });
  }
  return pools;
}
