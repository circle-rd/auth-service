import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db/index.js";
import type { DbExecutor } from "../credential-user.js";
import {
  applications,
  appRoles,
  userApplications,
  userAppRoles,
} from "../../db/schema.js";
import { ERR } from "../../errors.js";
import { ADMIN_ROLES, hasAnyRole } from "../roles.js";
import { isApplicationAdmin } from "../resources/authority.js";

export interface ApplicationActor {
  userId: string;
  role: string | null;
}

export function isPlatformAdminActor(actor: ApplicationActor): boolean {
  return hasAnyRole(actor.role, ADMIN_ROLES);
}

/**
 * Applications a user owns: an active membership carrying the built-in
 * `admin` application role, the same ownership model as organizations.
 */
export async function ownedApplicationIds(
  userId: string,
  exec: DbExecutor = db,
): Promise<string[]> {
  const rows = await exec
    .select({ applicationId: userApplications.applicationId })
    .from(userApplications)
    .innerJoin(
      userAppRoles,
      and(
        eq(userAppRoles.applicationId, userApplications.applicationId),
        eq(userAppRoles.userId, userApplications.userId),
      ),
    )
    .innerJoin(
      appRoles,
      and(eq(appRoles.id, userAppRoles.roleId), eq(appRoles.name, "admin")),
    )
    .where(
      and(
        eq(userApplications.userId, userId),
        eq(userApplications.isActive, true),
      ),
    );
  return [...new Set(rows.map((row) => row.applicationId))];
}

export async function countOwnedDemoApplications(
  exec: DbExecutor,
  userId: string,
): Promise<number> {
  // A new application is attached to its creator by a later transaction, so
  // the creator column counts too: concurrent creations must see each other.
  const created = await exec
    .select({ id: applications.id })
    .from(applications)
    .where(eq(applications.createdBy, userId));
  const ids = [
    ...new Set([
      ...(await ownedApplicationIds(userId, exec)),
      ...created.map((row) => row.id),
    ]),
  ];
  if (ids.length === 0) return 0;
  const rows = await exec
    .select({ id: applications.id })
    .from(applications)
    .where(and(inArray(applications.id, ids), eq(applications.demoMode, true)));
  return rows.length;
}

export interface OwnedApplicationSummary {
  id: string;
  slug: string;
  name: string;
  demoMode: boolean;
  isActive: boolean;
  suspended: boolean;
}

export async function listOwnedApplicationSummaries(
  userId: string,
): Promise<OwnedApplicationSummary[]> {
  const ids = await ownedApplicationIds(userId);
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      id: applications.id,
      slug: applications.slug,
      name: applications.name,
      demoMode: applications.demoMode,
      isActive: applications.isActive,
      suspendedAt: applications.suspendedAt,
    })
    .from(applications)
    .where(inArray(applications.id, ids))
    .orderBy(applications.createdAt);
  return rows.map(({ suspendedAt, ...row }) => ({
    ...row,
    suspended: suspendedAt !== null,
  }));
}

export async function listAccessibleApplications(
  actor: ApplicationActor,
): Promise<Array<typeof applications.$inferSelect>> {
  if (isPlatformAdminActor(actor)) {
    return db.select().from(applications).orderBy(applications.createdAt);
  }
  const ids = await ownedApplicationIds(actor.userId);
  if (ids.length === 0) return [];
  return db
    .select()
    .from(applications)
    .where(inArray(applications.id, ids))
    .orderBy(applications.createdAt);
}

export async function findApplicationByClientId(
  clientId: string,
): Promise<typeof applications.$inferSelect> {
  const [app] = await db
    .select()
    .from(applications)
    .where(eq(applications.slug, clientId))
    .limit(1);
  if (!app) throw ERR.APP_002();
  return app;
}

export async function assertCanManageApplication(
  actor: ApplicationActor,
  app: { id: string },
): Promise<void> {
  if (isPlatformAdminActor(actor)) return;
  if (!(await isApplicationAdmin(actor.userId, app.id))) {
    // Return the same not-found error as an unknown client id, so an owner
    // cannot probe another developer's application names.
    throw ERR.APP_002();
  }
}
