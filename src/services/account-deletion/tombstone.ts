import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { DbExecutor } from "../credential-user.js";
import type { OwnerType } from "../owners.js";
import {
  billingCustomers,
  billingPaymentMethods,
  billingUsageEvents,
  billingUsagePeriods,
  consumptionAggregates,
  consumptionEntries,
  registrationInvitations,
  stripeInvoices,
  userSubscriptionEvents,
  walletAccountEvents,
  walletAccounts,
  walletPricingSettings,
} from "../../db/schema.js";
import {
  resourceAccessEvents,
  resourceUsageRecords,
} from "../../db/resource-schema.js";
import { sshSessions } from "../../db/ssh-schema.js";

export const TOMBSTONE_PREFIX = "deleted:";

// Random rather than derived from the id, so no stored value maps back to the person.
export function newTombstone(): string {
  return `${TOMBSTONE_PREFIX}${randomUUID()}`;
}

export function isTombstone(value: string): boolean {
  return value.startsWith(TOMBSTONE_PREFIX);
}

// Accounting and usage rows are kept: only the identifying owner reference changes.
export async function pseudonymizeUserReferences(
  tx: DbExecutor,
  userId: string,
  tombstone: string,
): Promise<void> {
  await tx
    .update(walletAccounts)
    .set({ ownerId: tombstone })
    .where(
      and(
        eq(walletAccounts.ownerType, "user"),
        eq(walletAccounts.ownerId, userId),
      ),
    );
  await tx
    .update(billingCustomers)
    .set({ ownerId: tombstone })
    .where(
      and(
        eq(billingCustomers.ownerType, "user"),
        eq(billingCustomers.ownerId, userId),
      ),
    );
  await tx
    .update(stripeInvoices)
    .set({ userId: tombstone })
    .where(eq(stripeInvoices.userId, userId));
  await tx
    .update(consumptionEntries)
    .set({ userId: tombstone })
    .where(eq(consumptionEntries.userId, userId));
  await tx
    .update(consumptionAggregates)
    .set({ userId: tombstone })
    .where(eq(consumptionAggregates.userId, userId));
  await tx
    .update(billingUsageEvents)
    .set({ userId: tombstone })
    .where(eq(billingUsageEvents.userId, userId));
  await tx
    .update(billingUsagePeriods)
    .set({ userId: tombstone })
    .where(eq(billingUsagePeriods.userId, userId));
  await tx
    .update(userSubscriptionEvents)
    .set({ userId: tombstone })
    .where(eq(userSubscriptionEvents.userId, userId));
  await tx
    .update(userSubscriptionEvents)
    .set({ actorUserId: tombstone })
    .where(eq(userSubscriptionEvents.actorUserId, userId));
  await tx
    .update(walletAccountEvents)
    .set({ actorUserId: tombstone })
    .where(eq(walletAccountEvents.actorUserId, userId));
  await tx
    .update(walletPricingSettings)
    .set({ actorUserId: tombstone })
    .where(eq(walletPricingSettings.actorUserId, userId));
  await tx
    .update(resourceAccessEvents)
    .set({ actorUserId: tombstone })
    .where(eq(resourceAccessEvents.actorUserId, userId));
  await tx
    .update(resourceAccessEvents)
    .set({ subjectId: tombstone })
    .where(
      and(
        eq(resourceAccessEvents.subjectType, "user"),
        eq(resourceAccessEvents.subjectId, userId),
      ),
    );
  await tx
    .update(resourceAccessEvents)
    .set({ ownerId: tombstone })
    .where(
      and(
        eq(resourceAccessEvents.ownerType, "user"),
        eq(resourceAccessEvents.ownerId, userId),
      ),
    );
  await tx
    .update(resourceUsageRecords)
    .set({ subjectId: tombstone })
    .where(
      and(
        eq(resourceUsageRecords.subjectType, "user"),
        eq(resourceUsageRecords.subjectId, userId),
      ),
    );
  await tx
    .update(resourceUsageRecords)
    .set({ ownerId: tombstone })
    .where(
      and(
        eq(resourceUsageRecords.ownerType, "user"),
        eq(resourceUsageRecords.ownerId, userId),
      ),
    );
  await tx
    .update(resourceUsageRecords)
    .set({ providerUserId: tombstone })
    .where(eq(resourceUsageRecords.providerUserId, userId));
  await tx
    .update(sshSessions)
    .set({ subjectId: tombstone })
    .where(eq(sshSessions.subjectId, userId));
  await tx
    .update(registrationInvitations)
    .set({ invitedByUserId: tombstone })
    .where(eq(registrationInvitations.invitedByUserId, userId));
}

// Card display rows are not accounting records: they are simply removed.
export async function forgetOwnerCard(
  tx: DbExecutor,
  ownerType: OwnerType,
  ownerId: string,
): Promise<void> {
  await tx
    .delete(billingPaymentMethods)
    .where(
      and(
        eq(billingPaymentMethods.ownerType, ownerType),
        eq(billingPaymentMethods.ownerId, ownerId),
      ),
    );
}
