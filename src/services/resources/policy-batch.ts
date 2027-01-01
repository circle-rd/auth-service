import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  applicationSchemes,
  resourceGrants,
  resourceSchemes,
} from "../../db/resource-schema.js";
import {
  GLOBAL_SCOPE,
  applicationScopeLevel,
  type AccessScope,
} from "./application-scope.js";
import type { ResourceGrantRow } from "./grants.js";
import {
  isAccountActive,
  listActiveMemberships,
  listActivePlanIds,
  listOrganizationIds,
} from "./identity-facts.js";
import { decide, type AccessDecision } from "./policy.js";
import type { ResourceView } from "./registry.js";

interface BatchAccessContext {
  subjectId: string;
  scope: AccessScope;
  accountActive: boolean;
  memberships: Set<string>;
  enabledSchemes: Set<string>;
  organizationIds: Set<string>;
  planIds: Map<string, Set<string>>;
  grants: Map<string, ResourceGrantRow[]>;
  // Set when the view is narrowed: to one organization (only its grants apply, never
  // user, everyone or plan grants) or to USER_GRANTS_POOL (only grants made to the person).
  pool: string | null;
}

/** Pool value for "what was shared with me alone"; not a valid organization id. */
export const USER_GRANTS_POOL = "@user";

export const POOL_PATTERN = /^(@user|[A-Za-z0-9_-]{1,128})$/;

function schemeKey(applicationId: string, scheme: string): string {
  return `${applicationId}\u0000${scheme}`;
}

/** Person-level grants only: application grants decide the scope, not the person. */
function grantApplies(
  grant: ResourceGrantRow,
  resource: ResourceView,
  context: BatchAccessContext,
): boolean {
  if (context.pool === USER_GRANTS_POOL) {
    return (
      grant.subjectType === "user" && grant.subjectId === context.subjectId
    );
  }
  if (context.pool !== null) {
    return (
      grant.subjectType === "organization" &&
      grant.subjectId === context.pool &&
      context.organizationIds.has(context.pool)
    );
  }
  if (grant.subjectType === "everyone") return true;
  if (grant.subjectType === "user") {
    return grant.subjectId === context.subjectId;
  }
  if (grant.subjectType === "organization") {
    return (
      grant.subjectId !== null && context.organizationIds.has(grant.subjectId)
    );
  }
  if (grant.subjectType === "plan") {
    // Plans belong to the owner application.
    const viaOwnerApplication =
      context.scope.kind === "global" ||
      context.scope.caller.id === resource.applicationId;
    return (
      viaOwnerApplication &&
      grant.subjectId !== null &&
      (context.planIds.get(resource.applicationId)?.has(grant.subjectId) ??
        false)
    );
  }
  return false;
}

async function loadBatchAccessContext(
  subjectId: string,
  resources: readonly ResourceView[],
  scope: AccessScope,
  pool: string | null,
  now: Date,
): Promise<BatchAccessContext> {
  const applicationIds = [...new Set(resources.map((r) => r.applicationId))];
  const membershipApplicationIds =
    scope.kind === "application" ? [scope.caller.id] : applicationIds;
  const resourceIds = resources.map((r) => r.id);

  const [
    accountActive,
    memberships,
    schemeRows,
    organizationIds,
    planIds,
    grantRows,
  ] = await Promise.all([
    isAccountActive(subjectId, now),
    listActiveMemberships(subjectId, membershipApplicationIds),
    db
      .select({
        applicationId: applicationSchemes.applicationId,
        scheme: applicationSchemes.scheme,
      })
      .from(applicationSchemes)
      .innerJoin(
        resourceSchemes,
        eq(applicationSchemes.scheme, resourceSchemes.scheme),
      )
      .where(
        and(
          inArray(applicationSchemes.applicationId, applicationIds),
          eq(applicationSchemes.enabled, true),
          eq(resourceSchemes.status, "active"),
        ),
      ),
    listOrganizationIds(subjectId),
    listActivePlanIds(subjectId, applicationIds, now),
    db
      .select()
      .from(resourceGrants)
      .where(
        and(
          inArray(resourceGrants.resourceId, resourceIds),
          isNull(resourceGrants.revokedAt),
          or(
            isNull(resourceGrants.expiresAt),
            gt(resourceGrants.expiresAt, now),
          ),
        ),
      ),
  ]);

  const grants = new Map<string, ResourceGrantRow[]>();
  for (const grant of grantRows) {
    const rows = grants.get(grant.resourceId);
    if (rows) rows.push(grant);
    else grants.set(grant.resourceId, [grant]);
  }

  return {
    subjectId,
    scope,
    accountActive,
    memberships,
    enabledSchemes: new Set(
      schemeRows.map((row) => schemeKey(row.applicationId, row.scheme)),
    ),
    organizationIds: new Set(organizationIds),
    planIds,
    grants,
    pool,
  };
}

export interface BatchAccessOptions {
  scope?: AccessScope;
  pool?: string;
  now?: Date;
}

/**
 * Evaluate many resources with one set of membership, scheme, plan and grant
 * queries. Used by the catalogue and entitlement resolver, where per-resource
 * reads would grow with the total number of shared resources.
 */
export async function evaluateResourceAccessBatch(
  resources: readonly ResourceView[],
  subjectId: string,
  options: BatchAccessOptions = {},
): Promise<AccessDecision[]> {
  if (resources.length === 0) return [];
  const scope = options.scope ?? GLOBAL_SCOPE;
  const context = await loadBatchAccessContext(
    subjectId,
    resources,
    scope,
    options.pool ?? null,
    options.now ?? new Date(),
  );
  const caller = scope.kind === "application" ? scope.caller : null;
  return Promise.all(
    resources.map((resource) => {
      const resourceGrantRows = context.grants.get(resource.id) ?? [];
      return decide(
        resource,
        {
          schemeEnabled: async () =>
            context.enabledSchemes.has(
              schemeKey(resource.applicationId, resource.scheme),
            ),
          scopeLevel: async () =>
            caller
              ? applicationScopeLevel(
                  resource.applicationId,
                  caller,
                  resourceGrantRows,
                )
              : "write",
          accountActive: async () => context.accountActive,
          activeMember: async () =>
            context.memberships.has(caller?.id ?? resource.applicationId) ||
            (!caller &&
              !(
                resource.ownerType === "user" && resource.ownerId === subjectId
              ) &&
              resourceGrantRows.some(
                (grant) =>
                  grant.subjectType === "organization" &&
                  grant.subjectId !== null &&
                  context.organizationIds.has(grant.subjectId),
              )),
          isOwner: () =>
            resource.ownerType === "user" && resource.ownerId === subjectId,
          grants: async () =>
            resourceGrantRows.filter((grant) =>
              grantApplies(grant, resource, context),
            ),
        },
        "read",
      );
    }),
  );
}
