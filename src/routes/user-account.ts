import type { FastifyInstance } from "fastify";
import { fromNodeHeaders } from "better-auth/node";
import { z } from "zod";
import { ERR } from "../errors.js";
import { getRequestSession } from "../middleware.js";
import { deleteUserAccount } from "../services/account-deletion/delete-account.js";
import { assertReauthenticated } from "../services/account-deletion/reauth.js";

const deleteAccountSchema = z.object({
  password: z.string().min(1).max(1024).optional(),
  totpCode: z
    .string()
    .regex(/^[0-9]{6}$/)
    .optional(),
});

/** The signed-in user's own account. */
export async function userAccountRoutes(
  fastify: FastifyInstance,
): Promise<void> {
  // POST /api/user/account/delete
  // Irreversible: re-authentication is checked by assertReauthenticated.
  fastify.post("/delete", async (req, reply) => {
    const session = await getRequestSession(req);
    if (!session) throw ERR.AUTH_001();
    const parsed = deleteAccountSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw ERR.USR_003(
        "Invalid account deletion request",
        parsed.error.flatten(),
      );
    }
    await assertReauthenticated({
      userId: session.user.id,
      sessionCreatedAt: session.session.createdAt,
      headers: fromNodeHeaders(req.headers),
      ...parsed.data,
    });
    await deleteUserAccount(session.user.id);
    await reply.status(204).send();
  });
}
