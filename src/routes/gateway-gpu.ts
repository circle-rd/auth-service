import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { config } from "../config.js";
import { ERR } from "../errors.js";
import { requireMachineScope } from "../services/machine-auth.js";
import { verifyBearerAccessToken } from "../services/oauth-tokens.js";
import { loadSharingApplicationForClient } from "../services/resources/application-scope.js";
import { signDecision } from "../services/resources/decision-token.js";
import {
  declareGpuNode,
  GPU_RESOURCE_NAME_RE,
} from "../services/resources/gpu-nodes.js";
import { authorize } from "../services/resources/policy.js";
import { recordAccessEvent } from "../services/resources/usage.js";
import { parseResourceUri } from "../services/resources/uri.js";

const INTERNAL_RATE_LIMIT = {
  rateLimit: { max: 6000, timeWindow: "1 minute" },
};

const authorizeBodySchema = z
  .object({
    token: z.string().min(20).max(8192),
    resource: z
      .string()
      .min(1)
      .max(512)
      .refine((value) => {
        try {
          return parseResourceUri(value).scheme === "gpu";
        } catch {
          return false;
        }
      }, "A gpu:// resource URI is required"),
  })
  .strict();

const attachBodySchema = z
  .object({
    ownerSub: z.string().trim().min(1).max(256),
    resourceName: z.string().regex(GPU_RESOURCE_NAME_RE),
  })
  .strict();

/**
 * Machine API behind the relay's GPU gateway. The relay verifies the user token
 * offline first, then asks auth-service for the fail-closed decision. The user
 * identity always comes from the forwarded token.
 */
export async function gatewayGpuRoutes(
  fastify: FastifyInstance,
): Promise<void> {
  fastify.post(
    "/gpu/authorize",
    { config: INTERNAL_RATE_LIMIT },
    async (req, reply) => {
      const machine = await requireMachineScope(
        req.headers.authorization,
        "gateway:gpu:authorize",
      );
      const body = authorizeBodySchema.parse(req.body);
      const verified = await verifyBearerAccessToken(body.token);
      if (!verified || verified.userId === null) {
        throw ERR.AUTH_001("Invalid or expired access token");
      }
      if (!verified.scopes.includes("gpu:execute")) {
        throw ERR.AUTH_011("The access token cannot execute GPU jobs");
      }
      const application = await loadSharingApplicationForClient(
        verified.clientId,
      );
      if (!application) {
        throw ERR.AUTH_011(
          "The token was not issued to an application with resource sharing",
        );
      }
      const resourceUri = body.resource;
      const audience = config.gpu.relayUrl;
      if (!audience) throw ERR.SRV_001();
      const decision = await authorize({
        subjectId: verified.userId,
        caller: { id: application.id, slug: application.slug },
        resourceUri,
        audience,
        permission: "read",
      });
      try {
        await recordAccessEvent(
          decision.decision === "allow"
            ? {
                resourceId: decision.resourceId,
                uri: decision.resourceUri,
                scheme: decision.scheme,
                ownerType: decision.ownerType,
                ownerId: decision.ownerId,
                subjectType: "user",
                subjectId: verified.userId,
                clientId: verified.clientId,
                applicationId: decision.applicationId,
                decision: "allow",
                reasonClass: decision.accessKind,
                source: "gateway",
                metadata: {
                  actorClientId: machine.clientId,
                  applicationSlug: application.slug,
                },
              }
            : {
                uri: resourceUri,
                scheme: "gpu",
                subjectType: "user",
                subjectId: verified.userId,
                clientId: verified.clientId,
                decision: "deny",
                reasonClass: decision.reason,
                source: "gateway",
                applicationId: application.id,
                metadata: { actorClientId: machine.clientId },
              },
        );
      } catch (err) {
        req.log.warn({ err }, "[res] GPU access event could not be recorded");
      }
      if (decision.decision === "deny") {
        await reply.send({ decision: "deny" });
        return;
      }
      const signed = signDecision({
        sub: verified.userId,
        app: application.slug,
        by: machine.clientId,
        notAfter: verified.expiresAt,
      });
      await reply.send({
        decision: "allow",
        decisionId: signed.decisionId,
        expiresAt: signed.expiresAt.toISOString(),
        subjectId: verified.userId,
        applicationSlug: application.slug,
        resourceId: decision.resourceId,
        resourceUri: decision.resourceUri,
      });
    },
  );

  fastify.post(
    "/gpu/attach",
    { config: INTERNAL_RATE_LIMIT },
    async (req, reply) => {
      await requireMachineScope(
        req.headers.authorization,
        "gateway:gpu:attach",
      );
      const body = attachBodySchema.parse(req.body);
      const declared = await declareGpuNode({
        ownerSub: body.ownerSub,
        resourceName: body.resourceName,
      });
      await reply.send(declared);
    },
  );
}
