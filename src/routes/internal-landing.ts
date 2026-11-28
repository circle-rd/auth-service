import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { config } from "../config.js";
import { user as userTable } from "../db/auth-schema.js";
import { ERR } from "../errors.js";
import { auth } from "../auth.js";
import { rolesOf } from "../services/roles.js";
import { verifyLandingSignature } from "../services/landing-signature.js";
import { mutateUserAndRefreshSnapshots } from "../services/session-snapshot.js";
import { ADMIN_ROOM, userRoom, publishEvent } from "../services/event-bus.js";
import { provisionSaasRequest } from "../services/saas/provisioning.js";

const MAX_PROMOTED_ROLES = new Set(["developer", "admin", "superadmin"]);

/**
 * Add `developer` while preserving every existing role. Admin and superadmin
 * already imply developer access, so a promotion never rewrites them.
 */
export function promoteToDeveloper(role: string | null | undefined): string {
  const roles = rolesOf(role);
  if (roles.some((entry) => MAX_PROMOTED_ROLES.has(entry))) {
    return roles.join(",");
  }
  const rest = roles.filter((entry) => entry !== "user");
  return [...rest, "developer"].join(",");
}

const verificationBodySchema = z.object({
  kind: z.literal("card"),
  verified: z.boolean(),
  method: z.string().min(1).max(64),
  // Present for traceability only; it is never persisted nor logged.
  evidence: z
    .object({ checkoutSessionId: z.string().max(255).optional() })
    .optional(),
});

function readSignedBody(req: FastifyRequest): unknown {
  const secret = config.landing.internalSecret;
  if (!secret) {
    throw ERR.SRV_002("Landing integration is not configured");
  }
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
  const signatureOk = verifyLandingSignature({
    secret,
    timestamp: req.headers["x-circle-timestamp"] as string | undefined,
    signature: req.headers["x-circle-signature"] as string | undefined,
    rawBody: rawBody.toString("utf8"),
    maxSkewSeconds: config.landing.maxSkewSeconds,
  });
  if (!signatureOk) {
    throw ERR.AUTH_011("Invalid webhook signature");
  }
  try {
    return JSON.parse(rawBody.toString("utf8") || "{}");
  } catch {
    throw ERR.PROV_001("Invalid webhook payload");
  }
}

/**
 * Signed callbacks from the onboarding backend. Authentication is a shared
 * secret, not a user session: these routes are never reachable from the SPA.
 */
export async function landingInternalRoutes(
  fastify: FastifyInstance,
): Promise<void> {
  fastify.addContentTypeParser(
    "application/json",
    { parseAs: "buffer" },
    (_req, body, done) => done(null, body),
  );

  fastify.post<{ Params: { id: string } }>(
    "/users/:id/verifications",
    async (req, reply) => {
      const payload = readSignedBody(req);
      const parsed = verificationBodySchema.safeParse(payload);
      if (!parsed.success) {
        throw ERR.USR_003(
          "Invalid verification payload",
          parsed.error.flatten(),
        );
      }

      const now = new Date();
      const adapter = (await auth.$context).internalAdapter;
      const role = await mutateUserAndRefreshSnapshots(
        adapter,
        req.params.id,
        async (tx) => {
          const [current] = await tx
            .select({ role: userTable.role })
            .from(userTable)
            .where(eq(userTable.id, req.params.id))
            .limit(1);
          if (!current) throw ERR.USR_001();

          const nextRole = parsed.data.verified
            ? promoteToDeveloper(current.role)
            : (current.role ?? "user");

          await tx
            .update(userTable)
            .set({
              cardVerified: parsed.data.verified,
              cardVerifiedAt: parsed.data.verified ? now : null,
              cardVerificationMethod: parsed.data.verified
                ? parsed.data.method
                : null,
              role: nextRole,
              updatedAt: now,
            })
            .where(eq(userTable.id, req.params.id));
          return nextRole;
        },
      );

      publishEvent("user.changed", [ADMIN_ROOM, userRoom(req.params.id)]);
      req.log.info(
        { userId: req.params.id, kind: "card", verified: parsed.data.verified },
        "[landing] verification recorded",
      );
      await reply.send({
        userId: req.params.id,
        cardVerified: parsed.data.verified,
        role,
      });
    },
  );

  fastify.post("/saas", async (req, reply) => {
    const payload = readSignedBody(req);
    const result = await provisionSaasRequest(payload);
    await reply.status(result.statusCode).send(result.body);
  });
}
