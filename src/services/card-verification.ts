import { eq } from "drizzle-orm";
import { user as userTable } from "../db/auth-schema.js";
import { ERR } from "../errors.js";
import { ADMIN_ROOM, publishEvent, userRoom } from "./event-bus.js";
import { mutateUserAndRefreshSnapshots } from "./session-snapshot.js";

export const CARD_VERIFICATION_METHOD = "stripe_setup";

type SnapshotAdapter = Parameters<typeof mutateUserAndRefreshSnapshots>[0];

/**
 * Flags the user as card-verified after a successful setup-mode Checkout.
 * Only the flag changes: roles and access are for the applications to decide.
 * The first verification instant is kept when the flag is already set.
 */
export async function markCardVerified(
  adapter: SnapshotAdapter,
  userId: string,
): Promise<void> {
  const now = new Date();
  const changed = await mutateUserAndRefreshSnapshots(
    adapter,
    userId,
    async (tx) => {
      const [current] = await tx
        .select({ cardVerified: userTable.cardVerified })
        .from(userTable)
        .where(eq(userTable.id, userId))
        .limit(1);
      if (!current) throw ERR.USR_001();
      if (current.cardVerified) return false;
      await tx
        .update(userTable)
        .set({
          cardVerified: true,
          cardVerifiedAt: now,
          cardVerificationMethod: CARD_VERIFICATION_METHOD,
          updatedAt: now,
        })
        .where(eq(userTable.id, userId));
      return true;
    },
  );
  if (changed) publishEvent("user.changed", [ADMIN_ROOM, userRoom(userId)]);
}
