import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ERR } from "../errors.js";
import { requireSession } from "../middleware.js";
import { isStripeConfigured } from "../services/stripe.js";
import {
  createCardValidationCheckout,
  deleteSavedCard,
  getSavedCard,
} from "../services/billing/payment-methods.js";
import { resolveReturnTo } from "../services/billing/return-to.js";

const checkoutBodySchema = z
  .object({
    clientId: z
      .string()
      .regex(/^[a-z0-9-]{1,64}$/)
      .optional(),
    returnTo: z.string().min(1).max(2048).optional(),
  })
  .refine(
    (body) => body.returnTo === undefined || body.clientId !== undefined,
    { message: "returnTo needs the clientId of the application it belongs to" },
  );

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
  // Optional body `{ clientId, returnTo }`: the payer comes back to a
  // `returnTo` registered by that application instead of the profile page.
  fastify.post("/checkout", async (req, reply) => {
    const userId = await requireSession(req, reply);
    if (!userId) return;
    const parsed = checkoutBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw ERR.APP_001("Invalid checkout request", parsed.error.flatten());
    }
    const { clientId, returnTo } = parsed.data;
    const target =
      clientId !== undefined && returnTo !== undefined
        ? await resolveReturnTo({ slug: clientId }, returnTo)
        : undefined;
    await reply.send(await createCardValidationCheckout(userId, target));
  });

  // DELETE /api/user/billing/payment-method
  // Detaches the saved card at Stripe and forgets the cached row. Idempotent:
  // no card on file is a 204 just the same.
  fastify.delete("/", async (req, reply) => {
    const userId = await requireSession(req, reply);
    if (!userId) return;
    await deleteSavedCard("user", userId);
    await reply.status(204).send();
  });
}
