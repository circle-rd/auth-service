import { ApiError, ERR } from "../../errors.js";
import { logger } from "../../logger.js";
import {
  findTeamBySlug,
  isOrganizationMember,
  type TeamFact,
} from "./authority.js";
import { listAutoShareApplicationSlugs } from "./auto-share.js";
import { CATALOGUE_SLUG, findCatalogueApplicationId } from "./catalogue-app.js";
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

export type GpuTeam = TeamFact;

export interface GpuPoolView {
  teamId: string;
  teamSlug: string;
  teamName: string;
  resourceId: string;
  uri: string;
}

/** A team is an organization with the `team` flag; other organizations have no pool. */
export function findGpuTeam(slug: string): Promise<GpuTeam | null> {
  return findTeamBySlug(slug);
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
  const id = await findCatalogueApplicationId();
  if (id === null) throw ERR.RES_004();
  return id;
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
    if (
      err instanceof ApiError &&
      (err.code === "RES_001" || err.code === "RES_008")
    ) {
      logger.warn(
        { err, resourceId, application: applicationSlug },
        "[res] GPU pool could not be shared with application",
      );
      return;
    }
    throw err;
  }
}

async function ensurePoolResource(
  catalogueId: string,
  team: GpuTeam,
): Promise<{ resource: ResourceView; created: boolean }> {
  const uri = buildResourceUri("gpu", team.slug);
  const existing = await findResourceByUri(uri);
  if (existing) {
    if (
      existing.ownerType !== "application" ||
      existing.ownerId !== catalogueId
    ) {
      throw ERR.RES_004("The GPU pool URI belongs to another owner");
    }
    return {
      resource:
        existing.status === "validated"
          ? existing
          : await markResourceValidated(existing.id),
      created: false,
    };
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
  return { resource: await markResourceValidated(created.id), created: true };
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
  const slugs = [...new Set(teamSlugs)];
  const teams = await Promise.all(
    slugs.map(async (slug) => {
      const team = await findGpuTeam(slug);
      if (!team) throw ERR.RES_021();
      return team;
    }),
  );
  const catalogueId = await loadCatalogue();
  const autoShare = await listAutoShareApplicationSlugs();
  const pools: GpuPoolView[] = [];
  for (const team of teams) {
    const { resource, created } = await ensurePoolResource(catalogueId, team);
    if (created) {
      await createGrant(resource.id, "organization", team.id);
      for (const applicationSlug of autoShare) {
        if (applicationSlug === CATALOGUE_SLUG) continue;
        await shareWithApplication(resource.id, applicationSlug);
      }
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
