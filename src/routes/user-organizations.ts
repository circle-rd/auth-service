import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  ORGANIZATION_SELF_SCOPE,
  RESOURCE_SELF_SCOPE,
} from "../compat/scopes.js";
import { ERR } from "../errors.js";
import { requireUserOrBearer } from "../middleware.js";
import {
  organizationNameSchema,
  teamFilterSchema,
} from "../services/organization-fields.js";
import {
  banTeamMember,
  createTeam,
  deleteTeam,
  issueInvitationToken,
  joinPublicTeam,
  joinTeam,
  leaveTeam,
  listDiscoverableTeams,
  listTeamMembers,
  revokeInvitationToken,
  setTeamVisibility,
} from "../services/teams.js";
import { listUserOrganizations } from "../services/user-organizations.js";

const listQuerySchema = z.object({ team: teamFilterSchema.optional() });

const httpsLogoSchema = z
  .string()
  .url()
  .refine((value) => value.startsWith("https://"), {
    message: "The logo must be an https URL",
  });

const createTeamSchema = z
  .object({
    name: organizationNameSchema,
    logo: httpsLogoSchema.optional(),
    public: z.boolean().optional(),
  })
  .strict();

const joinTeamSchema = z.object({ token: z.string().min(1).max(256) }).strict();

const discoverQuerySchema = z.object({
  query: z.string().trim().max(100).optional(),
  member: z
    .enum(["true", "false"])
    .transform((value) => value === "true")
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

const updateTeamSchema = z.object({ public: z.boolean() }).strict();

const membersQuerySchema = z.object({
  query: z.string().trim().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  offset: z.coerce.number().int().min(0).default(0),
});

export async function userOrganizationRoutes(
  fastify: FastifyInstance,
): Promise<void> {
  // GET /api/user/organizations?team=true|false — organizations the caller belongs to
  fastify.get("/", async (req, reply) => {
    const userId = await requireUserOrBearer(req, reply, [
      ORGANIZATION_SELF_SCOPE,
      RESOURCE_SELF_SCOPE,
    ]);
    if (!userId) return;

    const query = listQuerySchema.safeParse(req.query);
    if (!query.success)
      throw ERR.ORG_003("Invalid organization filter", query.error.flatten());

    await reply.send({
      organizations: await listUserOrganizations(userId, query.data.team),
    });
  });

  // GET /api/user/organizations/discover — public teams plus the caller's private teams
  fastify.get("/discover", async (req, reply) => {
    const userId = await requireUserOrBearer(
      req,
      reply,
      ORGANIZATION_SELF_SCOPE,
    );
    if (!userId) return;

    const query = discoverQuerySchema.safeParse(req.query);
    if (!query.success)
      throw ERR.ORG_003("Invalid team query", query.error.flatten());

    const { query: search, member, limit, offset } = query.data;
    await reply.send(
      await listDiscoverableTeams(userId, {
        ...(search === undefined || search === "" ? {} : { query: search }),
        ...(member === undefined ? {} : { member }),
        limit,
        offset,
      }),
    );
  });

  // POST /api/user/organizations — create a team owned by the caller
  fastify.post("/", async (req, reply) => {
    const userId = await requireUserOrBearer(
      req,
      reply,
      ORGANIZATION_SELF_SCOPE,
    );
    if (!userId) return;

    const parsed = createTeamSchema.safeParse(req.body);
    if (!parsed.success)
      throw ERR.ORG_003("Invalid team data", parsed.error.flatten());

    await reply.status(201).send({
      organization: await createTeam(userId, parsed.data),
    });
  });

  // PATCH /api/user/organizations/:id — change a team's visibility (owner only)
  fastify.patch<{ Params: { id: string } }>("/:id", async (req, reply) => {
    const userId = await requireUserOrBearer(
      req,
      reply,
      ORGANIZATION_SELF_SCOPE,
    );
    if (!userId) return;

    const parsed = updateTeamSchema.safeParse(req.body);
    if (!parsed.success)
      throw ERR.ORG_003("Invalid team data", parsed.error.flatten());

    await reply.send({
      organization: await setTeamVisibility(
        userId,
        req.params.id,
        parsed.data.public,
      ),
    });
  });

  // POST /api/user/organizations/:id/join — join a public team directly
  fastify.post<{ Params: { id: string } }>("/:id/join", async (req, reply) => {
    const userId = await requireUserOrBearer(
      req,
      reply,
      ORGANIZATION_SELF_SCOPE,
    );
    if (!userId) return;

    await reply.status(201).send({
      organization: await joinPublicTeam(userId, req.params.id),
    });
  });

  // POST /api/user/organizations/join — join a team with its invitation token
  fastify.post("/join", async (req, reply) => {
    const userId = await requireUserOrBearer(
      req,
      reply,
      ORGANIZATION_SELF_SCOPE,
    );
    if (!userId) return;

    const parsed = joinTeamSchema.safeParse(req.body);
    if (!parsed.success)
      throw ERR.ORG_003("Invalid invitation data", parsed.error.flatten());

    await reply.status(201).send({
      organization: await joinTeam(userId, parsed.data.token),
    });
  });

  // GET /api/user/organizations/:id/members — members of a team, searchable and paged
  fastify.get<{ Params: { id: string } }>(
    "/:id/members",
    async (req, reply) => {
      const userId = await requireUserOrBearer(
        req,
        reply,
        ORGANIZATION_SELF_SCOPE,
      );
      if (!userId) return;

      const parsed = membersQuerySchema.safeParse(req.query);
      if (!parsed.success) throw ERR.ORG_003("Invalid members query");

      await reply.send(
        await listTeamMembers(userId, req.params.id, parsed.data),
      );
    },
  );

  // POST /api/user/organizations/:id/members/:memberId/ban — remove a member and forbid re-joining
  fastify.post<{ Params: { id: string; memberId: string } }>(
    "/:id/members/:memberId/ban",
    async (req, reply) => {
      const userId = await requireUserOrBearer(
        req,
        reply,
        ORGANIZATION_SELF_SCOPE,
      );
      if (!userId) return;

      await banTeamMember(userId, req.params.id, req.params.memberId);
      await reply.status(204).send();
    },
  );

  // DELETE /api/user/organizations/:id — delete a team (platform admin or owner)
  fastify.delete<{ Params: { id: string } }>("/:id", async (req, reply) => {
    const userId = await requireUserOrBearer(
      req,
      reply,
      ORGANIZATION_SELF_SCOPE,
    );
    if (!userId) return;

    await deleteTeam(userId, req.params.id);
    await reply.status(204).send();
  });

  // POST /api/user/organizations/:id/leave — leave a team
  fastify.post<{ Params: { id: string } }>("/:id/leave", async (req, reply) => {
    const userId = await requireUserOrBearer(
      req,
      reply,
      ORGANIZATION_SELF_SCOPE,
    );
    if (!userId) return;

    await leaveTeam(userId, req.params.id);
    await reply.status(204).send();
  });

  // POST /api/user/organizations/:id/invitation-token — issue the team's invitation token
  fastify.post<{ Params: { id: string } }>(
    "/:id/invitation-token",
    async (req, reply) => {
      const userId = await requireUserOrBearer(
        req,
        reply,
        ORGANIZATION_SELF_SCOPE,
      );
      if (!userId) return;

      const { token, expiresAt } = await issueInvitationToken(
        userId,
        req.params.id,
      );
      await reply.status(201).send({ token, expiresAt });
    },
  );

  // DELETE /api/user/organizations/:id/invitation-token — revoke the team's invitation token
  fastify.delete<{ Params: { id: string } }>(
    "/:id/invitation-token",
    async (req, reply) => {
      const userId = await requireUserOrBearer(
        req,
        reply,
        ORGANIZATION_SELF_SCOPE,
      );
      if (!userId) return;

      await revokeInvitationToken(userId, req.params.id);
      await reply.status(204).send();
    },
  );
}
