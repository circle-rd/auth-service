import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { oauthClient } from "../../db/auth-schema.js";
import { applications } from "../../db/schema.js";
import { ERR } from "../../errors.js";
import { ADMIN_ROOM, appRoom, publishEvent } from "../event-bus.js";
import { recordMachineAction } from "../machine-actions.js";
import { revokeClientTokens } from "../oauth-tokens.js";
import { isApplicationAdmin } from "../resources/authority.js";
import { assertDemoCapacity } from "../user-limits.js";

export interface ApplicationStateChange {
  demoMode?: boolean;
  suspended?: boolean;
}

export interface ApplicationStateView {
  id: string;
  slug: string;
  demoMode: boolean;
  isActive: boolean;
  suspended: boolean;
}

/**
 * Switches an application between demo and production, or suspends it, for a
 * trusted machine client. Putting an application back in demo is held to the
 * owner's demo limit; a suspension also disables the OAuth client, ends the
 * tokens already issued, and cannot be lifted by the owner.
 */
export async function setApplicationState(input: {
  applicationId: string;
  ownerUserId: string;
  change: ApplicationStateChange;
  caller: { clientId: string; applicationId: string };
  reason: string;
}): Promise<{ application: ApplicationStateView; changed: boolean }> {
  const { applicationId, ownerUserId, change, caller, reason } = input;

  const result = await db.transaction(async (tx) => {
    const [app] = await tx
      .select({
        id: applications.id,
        slug: applications.slug,
        isSystem: applications.isSystem,
        demoMode: applications.demoMode,
        isActive: applications.isActive,
        suspendedAt: applications.suspendedAt,
      })
      .from(applications)
      .where(eq(applications.id, applicationId))
      .limit(1)
      .for("update");
    if (!app) throw ERR.APP_002();
    if (app.isSystem) {
      throw ERR.AUTH_011("System applications are not managed this way");
    }
    if (!(await isApplicationAdmin(ownerUserId, app.id))) {
      throw ERR.APP_005("The user does not own this application");
    }

    const demoMode =
      change.demoMode !== undefined ? change.demoMode : app.demoMode;
    const suspended =
      change.suspended !== undefined
        ? change.suspended
        : app.suspendedAt !== null;
    const wasSuspended = app.suspendedAt !== null;
    if (demoMode === app.demoMode && suspended === wasSuspended) {
      return {
        changed: false,
        newlySuspended: false,
        view: {
          id: app.id,
          slug: app.slug,
          demoMode: app.demoMode,
          isActive: app.isActive,
          suspended: wasSuspended,
        },
      };
    }

    if (demoMode && !app.demoMode) await assertDemoCapacity(tx, ownerUserId);

    const isActive = suspended ? false : wasSuspended ? true : app.isActive;
    await tx
      .update(applications)
      .set({
        demoMode,
        isActive,
        suspendedAt: suspended ? (app.suspendedAt ?? new Date()) : null,
        updatedAt: new Date(),
      })
      .where(eq(applications.id, app.id));
    if (suspended !== wasSuspended) {
      await tx
        .update(oauthClient)
        .set({ disabled: !isActive })
        .where(eq(oauthClient.clientId, app.slug));
    }

    await recordMachineAction(tx, {
      clientId: caller.clientId,
      applicationId: caller.applicationId,
      action: "application.state",
      subjectType: "application",
      subjectId: app.id,
      detail: {
        ownerUserId,
        from: { demoMode: app.demoMode, suspended: wasSuspended },
        to: { demoMode, suspended },
      },
      reason,
    });
    return {
      changed: true,
      newlySuspended: suspended && !wasSuspended,
      view: { id: app.id, slug: app.slug, demoMode, isActive, suspended },
    };
  });

  if (result.newlySuspended) await revokeClientTokens(result.view.slug);
  if (result.changed) {
    publishEvent("application.changed", [ADMIN_ROOM, appRoom(result.view.id)]);
  }
  return { application: result.view, changed: result.changed };
}
