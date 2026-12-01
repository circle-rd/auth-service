import type { FastifyInstance } from "fastify";
import { requireSession } from "../middleware.js";
import { isStripeConfigured } from "../services/stripe.js";
import {
  createCardValidationCheckout,
  getSavedCard,
} from "../services/billing/payment-methods.js";

/** The signed-in user's saved card, and the Checkout that validates one. */
export async function userPaymentMethodRoutes(
  fastify: FastifyInstance,
): Promise<void> {
  // GET /api/user/billing/payment-method
  fastify.get("/", async (req, reply) => {
    const userId = await requireSession(req, reply);
    if (!userId) return;
    await reply.send({
      available: isStripeConfigured(),
      card: await getSavedCard("user", userId),
    });
  });

  // POST /api/user/billing/payment-method/checkout
  fastify.post("/checkout", async (req, reply) => {
    const userId = await requireSession(req, reply);
    if (!userId) return;
    await reply.send(await createCardValidationCheckout(userId));
  });
}
