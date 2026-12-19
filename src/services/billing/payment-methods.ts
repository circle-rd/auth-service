import { and, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { billingCustomers, billingPaymentMethods } from "../../db/schema.js";
import type Stripe from "stripe";
import { config } from "../../config.js";
import { ERR } from "../../errors.js";
import { logger } from "../../logger.js";
import { stripe } from "../stripe.js";
import { stripeIdOf } from "../stripe-ids.js";
import type { OwnerType } from "../owners.js";
import { disableAutoTopupForPaymentMethod } from "../wallet/auto-topup.js";
import { notifyWalletChanged } from "../wallet/events.js";
import { getOrCreateBillingCustomer } from "./customers.js";
import { withQueryParam } from "./return-to.js";

export const CARD_VALIDATION_PURPOSE = "card_validation";

/** The display-only description of the card an owner has saved. */
export interface SavedCard {
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}

/** The owner's saved card, or null when none is on file. */
export async function getSavedCard(
  ownerType: OwnerType,
  ownerId: string,
): Promise<SavedCard | null> {
  const [row] = await db
    .select({
      brand: billingPaymentMethods.brand,
      last4: billingPaymentMethods.last4,
      expMonth: billingPaymentMethods.expMonth,
      expYear: billingPaymentMethods.expYear,
    })
    .from(billingPaymentMethods)
    .where(
      and(
        eq(billingPaymentMethods.ownerType, ownerType),
        eq(billingPaymentMethods.ownerId, ownerId),
      ),
    )
    .limit(1);
  return row ?? null;
}

// Setup mode saves and verifies the card without charging it. Stripe refuses a
// setup Checkout that names neither `currency` nor `payment_method_types`; only
// cards are kept, so the type list is the right one.
export async function createCardValidationCheckout(
  userId: string,
  returnTo?: string,
): Promise<{ url: string }> {
  if (!stripe) throw ERR.BIL_001();
  const customer = await getOrCreateBillingCustomer("user", userId);
  const metadata = { purpose: CARD_VALIDATION_PURPOSE, userId };
  const returnUrl = returnTo ?? `${config.betterAuth.url}/profile`;
  const session = await stripe.checkout.sessions.create({
    mode: "setup",
    payment_method_types: ["card"],
    customer: customer.stripeCustomerId,
    client_reference_id: userId,
    metadata,
    setup_intent_data: { metadata },
    success_url: withQueryParam(returnUrl, "card", "success"),
    cancel_url: withQueryParam(returnUrl, "card", "cancelled"),
  });
  if (!session.url) throw ERR.SRV_001("Stripe returned no checkout URL");
  return { url: session.url };
}

async function findCustomerOwner(
  stripeCustomerId: string,
): Promise<
  Pick<typeof billingCustomers.$inferSelect, "ownerType" | "ownerId">
> {
  const [owner] = await db
    .select({
      ownerType: billingCustomers.ownerType,
      ownerId: billingCustomers.ownerId,
    })
    .from(billingCustomers)
    .where(eq(billingCustomers.stripeCustomerId, stripeCustomerId))
    .limit(1);
  if (!owner) throw ERR.SRV_001("Unknown Stripe customer");
  return owner;
}

/**
 * Keeps the card saved by a completed validation Checkout and returns the user
 * it verifies, or null when the setup did not succeed. The user comes from the
 * customer mapping, never from the session metadata.
 */
export async function completeCardValidation(
  session: Stripe.Checkout.Session,
): Promise<string | null> {
  if (!stripe) return null;
  const customerId = stripeIdOf(session.customer);
  const setupIntentId = stripeIdOf(session.setup_intent);
  if (!customerId || !setupIntentId) {
    throw ERR.SRV_001(
      "Card validation session has no customer or setup intent",
    );
  }
  const owner = await findCustomerOwner(customerId);
  if (owner.ownerType !== "user") {
    throw ERR.SRV_001("Card validation customer does not belong to a user");
  }
  const setupIntent = await stripe.setupIntents.retrieve(setupIntentId);
  const paymentMethodId = stripeIdOf(setupIntent.payment_method);
  if (setupIntent.status !== "succeeded" || !paymentMethodId) return null;
  await saveCustomerCard(customerId, paymentMethodId);
  return owner.ownerId;
}

// One card per owner: the others are detached at Stripe, the cache row is replaced.
export async function saveCustomerCard(
  stripeCustomerId: string,
  paymentMethodId: string,
): Promise<void> {
  if (!stripe) throw ERR.BIL_001();
  const owner = await findCustomerOwner(stripeCustomerId);

  const method = await stripe.paymentMethods.retrieve(paymentMethodId);
  if (method.type !== "card" || !method.card) {
    throw ERR.SRV_001("Saved payment method is not a card");
  }

  const cards = await stripe.paymentMethods.list({
    customer: stripeCustomerId,
    type: "card",
    limit: 100,
  });
  for (const other of cards.data) {
    if (other.id !== paymentMethodId) {
      await stripe.paymentMethods.detach(other.id);
    }
  }

  const card = {
    stripePaymentMethodId: paymentMethodId,
    brand: method.card.brand,
    last4: method.card.last4,
    expMonth: method.card.exp_month,
    expYear: method.card.exp_year,
  };
  await db
    .insert(billingPaymentMethods)
    .values({ ...owner, ...card, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [billingPaymentMethods.ownerType, billingPaymentMethods.ownerId],
      set: { ...card, updatedAt: new Date() },
    });

  await stripe.customers.update(stripeCustomerId, {
    invoice_settings: { default_payment_method: paymentMethodId },
  });
  notifyWalletChanged(owner);
}

/**
 * Deletes the card an owner saved: detaches it at Stripe, then forgets the
 * cached row. `none` means there was nothing to delete — callers may treat
 * the operation as idempotent. An already-detached payment method at Stripe
 * is forgotten without error.
 */
export async function deleteSavedCard(
  ownerType: OwnerType,
  ownerId: string,
): Promise<"deleted" | "none"> {
  const [row] = await db
    .select({
      stripePaymentMethodId: billingPaymentMethods.stripePaymentMethodId,
    })
    .from(billingPaymentMethods)
    .where(
      and(
        eq(billingPaymentMethods.ownerType, ownerType),
        eq(billingPaymentMethods.ownerId, ownerId),
      ),
    )
    .limit(1);
  if (!row) return "none";
  if (stripe) {
    try {
      await stripe.paymentMethods.detach(row.stripePaymentMethodId);
    } catch (err) {
      const code =
        typeof err === "object" && err !== null
          ? (err as { code?: unknown }).code
          : undefined;
      if (code !== "resource_missing") {
        logger.warn(
          { err: String(err), ownerType, ownerId },
          "[billing] saved card detach failed",
        );
        throw ERR.BIL_004();
      }
    }
  } else {
    throw ERR.BIL_001();
  }
  await forgetSavedCard(row.stripePaymentMethodId);
  await disableAutoTopupForPaymentMethod(row.stripePaymentMethodId);
  return "deleted";
}

// The cache follows Stripe: a detached card is forgotten.
export async function forgetSavedCard(paymentMethodId: string): Promise<void> {
  const removed = await db
    .delete(billingPaymentMethods)
    .where(eq(billingPaymentMethods.stripePaymentMethodId, paymentMethodId))
    .returning({
      ownerType: billingPaymentMethods.ownerType,
      ownerId: billingPaymentMethods.ownerId,
    });
  for (const owner of removed) notifyWalletChanged(owner);
}
