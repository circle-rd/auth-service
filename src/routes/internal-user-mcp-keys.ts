import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.js";
import { user as userTable } from "../db/auth-schema.js";
import { ERR } from "../errors.js";
import { recordMachineAction } from "../services/machine-actions.js";
import { requireMachineApplication } from "../services/machine-auth.js";
import {
  getMcpKey,
  issueMcpKey,
  MCP_KEY_LIFETIMES,
  revokeMcpKey,
} from "../services/mcp-keys.js";

const userParamsSchema = z.object({ userId: z.string().min(1).max(64) });
const reasonSchema = z.string().trim().min(1).max(200);
const issueBodySchema = z
  .object({ lifetime: z.enum(MCP_KEY_LIFETIMES), reason: reasonSchema })
  .strict();
const revokeQuerySchema = z.object({ reason: reasonSchema });

const MCP_KEY_SCOPE = "users:mcp-key:manage";

async function assertUserExists(userId: string): Promise<void> {
  const [row] = await db
    .select({ id: userTable.id })
    .from(userTable)
    .where(eq(userTable.id, userId))
    .limit(1);
  if (!row) throw ERR.USR_001();
}

/** Developer MCP access keys, managed for a user by the portal (client_credentials). */
export async function internalUserMcpKeyRoutes(
  fastify: FastifyInstance,
): Promise<void> {
  // GET /api/internal/users/:userId/mcp-key
  fastify.get("/:userId/mcp-key", async (req, reply) => {
    await requireMachineApplication(req.headers.authorization, MCP_KEY_SCOPE);
    const { userId } = userParamsSchema.parse(req.params);
    await assertUserExists(userId);
    await reply.header("Cache-Control", "no-store").send({
      userId,
      ...(await getMcpKey(userId)),
    });
  });

  // POST /api/internal/users/:userId/mcp-key — creates or replaces the key
  fastify.post("/:userId/mcp-key", async (req, reply) => {
    const caller = await requireMachineApplication(
      req.headers.authorization,
      MCP_KEY_SCOPE,
    );
    const { userId } = userParamsSchema.parse(req.params);
    const body = issueBodySchema.parse(req.body);
    await assertUserExists(userId);
    const issued = await db.transaction(async (tx) => {
      const result = await issueMcpKey(tx, {
        userId,
        lifetime: body.lifetime,
        now: new Date(),
      });
      await recordMachineAction(tx, {
        ...caller,
        action: "mcp-key.issue",
        subjectType: "user",
        subjectId: userId,
        detail: {
          lifetime: body.lifetime,
          replaced: result.replaced,
          expiresAt: result.summary.expiresAt,
        },
        reason: body.reason,
      });
      return result;
    });
    await reply
      .header("Cache-Control", "no-store")
      .status(201)
      .send({
        userId,
        key: issued.key,
        replaced: issued.replaced,
        state: "active",
        ...issued.summary,
      });
  });

  // DELETE /api/internal/users/:userId/mcp-key?reason=
  fastify.delete("/:userId/mcp-key", async (req, reply) => {
    const caller = await requireMachineApplication(
      req.headers.authorization,
      MCP_KEY_SCOPE,
    );
    const { userId } = userParamsSchema.parse(req.params);
    const { reason } = revokeQuerySchema.parse(req.query);
    await assertUserExists(userId);
    await db.transaction(async (tx) => {
      await revokeMcpKey(tx, userId);
      await recordMachineAction(tx, {
        ...caller,
        action: "mcp-key.revoke",
        subjectType: "user",
        subjectId: userId,
        detail: {},
        reason,
      });
    });
    await reply.status(204).send();
  });
}
