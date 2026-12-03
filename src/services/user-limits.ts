import { and, eq } from "drizzle-orm";
import { config } from "../config.js";
import { user as userTable } from "../db/auth-schema.js";
import { userLimits } from "../db/schema.js";
import { ERR } from "../errors.js";
import {
  countOwnedDemoApplications,
  isPlatformAdminActor,
} from "./applications/ownership.js";
import type { DbExecutor } from "./credential-user.js";

export const MAX_DEMO_APPS_KEY = "max_demo_apps";

export interface DemoAppLimit {
  /** The limit set for this user, or null when the instance default applies. */
  override: number | null;
  /** What applies: the override, else the instance default; null is unlimited. */
  effective: number | null;
}

export async function getDemoAppLimit(
  exec: DbExecutor,
  userId: string,
): Promise<DemoAppLimit> {
  const [row] = await exec
    .select({ value: userLimits.value })
    .from(userLimits)
    .where(
      and(eq(userLimits.userId, userId), eq(userLimits.key, MAX_DEMO_APPS_KEY)),
    )
    .limit(1);
  const override = row ? row.value : null;
  return {
    override,
    effective: override !== null ? override : config.developer.maxDemoApps,
  };
}

/** Sets the user's limit, or removes it (null) so the instance default applies. */
export async function setDemoAppLimit(
  exec: DbExecutor,
  userId: string,
  value: number | null,
): Promise<void> {
  if (value === null) {
    await exec
      .delete(userLimits)
      .where(
        and(
          eq(userLimits.userId, userId),
          eq(userLimits.key, MAX_DEMO_APPS_KEY),
        ),
      );
    return;
  }
  await exec
    .insert(userLimits)
    .values({ userId, key: MAX_DEMO_APPS_KEY, value })
    .onConflictDoUpdate({
      target: [userLimits.userId, userLimits.key],
      set: { value, updatedAt: new Date() },
    });
}

/**
 * Refuses one more demo application for a user already at the limit. The user
 * row lock serialises concurrent creations and demotions, so parallel requests
 * cannot overshoot. Administrators are exempt.
 */
export async function assertDemoCapacity(
  tx: DbExecutor,
  userId: string,
): Promise<void> {
  const [row] = await tx
    .select({ role: userTable.role })
    .from(userTable)
    .where(eq(userTable.id, userId))
    .limit(1)
    .for("update");
  if (!row) throw ERR.USR_001();
  if (isPlatformAdminActor({ userId, role: row.role })) return;

  const { effective } = await getDemoAppLimit(tx, userId);
  if (effective === null) return;
  const current = await countOwnedDemoApplications(tx, userId);
  if (current + 1 > effective) {
    throw ERR.APP_008(undefined, { limit: effective, current });
  }
}
