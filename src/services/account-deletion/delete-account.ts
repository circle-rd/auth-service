import { and, count, eq, ne, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  appDelegations,
  loginHistory,
  registrationInvitations,
  userAppRoles,
  userApplications,
  userSubscriptions,
  walletAccounts,
  walletAutoTopups,
  billingCustomers,
} from "../../db/schema.js";
import { resourceInvitations } from "../../db/resource-schema.js";
import {
  member,
  organization,
  session as sessionTable,
  user as userTable,
  verification as verificationTable,
} from "../../db/auth-schema.js";
import { ERR } from "../../errors.js";
import type { DbExecutor } from "../credential-user.js";
import { findBillingCustomer } from "../billing/customers.js";
import {
  ADMIN_ROOM,
  orgRoom,
  publishEvent,
  userRoom,
  type Room,
} from "../event-bus.js";
import {
  deleteGrantsNamingSubject,
  deleteResourcesOwnedByUser,
} from "../resources/resource-deletion.js";
import { revokeUserSessionsAndTokens } from "../session-revocation.js";
import { closeStripeCustomer } from "./stripe.js";
import {
  forgetOwnerCard,
  newTombstone,
  pseudonymizeUserReferences,
} from "./tombstone.js";

interface OrganizationExit {
  organizationId: string;
  // Remaining members, notified when the organization disappears.
  memberIds: string[];
}

const OWNER_ROLE = "owner";

function isOwner(role: string): boolean {
  return role
    .split(",")
    .map((part) => part.trim())
    .includes(OWNER_ROLE);
}

// An organization cannot outlive its only owner.
async function organizationsOwnedAlone(
  userId: string,
): Promise<OrganizationExit[]> {
  const memberships = await db
    .select({ organizationId: member.organizationId, role: member.role })
    .from(member)
    .where(eq(member.userId, userId));

  const exits: OrganizationExit[] = [];
  for (const membership of memberships) {
    if (!isOwner(membership.role)) continue;
    const others = await db
      .select({ userId: member.userId, role: member.role })
      .from(member)
      .where(
        and(
          eq(member.organizationId, membership.organizationId),
          ne(member.userId, userId),
        ),
      );
    if (others.some((other) => isOwner(other.role))) continue;
    exits.push({
      organizationId: membership.organizationId,
      memberIds: others.map((other) => other.userId),
    });
  }
  return exits;
}

async function removeOrganization(
  tx: DbExecutor,
  organizationId: string,
): Promise<void> {
  await tx
    .update(sessionTable)
    .set({ activeOrganizationId: null })
    .where(eq(sessionTable.activeOrganizationId, organizationId));
  await deleteGrantsNamingSubject("organization", organizationId, tx);
  await tx.delete(organization).where(eq(organization.id, organizationId));
  const tombstone = newTombstone();
  await tx
    .update(walletAccounts)
    .set({ ownerId: tombstone })
    .where(
      and(
        eq(walletAccounts.ownerType, "org"),
        eq(walletAccounts.ownerId, organizationId),
      ),
    );
  await tx
    .update(billingCustomers)
    .set({ ownerId: tombstone })
    .where(
      and(
        eq(billingCustomers.ownerType, "org"),
        eq(billingCustomers.ownerId, organizationId),
      ),
    );
}

async function removeUser(
  tx: DbExecutor,
  userId: string,
  email: string,
  tombstone: string,
): Promise<void> {
  await tx.delete(userApplications).where(eq(userApplications.userId, userId));
  await tx.delete(userAppRoles).where(eq(userAppRoles.userId, userId));
  await tx.delete(appDelegations).where(eq(appDelegations.userId, userId));
  await tx
    .delete(userSubscriptions)
    .where(eq(userSubscriptions.userId, userId));
  await tx.delete(loginHistory).where(eq(loginHistory.userId, userId));
  await tx.delete(verificationTable).where(eq(verificationTable.value, userId));
  await tx
    .delete(registrationInvitations)
    .where(sql`lower(${registrationInvitations.email}) = ${email}`);
  await tx
    .delete(resourceInvitations)
    .where(sql`lower(${resourceInvitations.email}) = ${email}`);

  const [wallet] = await tx
    .select({ id: walletAccounts.id })
    .from(walletAccounts)
    .where(
      and(
        eq(walletAccounts.ownerType, "user"),
        eq(walletAccounts.ownerId, userId),
      ),
    )
    .limit(1);
  if (wallet) {
    await tx
      .delete(walletAutoTopups)
      .where(eq(walletAutoTopups.accountId, wallet.id));
  }

  await forgetOwnerCard(tx, "user", userId);
  await deleteResourcesOwnedByUser(userId, tx);
  await deleteGrantsNamingSubject("user", userId, tx);
  await pseudonymizeUserReferences(tx, userId, tombstone);
  await tx.delete(userTable).where(eq(userTable.id, userId));
}

// Stripe first, so a failure leaves the account untouched; then sessions, one transaction, events.
export async function deleteUserAccount(userId: string): Promise<void> {
  const [target] = await db
    .select({ role: userTable.role, email: userTable.email })
    .from(userTable)
    .where(eq(userTable.id, userId))
    .limit(1);
  if (!target) throw ERR.USR_001();
  if (target.role === "superadmin") {
    const [{ total }] = await db
      .select({ total: count() })
      .from(userTable)
      .where(eq(userTable.role, "superadmin"));
    if (Number(total) <= 1) throw ERR.USR_002();
  }

  const organizations = await organizationsOwnedAlone(userId);
  const customers = [
    await findBillingCustomer("user", userId),
    ...(await Promise.all(
      organizations.map((exit) =>
        findBillingCustomer("org", exit.organizationId),
      ),
    )),
  ];
  for (const customer of customers) {
    if (customer) await closeStripeCustomer(customer.stripeCustomerId);
  }

  await revokeUserSessionsAndTokens(userId);
  const tombstone = newTombstone();
  await db.transaction(async (tx) => {
    for (const exit of organizations) {
      await removeOrganization(tx, exit.organizationId);
    }
    await removeUser(tx, userId, target.email.toLowerCase(), tombstone);
  });

  for (const exit of organizations) {
    const rooms: [Room, ...Room[]] = [
      ADMIN_ROOM,
      orgRoom(exit.organizationId),
      ...exit.memberIds.map((memberId) => userRoom(memberId)),
    ];
    publishEvent("organization.changed", rooms);
  }
  publishEvent("user.changed", [ADMIN_ROOM, userRoom(userId)]);
}
