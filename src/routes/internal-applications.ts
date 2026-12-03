import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireMachineApplication } from "../services/machine-auth.js";
import { setApplicationState } from "../services/applications/state.js";

const paramsSchema = z.object({ applicationId: z.string().uuid() });
const bodySchema = z
  .object({
    ownerUserId: z.string().min(1).max(64),
    reason: z.string().trim().min(1).max(200),
    demoMode: z.boolean().optional(),
    suspended: z.boolean().optional(),
  })
  .refine((b) => b.demoMode !== undefined || b.suspended !== undefined, {
    message: "provide demoMode or suspended",
  });

/** Machine-to-machine routes that act on an application's state. */
export async function internalApplicationRoutes(
  fastify: FastifyInstance,
): Promise<void> {
  // PUT /api/internal/applications/:applicationId/mode
  fastify.put("/:applicationId/mode", async (req, reply) => {
    const caller = await requireMachineApplication(
      req.headers.authorization,
      "applications:mode:write",
    );
    const { applicationId } = paramsSchema.parse(req.params);
    const body = bodySchema.parse(req.body);
    await reply.send(
      await setApplicationState({
        applicationId,
        ownerUserId: body.ownerUserId,
        change: { demoMode: body.demoMode, suspended: body.suspended },
        caller,
        reason: body.reason,
      }),
    );
  });
}
