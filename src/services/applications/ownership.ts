import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db/index.js";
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
export async function ownedApplicationIds(userId: string): Promise<string[]> {
  const rows = await db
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
