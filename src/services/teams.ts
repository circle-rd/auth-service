import { createHash, randomBytes } from "node:crypto";
import { generateId } from "better-auth";
import {
  and,
  asc,
  count,
  eq,
  gt,
  ilike,
  isNotNull,
  isNull,
  or,
} from "drizzle-orm";
import { config } from "../config.js";
import { db } from "../db/index.js";
import {
  member,
  organization,
  session as sessionTable,
  user as userTable,
} from "../db/auth-schema.js";
import { isUniqueViolation } from "../db/pg-errors.js";
import { teamInvitationTokens, teamMemberBans } from "../db/schema.js";
import { ERR } from "../errors.js";
import { ADMIN_ROOM, orgRoom, publishEvent, userRoom } from "./event-bus.js";
import { deleteGrantsNamingSubject } from "./resources/resource-deletion.js";
import { ADMIN_ROLES, hasAnyRole } from "./roles.js";

const INVITATION_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVITATION_TOKEN_BYTES = 32;
const SLUG_MAX_LENGTH = 50;
const SLUG_SUFFIX_BYTES = 3;
const SLUG_ATTEMPTS = 3;

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface TeamView {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
  role: "owner" | "member";
  team: true;
  public: boolean;
  createdAt: Date;
}

export interface CreateTeamInput {
  name: string;
  logo?: string;
  public?: boolean;
}

export interface DiscoverableTeamView {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
  public: boolean;
  member: boolean;
  role: "owner" | "admin" | "member" | null;
  createdAt: Date;
}

export interface DiscoverTeamsOptions {
  query?: string;
  member?: boolean;
  limit: number;
  offset: number;
}

export interface DiscoverTeamsResult {
  teams: DiscoverableTeamView[];
  total: number;
}

/**
 * The slug of a team: the normalised name followed by a random suffix, so two
 * teams with the same name never collide. Clients never choose it, which keeps
 * the slugs of companies out of reach of probing.
 */
export function deriveTeamSlug(name: string): string {
  const base = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, SLUG_MAX_LENGTH - SLUG_SUFFIX_BYTES * 2 - 2)
    .replace(/-+$/, "");
  if (base === "") {
    throw ERR.ORG_003("The team name must contain a letter or a digit");
  }
  return `${base}-${randomBytes(SLUG_SUFFIX_BYTES).toString("hex")}`;
}

function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

/**
 * Locks the team row, then checks that the caller owns it. Every operation that
 * changes who may act on a team goes through the lock, so two concurrent
 * requests cannot both pass the owner check.
 */
async function lockTeamForOwner(
  tx: DbTransaction,
  userId: string,
  organizationId: string,
): Promise<void> {
  const [team] = await tx
    .select({ team: organization.team })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .for("update");
  if (!team) throw ERR.ORG_001();
  if (!team.team) throw ERR.ORG_012();

  const [membership] = await tx
    .select({ role: member.role })
    .from(member)
    .where(
      and(eq(member.organizationId, organizationId), eq(member.userId, userId)),
    )
    .limit(1);
  if (membership?.role !== "owner") {
    throw ERR.AUTH_011("Only a team owner can manage its invitation token");
  }
}

async function insertTeam(values: {
  id: string;
  name: string;
  slug: string;
  logo: string | null;
  public: boolean;
  userId: string;
  now: Date;
}): Promise<void> {
  await db.transaction(async (tx) => {
    // The creator's row lock serialises concurrent creations, so the quota
    // cannot be overshot by parallel requests.
    const [creator] = await tx
      .select({ id: userTable.id })
      .from(userTable)
      .where(eq(userTable.id, values.userId))
      .for("update");
    if (!creator) throw ERR.USR_001();

    const [{ teams }] = await tx
      .select({ teams: count() })
      .from(organization)
      .where(
        and(
          eq(organization.createdBy, values.userId),
          eq(organization.team, true),
        ),
      );
    if (teams >= config.teams.maxPerUser) throw ERR.ORG_013();

    await tx.insert(organization).values({
      id: values.id,
      name: values.name,
      slug: values.slug,
      logo: values.logo,
      team: true,
      isPublic: values.public,
      createdBy: values.userId,
      createdAt: values.now,
    });
    await tx.insert(member).values({
      id: generateId(),
      organizationId: values.id,
      userId: values.userId,
      role: "owner",
      createdAt: values.now,
    });
  });
}

export async function createTeam(
  userId: string,
  input: CreateTeamInput,
): Promise<TeamView> {
  const id = generateId();
  const now = new Date();
  const logo = input.logo ?? null;
  const isPublic = input.public ?? false;

  let slug = deriveTeamSlug(input.name);
  for (let attempt = 1; ; attempt += 1) {
    try {
      await insertTeam({
        id,
        name: input.name,
        slug,
        logo,
        public: isPublic,
        userId,
        now,
      });
      break;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      if (attempt === SLUG_ATTEMPTS) {
        throw ERR.ORG_002("Could not generate a free slug for this team name");
      }
      slug = deriveTeamSlug(input.name);
    }
  }

  publishEvent("organization.changed", [
    ADMIN_ROOM,
    orgRoom(id),
    userRoom(userId),
  ]);
  return {
    id,
    name: input.name,
    slug,
    logo,
    role: "owner",
    team: true,
    public: isPublic,
    createdAt: now,
  };
}

/**
 * Redeems an invitation token. An unknown, expired or revoked token, and a
 * token of a company, answer the same way so that a caller cannot tell them
 * apart.
 */
export async function joinTeam(
  userId: string,
  token: string,
): Promise<TeamView> {
  const now = new Date();
  const joined = await db.transaction(async (tx) => {
    const [target] = await tx
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        logo: organization.logo,
        public: organization.isPublic,
        createdAt: organization.createdAt,
      })
      .from(teamInvitationTokens)
      .innerJoin(
        organization,
        eq(organization.id, teamInvitationTokens.organizationId),
      )
      .where(
        and(
          eq(teamInvitationTokens.tokenHash, hashInvitationToken(token)),
          isNull(teamInvitationTokens.revokedAt),
          gt(teamInvitationTokens.expiresAt, now),
          eq(organization.team, true),
        ),
      )
      .limit(1)
      .for("update", { of: [organization] });
    if (!target) throw ERR.ORG_014();
    if (await isTeamBanned(tx, target.id, userId)) throw ERR.ORG_018();

    const inserted = await tx
      .insert(member)
      .values({
        id: generateId(),
        organizationId: target.id,
        userId,
        role: "member",
        createdAt: now,
      })
      .onConflictDoNothing({ target: [member.organizationId, member.userId] })
      .returning({ id: member.id });
    if (inserted.length === 0) throw ERR.ORG_005();
    return target;
  });

  publishEvent("organization.changed", [
    ADMIN_ROOM,
    orgRoom(joined.id),
    userRoom(userId),
  ]);
  return { ...joined, role: "member", team: true };
}

/**
 * Joins a public team directly. The row is locked so a concurrent visibility
 * change cannot admit a member after the team became private.
 */
export async function joinPublicTeam(
  userId: string,
  organizationId: string,
): Promise<TeamView> {
  const now = new Date();
  const joined = await db.transaction(async (tx) => {
    const [target] = await tx
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        logo: organization.logo,
        team: organization.team,
        public: organization.isPublic,
        createdAt: organization.createdAt,
      })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for("update");
    if (!target) throw ERR.ORG_001();
    if (!target.team) throw ERR.ORG_012();
    if (!target.public) throw ERR.ORG_015();
    if (await isTeamBanned(tx, target.id, userId)) throw ERR.ORG_018();

    const inserted = await tx
      .insert(member)
      .values({
        id: generateId(),
        organizationId: target.id,
        userId,
        role: "member",
        createdAt: now,
      })
      .onConflictDoNothing({ target: [member.organizationId, member.userId] })
      .returning({ id: member.id });
    if (inserted.length === 0) throw ERR.ORG_005();
    return target;
  });

  publishEvent("organization.changed", [
    ADMIN_ROOM,
    orgRoom(joined.id),
    userRoom(userId),
  ]);
  return {
    id: joined.id,
    name: joined.name,
    slug: joined.slug,
    logo: joined.logo,
    role: "member",
    team: true,
    public: true,
    createdAt: joined.createdAt,
  };
}

/**
 * Removes the caller from a team. The team is locked first, so two owners
 * leaving at the same time cannot both pass the last-owner check.
 */
export async function leaveTeam(
  userId: string,
  organizationId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [team] = await tx
      .select({ team: organization.team })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for("update");
    if (!team) throw ERR.ORG_001();
    if (!team.team) throw ERR.ORG_012();

    const [membership] = await tx
      .select({ role: member.role })
      .from(member)
      .where(
        and(
          eq(member.organizationId, organizationId),
          eq(member.userId, userId),
        ),
      )
      .limit(1);
    if (!membership) throw ERR.ORG_004();

    if (membership.role === "owner") {
      const [{ owners }] = await tx
        .select({ owners: count() })
        .from(member)
        .where(
          and(
            eq(member.organizationId, organizationId),
            eq(member.role, "owner"),
          ),
        );
      if (owners <= 1) throw ERR.ORG_011();
    }

    await tx
      .delete(member)
      .where(
        and(
          eq(member.organizationId, organizationId),
          eq(member.userId, userId),
        ),
      );
    await tx
      .update(sessionTable)
      .set({ activeOrganizationId: null })
      .where(
        and(
          eq(sessionTable.userId, userId),
          eq(sessionTable.activeOrganizationId, organizationId),
        ),
      );
  });

  publishEvent("organization.changed", [
    ADMIN_ROOM,
    orgRoom(organizationId),
    userRoom(userId),
  ]);
}

/**
 * Deletes a team, its memberships and every grant naming it as the subject.
 * Platform administrators and superadmins may delete any team; every other
 * caller must own it. Companies stay on the admin surface.
 */
export async function deleteTeam(
  userId: string,
  organizationId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    const [team] = await tx
      .select({ team: organization.team })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for("update");
    if (!team) throw ERR.ORG_001();
    if (!team.team) throw ERR.ORG_012();

    const [caller] = await tx
      .select({ role: userTable.role })
      .from(userTable)
      .where(eq(userTable.id, userId))
      .limit(1);
    // Platform roles only: an application-scoped admin is not enough here.
    if (!hasAnyRole(caller?.role, ADMIN_ROLES)) {
      const [membership] = await tx
        .select({ role: member.role })
        .from(member)
        .where(
          and(
            eq(member.organizationId, organizationId),
            eq(member.userId, userId),
          ),
        )
        .limit(1);
      if (membership?.role !== "owner") throw ERR.ORG_017();
    }

    await tx.delete(organization).where(eq(organization.id, organizationId));
    await deleteGrantsNamingSubject("organization", organizationId, tx);
    await tx
      .update(sessionTable)
      .set({ activeOrganizationId: null })
      .where(eq(sessionTable.activeOrganizationId, organizationId));
  });
  publishEvent("organization.changed", [ADMIN_ROOM, orgRoom(organizationId)]);
}

/**
 * Changes the visibility of a team. Only the owner may do it through the user
 * surface; administrators use the admin route instead.
 */
export async function setTeamVisibility(
  userId: string,
  organizationId: string,
  isPublic: boolean,
): Promise<TeamView> {
  const updated = await db.transaction(async (tx) => {
    const [team] = await tx
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        logo: organization.logo,
        team: organization.team,
        public: organization.isPublic,
        createdAt: organization.createdAt,
      })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for("update");
    if (!team) throw ERR.ORG_001();
    if (!team.team) throw ERR.ORG_012();

    const [membership] = await tx
      .select({ role: member.role })
      .from(member)
      .where(
        and(
          eq(member.organizationId, organizationId),
          eq(member.userId, userId),
        ),
      )
      .limit(1);
    if (membership?.role !== "owner") {
      throw ERR.ORG_016();
    }

    if (team.public !== isPublic) {
      await tx
        .update(organization)
        .set({ isPublic })
        .where(eq(organization.id, organizationId));
    }

    return { ...team, public: isPublic };
  });

  publishEvent("organization.changed", [
    ADMIN_ROOM,
    orgRoom(organizationId),
    userRoom(userId),
  ]);
  return {
    id: updated.id,
    name: updated.name,
    slug: updated.slug,
    logo: updated.logo,
    role: "owner",
    team: true,
    public: updated.public,
    createdAt: updated.createdAt,
  };
}

/**
 * Teams visible to the caller: every public team plus every private team the
 * caller belongs to. Never exposes the domain, metadata, owner or members.
 */
export async function listDiscoverableTeams(
  userId: string,
  options: DiscoverTeamsOptions,
): Promise<DiscoverTeamsResult> {
  const visible = and(
    eq(organization.team, true),
    or(eq(organization.isPublic, true), isNotNull(member.id)),
    options.member === undefined
      ? undefined
      : options.member
        ? isNotNull(member.id)
        : isNull(member.id),
  );
  const trimmed = options.query?.trim();
  const search =
    trimmed === undefined || trimmed === ""
      ? undefined
      : or(
          ilike(organization.name, `%${trimmed}%`),
          ilike(organization.slug, `%${trimmed}%`),
        );
  const where = and(visible, search);
  const join = and(
    eq(member.organizationId, organization.id),
    eq(member.userId, userId),
  );

  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: organization.id,
        name: organization.name,
        slug: organization.slug,
        logo: organization.logo,
        public: organization.isPublic,
        memberId: member.id,
        role: member.role,
        createdAt: organization.createdAt,
      })
      .from(organization)
      .leftJoin(member, join)
      .where(where)
      .orderBy(asc(organization.name), asc(organization.id))
      .limit(options.limit)
      .offset(options.offset),
    db
      .select({ total: count() })
      .from(organization)
      .leftJoin(member, join)
      .where(where),
  ]);

  return {
    teams: rows.map((row) => ({
      id: row.id,
      name: row.name,
      slug: row.slug,
      logo: row.logo,
      public: row.public,
      member: row.memberId !== null,
      role:
        row.role === "owner" || row.role === "admin" || row.role === "member"
          ? row.role
          : null,
      createdAt: row.createdAt,
    })),
    total,
  };
}

/**
 * Issues the team's invitation token, revoking the previous one. The plaintext
 * is returned once and never stored: only its hash is.
 */
export async function issueInvitationToken(
  userId: string,
  organizationId: string,
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(INVITATION_TOKEN_BYTES).toString("base64url");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + INVITATION_TOKEN_TTL_MS);

  await db.transaction(async (tx) => {
    await lockTeamForOwner(tx, userId, organizationId);
    await tx
      .update(teamInvitationTokens)
      .set({ revokedAt: now })
      .where(
        and(
          eq(teamInvitationTokens.organizationId, organizationId),
          isNull(teamInvitationTokens.revokedAt),
        ),
      );
    await tx.insert(teamInvitationTokens).values({
      organizationId,
      tokenHash: hashInvitationToken(token),
      createdBy: userId,
      expiresAt,
      createdAt: now,
    });
  });

  return { token, expiresAt };
}

export async function revokeInvitationToken(
  userId: string,
  organizationId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockTeamForOwner(tx, userId, organizationId);
    await tx
      .update(teamInvitationTokens)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(teamInvitationTokens.organizationId, organizationId),
          isNull(teamInvitationTokens.revokedAt),
        ),
      );
  });
}

async function isTeamBanned(
  executor: typeof db | DbTransaction,
  organizationId: string,
  userId: string,
): Promise<boolean> {
  const [ban] = await executor
    .select({ userId: teamMemberBans.userId })
    .from(teamMemberBans)
    .where(
      and(
        eq(teamMemberBans.organizationId, organizationId),
        eq(teamMemberBans.userId, userId),
      ),
    )
    .limit(1);
  return ban !== undefined;
}

export interface TeamMemberView {
  id: string;
  username: string | null;
  displayName: string;
  role: "owner" | "admin" | "member";
  joinedAt: Date;
}

export interface TeamMembersPage {
  members: TeamMemberView[];
  total: number;
}

export interface ListTeamMembersOptions {
  query?: string;
  limit: number;
  offset: number;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

async function requireTeamMembership(
  userId: string,
  organizationId: string,
): Promise<void> {
  const [team] = await db
    .select({ team: organization.team })
    .from(organization)
    .where(eq(organization.id, organizationId));
  if (!team) throw ERR.ORG_001();
  if (!team.team) throw ERR.ORG_012();

  const [membership] = await db
    .select({ id: member.id })
    .from(member)
    .where(
      and(eq(member.organizationId, organizationId), eq(member.userId, userId)),
    )
    .limit(1);
  if (!membership) throw ERR.ORG_004();
}

/** Members of a team, visible to every member. Never returns an e-mail or an account id. */
export async function listTeamMembers(
  userId: string,
  organizationId: string,
  options: ListTeamMembersOptions,
): Promise<TeamMembersPage> {
  await requireTeamMembership(userId, organizationId);

  const query = options.query?.trim() ?? "";
  const filter =
    query === ""
      ? eq(member.organizationId, organizationId)
      : and(
          eq(member.organizationId, organizationId),
          or(
            ilike(userTable.name, `%${escapeLikePattern(query)}%`),
            ilike(userTable.username, `%${escapeLikePattern(query)}%`),
          ),
        );

  const [total] = await db
    .select({ total: count() })
    .from(member)
    .innerJoin(userTable, eq(userTable.id, member.userId))
    .where(filter);

  const rows = await db
    .select({
      id: member.id,
      username: userTable.username,
      displayName: userTable.name,
      role: member.role,
      joinedAt: member.createdAt,
    })
    .from(member)
    .innerJoin(userTable, eq(userTable.id, member.userId))
    .where(filter)
    .orderBy(asc(member.createdAt), asc(member.id))
    .limit(options.limit)
    .offset(options.offset);

  return {
    members: rows.map((row) => ({
      ...row,
      role:
        row.role === "owner" || row.role === "admin"
          ? row.role
          : ("member" as const),
    })),
    total: total?.total ?? 0,
  };
}

/**
 * Bans a member from a team: the membership is removed and the account may not
 * rejoin (invitation token or public join) until the ban row is removed. Only
 * owners and admins may ban; an owner cannot be banned, and an admin cannot
 * ban another admin.
 */
export async function banTeamMember(
  actorId: string,
  organizationId: string,
  memberId: string,
): Promise<void> {
  const bannedUserId = await db.transaction(async (tx) => {
    const [team] = await tx
      .select({ team: organization.team })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for("update");
    if (!team) throw ERR.ORG_001();
    if (!team.team) throw ERR.ORG_012();

    const [actor] = await tx
      .select({ role: member.role })
      .from(member)
      .where(
        and(
          eq(member.organizationId, organizationId),
          eq(member.userId, actorId),
        ),
      )
      .limit(1);
    if (
      actor === undefined ||
      (actor.role !== "owner" && actor.role !== "admin")
    ) {
      throw ERR.ORG_017("Only a team owner or admin can ban a member");
    }

    const [target] = await tx
      .select({ id: member.id, userId: member.userId, role: member.role })
      .from(member)
      .where(
        and(eq(member.organizationId, organizationId), eq(member.id, memberId)),
      )
      .limit(1)
      .for("update");
    if (!target) throw ERR.ORG_004();
    if (target.role === "owner") {
      throw ERR.ORG_017("The owner of a team cannot be banned");
    }
    if (actor.role === "admin" && target.role === "admin") {
      throw ERR.ORG_017("An admin cannot ban another admin");
    }
    if (target.userId === actorId) {
      throw ERR.ORG_017("You cannot ban yourself");
    }

    await tx.delete(member).where(eq(member.id, target.id));
    await tx
      .insert(teamMemberBans)
      .values({
        organizationId,
        userId: target.userId,
        bannedBy: actorId,
        createdAt: new Date(),
      })
      .onConflictDoNothing({
        target: [teamMemberBans.organizationId, teamMemberBans.userId],
      });

    return target.userId;
  });
  publishEvent("organization.changed", [
    ADMIN_ROOM,
    orgRoom(organizationId),
    userRoom(bannedUserId),
    userRoom(actorId),
  ]);
}
