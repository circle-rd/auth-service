import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ERR } from "../errors.js";
import { requireMachineScope } from "../services/machine-auth.js";
import { verifyBearerAccessToken } from "../services/oauth-tokens.js";
import { loadSharingApplicationForClient } from "../services/resources/application-scope.js";
import { listAccessibleResources } from "../services/resources/access.js";
import { listingWithGatewayFacts } from "../services/gateway-facts.js";
import { POOL_PATTERN } from "../services/resources/policy-batch.js";
import { RESOURCE_SCHEME_RE } from "../services/resources/uri.js";

const INTERNAL_RATE_LIMIT = {
  rateLimit: { max: 6000, timeWindow: "1 minute" },
};

const accessibleBodySchema = z
  .object({
    token: z.string().min(20).max(8192),
    scheme: z.string().regex(RESOURCE_SCHEME_RE).optional(),
    pool: z.string().regex(POOL_PATTERN).optional(),
  })
  .strict();

/**
 * Machine API listing the resources a user token may reach. The subject and
 * the application always come from the forwarded token, never from the body,
 * so a relay sees exactly what its caller was granted and nothing more.
 */
export async function gatewayAccessibleRoutes(
  fastify: FastifyInstance,
): Promise<void> {
  fastify.post(
    "/accessible-resources",
    { config: INTERNAL_RATE_LIMIT },
    async (req, reply) => {
      await requireMachineScope(req.headers.authorization, "resources:read");
      const body = accessibleBodySchema.parse(req.body);
      const verified = await verifyBearerAccessToken(body.token);
      if (!verified || verified.userId === null) {
        throw ERR.AUTH_001("Invalid or expired access token");
      }
      const application = await loadSharingApplicationForClient(
        verified.clientId,
      );
      if (!application) {
        throw ERR.AUTH_011(
          "The token was not issued to an application with resource sharing",
        );
      }
      const resources = await listAccessibleResources({
        subjectId: verified.userId,
        caller: { id: application.id, slug: application.slug },
        ...(body.scheme !== undefined ? { scheme: body.scheme } : {}),
        ...(body.pool !== undefined ? { pool: body.pool } : {}),
      });
      await reply.send({ resources: await listingWithGatewayFacts(resources) });
    },
  );
}
