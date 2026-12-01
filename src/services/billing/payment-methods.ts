import { and, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { billingCustomers, billingPaymentMethods } from "../../db/schema.js";
import type Stripe from "stripe";
import { config } from "../../config.js";
import { ERR } from "../../errors.js";
import { stripe } from "../stripe.js";
import { stripeIdOf } from "../stripe-ids.js";
import type { OwnerType } from "../owners.js";
import { notifyWalletChanged } from "../wallet/events.js";
import { getOrCreateBillingCustomer } from "./customers.js";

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

// Setup mode saves and verifies the card without charging it.
export async function createCardValidationCheckout(
  userId: string,
): Promise<{ url: string }> {
  if (!stripe) throw ERR.BIL_001();
  const customer = await getOrCreateBillingCustomer("user", userId);
  const metadata = { purpose: CARD_VALIDATION_PURPOSE, userId };
  const returnUrl = `${config.betterAuth.url}/profile`;
  const session = await stripe.checkout.sessions.create({
    mode: "setup",
    customer: customer.stripeCustomerId,
    client_reference_id: userId,
    metadata,
    setup_intent_data: { metadata },
    success_url: `${returnUrl}?card=success`,
    cancel_url: `${returnUrl}?card=cancelled`,
  });
  if (!session.url) throw ERR.SRV_001("Stripe returned no checkout URL");
  return { url: session.url };
}

// Keeps the card saved by a completed validation Checkout.
export async function completeCardValidation(
  session: Stripe.Checkout.Session,
): Promise<void> {
  if (!stripe) return;
  const customerId = stripeIdOf(session.customer);
  const setupIntentId = stripeIdOf(session.setup_intent);
  if (!customerId || !setupIntentId) {
    throw ERR.SRV_001(
      "Card validation session has no customer or setup intent",
    );
  }
  const setupIntent = await stripe.setupIntents.retrieve(setupIntentId);
  const paymentMethodId = stripeIdOf(setupIntent.payment_method);
  if (setupIntent.status !== "succeeded" || !paymentMethodId) return;
  await saveCustomerCard(customerId, paymentMethodId);
}

// One card per owner: the others are detached at Stripe, the cache row is replaced.
export async function saveCustomerCard(
  stripeCustomerId: string,
  paymentMethodId: string,
): Promise<void> {
  if (!stripe) throw ERR.BIL_001();
  const [owner] = await db
    .select({
      ownerType: billingCustomers.ownerType,
      ownerId: billingCustomers.ownerId,
    })
    .from(billingCustomers)
    .where(eq(billingCustomers.stripeCustomerId, stripeCustomerId))
    .limit(1);
  if (!owner) throw ERR.SRV_001("Unknown Stripe customer");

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
