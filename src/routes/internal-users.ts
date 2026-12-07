import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { auth } from "../auth.js";
import { db } from "../db/index.js";
import { user as userTable } from "../db/auth-schema.js";
import { applications } from "../db/schema.js";
import { ERR } from "../errors.js";
import {
  findOwnedApplicationDetail,
  listOwnedApplicationSummaries,
} from "../services/applications/ownership.js";
import { countOwnedDemoApplications } from "../services/applications/ownership.js";
import { requireMachineApplication } from "../services/machine-auth.js";
import { recordMachineAction } from "../services/machine-actions.js";
import {
  GRANTABLE_ROLES,
  rolesOf,
  withRole,
  withoutRole,
} from "../services/roles.js";
import { mutateUserAndRefreshSnapshots } from "../services/session-snapshot.js";
import { ADMIN_ROOM, publishEvent, userRoom } from "../services/event-bus.js";
import { getDemoAppLimit, setDemoAppLimit } from "../services/user-limits.js";

const userParamsSchema = z.object({ userId: z.string().min(1).max(64) });
const ownedAppParamsSchema = userParamsSchema.extend({
  applicationId: z.string().uuid(),
});
const reasonSchema = z.string().trim().min(1).max(200);
const roleBodySchema = z.object({
  role: z.string().min(1).max(32),
  reason: reasonSchema,
});
const roleParamsSchema = userParamsSchema.extend({
  role: z.string().min(1).max(32),
});
const limitsBodySchema = z.object({
  maxDemoApps: z.number().int().min(0).max(1000).nullable(),
  reason: reasonSchema,
});

/** Roles this application's machine client may grant, capped by the ceiling. */
async function assertMayGrant(
  applicationId: string,
  role: string,
): Promise<void> {
  const [app] = await db
    .select({ grantableRoles: applications.grantableRoles })
    .from(applications)
    .where(eq(applications.id, applicationId))
    .limit(1);
  if (!app) throw ERR.APP_002();
  if (!GRANTABLE_ROLES.includes(role) || !app.grantableRoles.includes(role)) {
    throw ERR.PERM_007();
  }
}

async function limitsView(userId: string) {
  const [row] = await db
    .select({ id: userTable.id })
    .from(userTable)
    .where(eq(userTable.id, userId))
    .limit(1);
  if (!row) throw ERR.USR_001();
  const limit = await getDemoAppLimit(db, userId);
  return {
    maxDemoApps: {
      override: limit.override,
      effective: limit.effective,
      used: await countOwnedDemoApplications(db, userId),
    },
  };
}

/** Machine-to-machine routes that act on a user, for the calling application. */
export async function internalUserRoutes(
  fastify: FastifyInstance,
): Promise<void> {
  async function changeRole(
    userId: string,
    mutate: (current: string | null) => string,
    audit: (roles: string[]) => Parameters<typeof recordMachineAction>[1],
  ) {
    const adapter = (await auth.$context).internalAdapter;
    const outcome = await mutateUserAndRefreshSnapshots(
      adapter,
      userId,
      async (tx) => {
        const [current] = await tx
          .select({ role: userTable.role })
          .from(userTable)
          .where(eq(userTable.id, userId))
          .limit(1);
        if (!current) throw ERR.USR_001();
        const next = mutate(current.role);
        const changed =
          rolesOf(next).join(",") !== rolesOf(current.role).join(",");
        if (changed) {
          await tx
            .update(userTable)
            .set({ role: next, updatedAt: new Date() })
            .where(eq(userTable.id, userId));
          await recordMachineAction(tx, audit(rolesOf(next)));
        }
        return { roles: rolesOf(next), changed };
      },
    );
    if (outcome.changed) {
      publishEvent("user.changed", [ADMIN_ROOM, userRoom(userId)]);
    }
    return outcome;
  }

  // GET /api/internal/users/:userId/roles
  fastify.get("/:userId/roles", async (req, reply) => {
    await requireMachineApplication(
      req.headers.authorization,
      "users:roles:grant",
    );
    const { userId } = userParamsSchema.parse(req.params);
    const [row] = await db
      .select({ role: userTable.role })
      .from(userTable)
      .where(eq(userTable.id, userId))
      .limit(1);
    if (!row) throw ERR.USR_001();
    await reply.send({ userId, roles: rolesOf(row.role) });
  });

  // POST /api/internal/users/:userId/roles
  fastify.post("/:userId/roles", async (req, reply) => {
    const caller = await requireMachineApplication(
      req.headers.authorization,
      "users:roles:grant",
    );
    const { userId } = userParamsSchema.parse(req.params);
    const body = roleBodySchema.parse(req.body);
    await assertMayGrant(caller.applicationId, body.role);
    const outcome = await changeRole(
      userId,
      (current) => withRole(current, body.role),
      (roles) => ({
        ...caller,
        action: "role.grant",
        subjectType: "user",
        subjectId: userId,
        detail: { role: body.role, roles },
        reason: body.reason,
      }),
    );
    await reply.send({ userId, ...outcome });
  });

  // DELETE /api/internal/users/:userId/roles/:role?reason=
  fastify.delete("/:userId/roles/:role", async (req, reply) => {
    const caller = await requireMachineApplication(
      req.headers.authorization,
      "users:roles:grant",
    );
    const { userId, role } = roleParamsSchema.parse(req.params);
    const { reason } = z.object({ reason: reasonSchema }).parse(req.query);
    await assertMayGrant(caller.applicationId, role);
    const outcome = await changeRole(
      userId,
      (current) => withoutRole(current, role),
      (roles) => ({
        ...caller,
        action: "role.revoke",
        subjectType: "user",
        subjectId: userId,
        detail: { role, roles },
        reason,
      }),
    );
    await reply.send({ userId, ...outcome });
  });

  // GET /api/internal/users/:userId/limits
  fastify.get("/:userId/limits", async (req, reply) => {
    await requireMachineApplication(
      req.headers.authorization,
      "users:limits:manage",
    );
    const { userId } = userParamsSchema.parse(req.params);
    await reply.send(await limitsView(userId));
  });

  // PUT /api/internal/users/:userId/limits
  fastify.put("/:userId/limits", async (req, reply) => {
    const caller = await requireMachineApplication(
      req.headers.authorization,
      "users:limits:manage",
    );
    const { userId } = userParamsSchema.parse(req.params);
    const body = limitsBodySchema.parse(req.body);
    await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ id: userTable.id })
        .from(userTable)
        .where(eq(userTable.id, userId))
        .limit(1);
      if (!row) throw ERR.USR_001();
      await setDemoAppLimit(tx, userId, body.maxDemoApps);
      await recordMachineAction(tx, {
        ...caller,
        action: "limit.set",
        subjectType: "user",
        subjectId: userId,
        detail: { maxDemoApps: body.maxDemoApps },
        reason: body.reason,
      });
    });
    await reply.send(await limitsView(userId));
  });

  // GET /api/internal/users/:userId/applications
  fastify.get("/:userId/applications", async (req, reply) => {
    await requireMachineApplication(
      req.headers.authorization,
      "applications:owned:read",
    );
    const { userId } = userParamsSchema.parse(req.params);
    await reply.send({
      applications: await listOwnedApplicationSummaries(userId),
    });
  });

  // GET /api/internal/users/:userId/applications/:applicationId
  fastify.get("/:userId/applications/:applicationId", async (req, reply) => {
    await requireMachineApplication(
      req.headers.authorization,
      "applications:owned:read",
    );
    const { userId, applicationId } = ownedAppParamsSchema.parse(req.params);
    const application = await findOwnedApplicationDetail(userId, applicationId);
    if (application === null) throw ERR.APP_002();
    await reply.send({ application });
  });
}
