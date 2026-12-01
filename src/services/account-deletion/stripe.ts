import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { billingCustomers } from "../../db/schema.js";
import { ERR } from "../../errors.js";
import { stripe } from "../stripe.js";
import { isTombstone } from "./tombstone.js";

const OPEN_SUBSCRIPTION_STATUSES: readonly string[] = [
  "active",
  "trialing",
  "past_due",
  "unpaid",
];

// The Customer is kept, not deleted: its invoices are accounting records.
export async function closeStripeCustomer(
  stripeCustomerId: string,
): Promise<void> {
  if (!stripe) throw ERR.BIL_001();

  const subscriptions = await stripe.subscriptions.list({
    customer: stripeCustomerId,
    status: "all",
    limit: 100,
  });
  for (const subscription of subscriptions.data) {
    if (
      OPEN_SUBSCRIPTION_STATUSES.includes(subscription.status) &&
      !subscription.cancel_at_period_end
    ) {
      await stripe.subscriptions.update(subscription.id, {
        cancel_at_period_end: true,
      });
    }
  }

  const cards = await stripe.paymentMethods.list({
    customer: stripeCustomerId,
    type: "card",
    limit: 100,
  });
  for (const card of cards.data) {
    await stripe.paymentMethods.detach(card.id);
  }

  await stripe.customers.update(stripeCustomerId, {
    name: "Deleted user",
    email: "",
    phone: "",
    description: "",
    address: "",
    metadata: {
      ownerType: "",
      ownerId: "",
      username: "",
      company: "",
      position: "",
      country: "",
    },
  });
}

// Late Stripe events for a deleted owner must not recreate local rows.
export async function isDeletedStripeCustomer(
  stripeCustomerId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ ownerId: billingCustomers.ownerId })
    .from(billingCustomers)
    .where(eq(billingCustomers.stripeCustomerId, stripeCustomerId))
    .limit(1);
  return row !== undefined && isTombstone(row.ownerId);
}
