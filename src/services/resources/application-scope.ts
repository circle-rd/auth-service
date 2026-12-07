import { eq, type SQL } from "drizzle-orm";
import { db } from "../../db/index.js";
import { oauthClient } from "../../db/auth-schema.js";
import { applications } from "../../db/schema.js";
import type { ResourceGrantRow } from "./grants.js";
import { raisePermission, type ResourcePermission } from "./types.js";

export interface CallerApplication {
  id: string;
  slug: string;
}

/**
 * Where a decision is taken. `global` is the user's own catalogue in the
 * auth-service UI; `application` is the view of one calling application, which
 * only reaches what it owns or what was shared with it.
 */
export type AccessScope =
  { kind: "global" } | { kind: "application"; caller: CallerApplication };

export const GLOBAL_SCOPE: AccessScope = { kind: "global" };

export function applicationScope(caller: CallerApplication): AccessScope {
  return { kind: "application", caller };
}

/**
 * The level an application holds on a resource: `write` on its own, otherwise
 * the strongest application grant that names it, or null when none does.
 */
export function applicationScopeLevel(
  resourceApplicationId: string,
  caller: CallerApplication,
  applicationGrants: readonly ResourceGrantRow[],
): ResourcePermission | null {
  if (resourceApplicationId === caller.id) return "write";
  let level: ResourcePermission | null = null;
  for (const grant of applicationGrants) {
    if (grant.subjectType !== "application") continue;
    if (grant.subjectId !== caller.slug) continue;
    level = level ? raisePermission(level, grant.permission) : grant.permission;
  }
  return level;
}

export interface SharingApplication extends CallerApplication {
  allowedResources: string[];
}

async function loadSharingApplicationWhere(
  condition: SQL,
): Promise<SharingApplication | null> {
  const [row] = await db
    .select({
      id: applications.id,
      slug: applications.slug,
      isActive: applications.isActive,
      sharing: applications.resourceSharingEnabled,
      allowedResources: applications.allowedResources,
    })
    .from(applications)
    .where(condition)
    .limit(1);
  if (!row?.isActive || !row.sharing) return null;
  return {
    id: row.id,
    slug: row.slug,
    allowedResources: row.allowedResources,
  };
}

/** The application when it is active and has resource sharing enabled. */
export function loadSharingApplication(
  applicationId: string,
): Promise<SharingApplication | null> {
  return loadSharingApplicationWhere(eq(applications.id, applicationId));
}

/** The same, from the OAuth client id (an application's slug). */
export function loadSharingApplicationBySlug(
  slug: string,
): Promise<SharingApplication | null> {
  return loadSharingApplicationWhere(eq(applications.slug, slug));
}

function linkedApplicationId(metadata: unknown): string | null {
  if (typeof metadata !== "object" || metadata === null) return null;
  const value = (metadata as Record<string, unknown>).applicationId;
  return typeof value === "string" ? value : null;
}

/**
 * The application behind a verified token's client. A client may belong to an
 * application whose slug differs from the client id (the raiversed SDK client
 * acts for the raiversed application); the link is `oauthClient.metadata`
 * `applicationId`. Falls back to the slug for the one-client-per-application
 * clients that predate the link.
 */
export async function loadSharingApplicationForClient(
  clientId: string,
): Promise<SharingApplication | null> {
  const [client] = await db
    .select({ metadata: oauthClient.metadata })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId))
    .limit(1);
  const applicationId = linkedApplicationId(client?.metadata);
  if (applicationId) {
    // A broken link must not fall back to another application with the same slug.
    return loadSharingApplication(applicationId);
  }
  return loadSharingApplicationBySlug(clientId);
}
