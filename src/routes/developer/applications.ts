import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  applications,
  appRoles,
  userApplications,
  userAppRoles,
} from "../../db/schema.js";
import { ERR } from "../../errors.js";
import { getRequestSession, requireAnyRole } from "../../middleware.js";
import { isApplicationAdmin } from "../../services/resources/authority.js";
import { deleteApplication } from "../../services/applications/delete.js";
import {
  fetchOauthClientView,
  fetchOauthClientViews,
  mergeOauthView,
  toOauthClientView,
} from "../admin/application-oauth-client.js";
import { withoutResourceWebhookSecret } from "../admin/application-fields.js";
import { applicationCreateRoutes } from "../admin/application-create.js";
import { applicationUpdateRoutes } from "../admin/application-update.js";

const DEVELOPER_ROLES = ["developer", "admin", "superadmin"] as const;

async function requireAppOwner(
  req: FastifyRequest,
  applicationId: string,
): Promise<void> {
  const session = await getRequestSession(req);
  if (!session) throw ERR.AUTH_001();
  if (!(await isApplicationAdmin(session.user.id, applicationId))) {
    throw ERR.APP_002();
  }
}

/**
 * Applications a developer owns: an active membership carrying the built-in
 * `admin` application role, the same ownership model as organizations.
 */
async function ownedApplicationIds(userId: string): Promise<string[]> {
  const rows = await db
    .select({ applicationId: userApplications.applicationId })
    .from(userApplications)
    .innerJoin(
      userAppRoles,
      and(
        eq(userAppRoles.applicationId, userApplications.applicationId),
        eq(userAppRoles.userId, userApplications.userId),
      ),
    )
    .innerJoin(
      appRoles,
      and(eq(appRoles.id, userAppRoles.roleId), eq(appRoles.name, "admin")),
    )
    .where(
      and(
        eq(userApplications.userId, userId),
        eq(userApplications.isActive, true),
      ),
    );
  return [...new Set(rows.map((row) => row.applicationId))];
}

export async function developerApplicationRoutes(
  fastify: FastifyInstance,
): Promise<void> {
  fastify.addHook("preHandler", requireAnyRole(DEVELOPER_ROLES));

  // GET /api/developer/applications
  fastify.get("/", async (req, reply) => {
    const session = await getRequestSession(req);
    if (!session) throw ERR.AUTH_001();
    const ids = await ownedApplicationIds(session.user.id);
    if (ids.length === 0) {
      await reply.send({ applications: [] });
      return;
    }
    const rows = await db
      .select()
      .from(applications)
      .where(inArray(applications.id, ids))
      .orderBy(applications.createdAt);
    const views = await fetchOauthClientViews(rows.map((row) => row.slug));
    await reply.send({
      applications: rows.map((row) =>
        withoutResourceWebhookSecret(
          mergeOauthView(
            row,
            views.get(row.slug) ?? toOauthClientView(undefined),
          ),
        ),
      ),
    });
  });

  // GET /api/developer/applications/:id
  fastify.get<{ Params: { id: string } }>("/:id", async (req, reply) => {
    await requireAppOwner(req, req.params.id);
    const [app] = await db
      .select()
      .from(applications)
      .where(eq(applications.id, req.params.id))
      .limit(1);
    if (!app) throw ERR.APP_002();
    const view = await fetchOauthClientView(app.slug);
    await reply.send({
      application: withoutResourceWebhookSecret(mergeOauthView(app, view)),
    });
  });

  // DELETE /api/developer/applications/:id
  fastify.delete<{ Params: { id: string } }>("/:id", async (req, reply) => {
    await requireAppOwner(req, req.params.id);
    await deleteApplication(req.params.id);
    await reply.status(204).send();
  });

  await fastify.register(applicationCreateRoutes, { ownerScoped: true });
  await fastify.register(applicationUpdateRoutes, {
    ownerScoped: true,
    includeWebhookSecret: false,
    authorizeApp: requireAppOwner,
  });
}
