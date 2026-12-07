import type { FastifyInstance } from "fastify";
import { fromNodeHeaders } from "better-auth/node";
import { z } from "zod";
import { db } from "../../db/index.js";
import {
  userApplications,
  applications,
  userAppRoles,
  appRoles,
  userSubscriptions,
  consumptionEntries,
  consumptionAggregates,
  loginHistory,
  subscriptionPlans,
} from "../../db/schema.js";
import {
  user as userTable,
  account as accountTable,
  passkey as passkeyTable,
  twoFactor as twoFactorTable,
  verification as verificationTable,
} from "../../db/auth-schema.js";
import { and, count, desc, eq, inArray, like, max, or, sql } from "drizzle-orm";
import { ERR } from "../../errors.js";
import { auth } from "../../auth.js";
import { isMailConfigured } from "../../services/mail/index.js";
import {
  mutateUserAndRefreshSnapshots,
  refreshUserSessionSnapshots,
} from "../../services/session-snapshot.js";
import { revokeUserSessionsAndTokens } from "../../services/session-revocation.js";
import {
  getActorUserId,
  getCallerRole,
  requireAdmin,
} from "../../middleware.js";
import { importUsers, importUsersSchema } from "../../services/user-import.js";
import { canAdminTargetUser, canManageRole } from "../../services/roles.js";
import {
  ADMIN_ROOM,
  publishEvent,
  userRoom,
} from "../../services/event-bus.js";
import { reconcileMfaFlag } from "../../services/mfa.js";
import { acquireUserLock } from "../../services/user-lock.js";
import { presentUserApplications } from "../../services/system-apps.js";
import { syncBillingCustomerBestEffort } from "../../services/billing/customers.js";
import {
  hasProfileChanges,
  profileFieldsSchema,
  profileUpdateSet,
} from "../profile-fields.js";
import {
  assertUsernameAvailable,
  assertUsernameChangeAllowed,
} from "../../services/usernames.js";
import {
  deleteGrantsNamingSubject,
  deleteResourcesOwnedByUser,
} from "../../services/resources/resource-deletion.js";
import { phoneVerificationResetSet } from "../../services/phone.js";

// superadmin cannot be assigned via API — it is provisioned only at bootstrap via env vars.
// `developer` is assigned here by admins, or granted automatically once a card is verified.
const updateUserSchema = profileFieldsSchema.extend({
  role: z.enum(["user", "developer", "admin"]).optional(),
  isMfaRequired: z.boolean().optional(),
  // Manual overrides until the SMS and age providers are wired.
  phoneVerified: z.boolean().optional(),
  ageVerified: z.boolean().optional(),
  // Also written by the onboarding backend; an admin may correct it here.
  cardVerified: z.boolean().optional(),
});

const createUserSchema = z.object({
  name: z.string().min(1).max(100),
  email: z.string().email(),
  password: z.string().min(8),
  // Only superadmin can create admin users. "superadmin" is never assignable
  // via API. `developer` is assignable by any admin; it is applied after the
  // native create so the admin role does not need `user:set-role`.
  role: z.enum(["user", "developer", "admin"]).default("user"),
});

const setPasswordSchema = z.object({
  newPassword: z.string().min(1),
});

export async function usersRoutes(fastify: FastifyInstance): Promise<void> {
  fastify.addHook("preHandler", requireAdmin);

  // ── Global User Management ─────────────────────────────────────────────────

  // GET /api/admin/users
  fastify.get("/", async (req, reply) => {
    const query = req.query as Record<string, string>;
    const page = Math.max(1, parseInt(query.page ?? "1", 10));
    const limit = Math.min(100, Math.max(1, parseInt(query.limit ?? "20", 10)));
    const search = query.search?.trim();
    const offset = (page - 1) * limit;

    const users = await auth.api.listUsers({
      headers: fromNodeHeaders(req.headers),
      query: {
        limit: String(limit),
        offset: String(offset),
        ...(search ? { searchValue: search, searchField: "email" } : {}),
      },
    });

    // Enrich each user with the list of applications they have access to and
    // a fallback lastLoginAt (the user.lastLoginAt column is denormalised in
    // recordLogin()). One grouped query per dimension keeps this O(1) round
    // trips regardless of the page size.
    const userIds = users.users.map((u) => u.id);
    const appsByUser = new Map<
      string,
      { id: string; name: string; slug: string; icon: string | null }[]
    >();
    const lastLoginByUser = new Map<string, Date>();
    if (userIds.length > 0) {
      const accessRows = await db
        .select({
          userId: userApplications.userId,
          id: applications.id,
          name: applications.name,
          slug: applications.slug,
          icon: applications.icon,
          isSystem: applications.isSystem,
        })
        .from(userApplications)
        .innerJoin(
          applications,
          eq(userApplications.applicationId, applications.id),
        )
        .where(
          and(
            inArray(userApplications.userId, userIds),
            eq(userApplications.isActive, true),
          ),
        );
      const rowsByUser = new Map<string, typeof accessRows>();
      for (const row of accessRows) {
        rowsByUser.set(row.userId, [
          ...(rowsByUser.get(row.userId) ?? []),
          row,
        ]);
      }
      for (const [uid, rows] of rowsByUser) {
        appsByUser.set(
          uid,
          presentUserApplications(rows).map(({ id, name, slug, icon }) => ({
            id,
            name,
            slug,
            icon,
          })),
        );
      }

      const lastLogins = await db
        .select({
          userId: loginHistory.userId,
          lastLoginAt: max(loginHistory.loggedAt),
        })
        .from(loginHistory)
        .where(inArray(loginHistory.userId, userIds))
        .groupBy(loginHistory.userId);
      for (const r of lastLogins) {
        if (r.lastLoginAt) lastLoginByUser.set(r.userId, r.lastLoginAt);
      }
    }

    const enriched = users.users.map((u) => {
      const denormalised = (u as unknown as Record<string, unknown>)
        .lastLoginAt as Date | string | null | undefined;
      const fromHistory = lastLoginByUser.get(u.id) ?? null;
      const denormalisedDate =
        denormalised instanceof Date
          ? denormalised
          : typeof denormalised === "string"
            ? new Date(denormalised)
            : null;
      return {
        ...u,
        applications: appsByUser.get(u.id) ?? [],
        lastLoginAt: denormalisedDate ?? fromHistory,
      };
    });

    await reply.send({
      users: enriched,
      total: users.total,
      page,
      limit,
    });
  });

  // POST /api/admin/users — create a user manually
  fastify.post("/", async (req, reply) => {
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success)
      throw ERR.USR_003("Invalid user data", parsed.error.flatten());

    const { name, email, password, role } = parsed.data;

    // Only superadmin can create admin-role users. The gate runs before the
    // native call so a refused request never reaches BetterAuth.
    if (role === "admin") {
      const callerRole = await getCallerRole(req);
      if (callerRole !== "superadmin") {
        throw ERR.AUTH_011("Only superadmins can create admin users");
      }
    }

    try {
      const result = await auth.api.createUser({
        headers: fromNodeHeaders(req.headers),
        // Forward `role` only for admins: the native endpoint requires
        // `user:set-role` for ANY supplied role and `admin` deliberately lacks
        // it. A developer is promoted below through the controlled DB path.
        body: {
          name,
          email,
          password,
          ...(role === "admin" ? { role } : {}),
        },
      });

      if (role === "developer") {
        const adapter = (await auth.$context).internalAdapter;
        await mutateUserAndRefreshSnapshots(
          adapter,
          result.user.id,
          async (tx) => {
            await tx
              .update(userTable)
              .set({ role: "developer" })
              .where(eq(userTable.id, result.user.id));
          },
        );
      }
      // The native `/admin/create-user` endpoint does not trigger the
      // verification mail that `/sign-up/email` sends, so an admin-provisioned
      // account would otherwise stay unverified with no mail. Sent without a
      // session so BetterAuth accepts a target address other than the caller's.
      // Best-effort and detached: the 201 must not wait on SMTP, and a send
      // failure must not roll back the new account.
      if (isMailConfigured()) {
        void auth.api
          .sendVerificationEmail({ body: { email } })
          .catch((err: unknown) =>
            req.log.warn(
              { err: String(err), email },
              "[admin] failed to send verification email after user creation",
            ),
          );
      }
      await reply.status(201).send({
        user: {
          ...result.user,
          role: role === "developer" ? role : result.user.role,
        },
      });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Failed to create user";
      throw ERR.USR_003(msg);
    }
  });

  // POST /api/admin/users/import — bulk create users (CSV parsed client-side)
  fastify.post("/import", async (req, reply) => {
    const parsed = importUsersSchema.safeParse(req.body);
    if (!parsed.success)
      throw ERR.USR_003("Invalid import payload", parsed.error.flatten());

    const outcome = await importUsers({
      input: parsed.data,
      callerRole: await getCallerRole(req),
      callerId: await getActorUserId(req),
      headers: req.headers,
      mailConfigured: isMailConfigured(),
    });
    await reply.status(201).send(outcome);
  });

  // GET /api/admin/users/:id
  fastify.get<{ Params: { id: string } }>("/:id", async (req, reply) => {
    const user = await auth.api
      .getUser?.({
        headers: fromNodeHeaders(req.headers),
        query: { id: req.params.id },
      })
      .catch(() => null);
    if (!user) throw ERR.USR_001();

    // Get user's app access with application details. Left-join the plan
    // table so the UI can display the human-readable plan name instead of
    // the raw UUID stored on user_applications.
    const appAccess = await db
      .select({
        id: applications.id,
        name: applications.name,
        slug: applications.slug,
        icon: applications.icon,
        isSystem: applications.isSystem,
        isActive: userApplications.isActive,
        subscriptionPlanId: userApplications.subscriptionPlanId,
        subscriptionPlanName: subscriptionPlans.name,
        // The Stripe state of the subscription, when one is linked: administrators
        // see whether it renews and can stop it at period end.
        stripeSubscriptionId: userSubscriptions.stripeSubscriptionId,
        stripeStatus: userSubscriptions.stripeStatus,
        cancelAtPeriodEnd: userSubscriptions.cancelAtPeriodEnd,
      })
      .from(userApplications)
      .innerJoin(
        applications,
        eq(userApplications.applicationId, applications.id),
      )
      .leftJoin(
        subscriptionPlans,
        eq(userApplications.subscriptionPlanId, subscriptionPlans.id),
      )
      .leftJoin(
        userSubscriptions,
        and(
          eq(userSubscriptions.userId, userApplications.userId),
          eq(userSubscriptions.applicationId, userApplications.applicationId),
        ),
      )
      .where(eq(userApplications.userId, req.params.id));

    // Get per-app roles for this user
    const roleAccess = await db
      .select({
        applicationId: userAppRoles.applicationId,
        roleId: userAppRoles.roleId,
        roleName: appRoles.name,
      })
      .from(userAppRoles)
      .innerJoin(appRoles, eq(userAppRoles.roleId, appRoles.id))
      .where(eq(userAppRoles.userId, req.params.id));

    // Map roles by applicationId
    const rolesByApp = new Map<string, { id: string; name: string }[]>();
    for (const r of roleAccess) {
      const existing = rolesByApp.get(r.applicationId) ?? [];
      existing.push({ id: r.roleId, name: r.roleName });
      rolesByApp.set(r.applicationId, existing);
    }

    // Most recent login per application for this user. One round trip,
    // one row per applicationId — Postgres-only selectDistinctOn is fine
    // because the project pins on postgres.js.
    const lastLoginRows = await db
      .selectDistinctOn([loginHistory.applicationId], {
        applicationId: loginHistory.applicationId,
        lastLoginAt: loginHistory.loggedAt,
      })
      .from(loginHistory)
      .where(eq(loginHistory.userId, req.params.id))
      .orderBy(loginHistory.applicationId, desc(loginHistory.loggedAt));
    const lastLoginByApp = new Map<string, Date>();
    for (const r of lastLoginRows) {
      if (r.applicationId && r.lastLoginAt) {
        lastLoginByApp.set(r.applicationId, r.lastLoginAt);
      }
    }

    const appsWithRoles = presentUserApplications(appAccess).map(
      ({ stripeSubscriptionId, ...app }) => ({
        ...app,
        stripeLinked: stripeSubscriptionId !== null,
        roles: rolesByApp.get(app.id) ?? [],
        lastLoginAt: lastLoginByApp.get(app.id) ?? null,
      }),
    );

    await reply.send({ user, applications: appsWithRoles });
  });

  // PATCH /api/admin/users/:id
  fastify.patch<{ Params: { id: string } }>("/:id", async (req, reply) => {
    const parsed = updateUserSchema.safeParse(req.body);
    if (!parsed.success)
      throw ERR.USR_003("Invalid user data", parsed.error.flatten());

    const { role, isMfaRequired } = parsed.data;

    // Fetch target to enforce hierarchy checks
    const [targetRow] = await db
      .select({
        role: userTable.role,
        phone: userTable.phone,
        phoneVerified: userTable.phoneVerified,
        ageVerified: userTable.ageVerified,
      })
      .from(userTable)
      .where(eq(userTable.id, req.params.id))
      .limit(1);
    if (!targetRow) throw ERR.USR_001();

    await assertUsernameChangeAllowed(req.params.id, parsed.data.username);
    if (parsed.data.username) {
      try {
        await assertUsernameAvailable(parsed.data.username, req.params.id);
      } catch {
        throw ERR.USR_003("Username is already taken");
      }
    }

    const callerRole = await getCallerRole(req);
    const targetRole = targetRow.role ?? "user";

    // Admins cannot modify other admins or superadmins
    if (!canAdminTargetUser(callerRole, targetRole)) {
      throw ERR.AUTH_011("Insufficient permissions to modify this user");
    }
    // Only superadmin can promote someone to admin
    if (role === "admin" && callerRole !== "superadmin") {
      throw ERR.AUTH_011("Only superadmins can assign the admin role");
    }

    // Never allow the last superadmin to be demoted — that would lock the
    // platform out of its highest privilege level. The count is enforced in the
    // same statement as the update so concurrent demotions cannot both pass.
    const profileChanged = hasProfileChanges(parsed.data);
    const phoneChanged =
      parsed.data.phone !== undefined && parsed.data.phone !== targetRow.phone;
    const verificationChanged =
      parsed.data.phoneVerified !== undefined ||
      parsed.data.ageVerified !== undefined ||
      parsed.data.cardVerified !== undefined;
    const changed =
      role !== undefined ||
      profileChanged ||
      isMfaRequired !== undefined ||
      verificationChanged;

    if (changed) {
      const adapter = (await auth.$context).internalAdapter;
      await mutateUserAndRefreshSnapshots(
        adapter,
        req.params.id,
        async (tx) => {
          if (role) {
            // Direct DB update — set-role was removed from admin's BetterAuth
            // permissions to prevent native API abuse; all role changes go
            // through this controlled path.
            if (targetRole === "superadmin") {
              const demoted = await tx
                .update(userTable)
                .set({ role })
                .where(
                  and(
                    eq(userTable.id, req.params.id),
                    sql`(SELECT count(*) FROM ${userTable} WHERE ${userTable.role} = 'superadmin') > 1`,
                  ),
                )
                .returning({ id: userTable.id });
              if (demoted.length === 0) throw ERR.USR_002();
            } else {
              await tx
                .update(userTable)
                .set({ role })
                .where(eq(userTable.id, req.params.id));
            }
          }

          if (
            profileChanged ||
            isMfaRequired !== undefined ||
            verificationChanged
          ) {
            const now = new Date();
            // Changing the number always revokes its proof, even when the
            // administrator also asks to mark it verified in the same request.
            const phoneVerified = phoneChanged
              ? false
              : parsed.data.phoneVerified;
            const ageVerified = parsed.data.ageVerified;
            const cardVerified = parsed.data.cardVerified;
            await tx
              .update(userTable)
              .set({
                ...profileUpdateSet(parsed.data),
                ...(isMfaRequired !== undefined ? { isMfaRequired } : {}),
                ...(phoneVerified !== undefined
                  ? {
                      phoneVerified,
                      phoneVerifiedAt: phoneVerified ? now : null,
                      phoneVerificationMethod: phoneVerified ? "admin" : null,
                    }
                  : phoneChanged
                    ? phoneVerificationResetSet()
                    : {}),
                ...(ageVerified !== undefined
                  ? {
                      ageVerified,
                      ageVerifiedAt: ageVerified ? now : null,
                      ageVerificationMethod: ageVerified ? "admin" : null,
                    }
                  : {}),
                ...(cardVerified !== undefined
                  ? {
                      cardVerified,
                      cardVerifiedAt: cardVerified ? now : null,
                      cardVerificationMethod: cardVerified ? "admin" : null,
                    }
                  : {}),
                updatedAt: now,
              })
              .where(eq(userTable.id, req.params.id));
          }
        },
      );
    }

    // One announcement per completed request, and only when something was
    // actually written: an empty PATCH is not a change. The role change and the
    // profile change above are one edit of one user as far as the admin screen
    // is concerned.
    if (changed) {
      publishEvent("user.changed", [ADMIN_ROOM, userRoom(req.params.id)]);
    }
    if (profileChanged) {
      await syncBillingCustomerBestEffort("user", req.params.id);
    }

    await reply.send({ ok: true });
  });

  // POST /api/admin/users/:id/disable
  fastify.post<{ Params: { id: string } }>(
    "/:id/disable",
    async (req, reply) => {
      const [targetRow] = await db
        .select({ role: userTable.role })
        .from(userTable)
        .where(eq(userTable.id, req.params.id))
        .limit(1);
      if (!targetRow) throw ERR.USR_001();

      const callerRole = await getCallerRole(req);
      if (!canAdminTargetUser(callerRole, targetRow.role)) {
        throw ERR.AUTH_011("Insufficient permissions to disable this user");
      }

      await auth.api.banUser({
        headers: fromNodeHeaders(req.headers),
        body: { userId: req.params.id },
      });
      // Ending every session is what makes the ban effective: the helper
      // deletes the session rows (driving the OAuth provider's session-delete
      // hook, which revokes session-bound tokens and posts a back-channel
      // logout) and clears the refresh tokens that deletion deliberately spares.
      await revokeUserSessionsAndTokens(req.params.id);
      await reply.send({ ok: true });
    },
  );

  // POST /api/admin/users/:id/revoke-sessions — sign a user out everywhere and
  // invalidate their OAuth tokens without banning or changing credentials.
  fastify.post<{ Params: { id: string } }>(
    "/:id/revoke-sessions",
    async (req, reply) => {
      const [targetRow] = await db
        .select({ role: userTable.role })
        .from(userTable)
        .where(eq(userTable.id, req.params.id))
        .limit(1);
      if (!targetRow) throw ERR.USR_001();

      const callerRole = await getCallerRole(req);
      if (!canAdminTargetUser(callerRole, targetRow.role)) {
        throw ERR.AUTH_011(
          "Insufficient permissions to revoke this user's sessions",
        );
      }

      await revokeUserSessionsAndTokens(req.params.id);
      await reply.send({ ok: true });
    },
  );

  // POST /api/admin/users/:id/enable
  fastify.post<{ Params: { id: string } }>(
    "/:id/enable",
    async (req, reply) => {
      const [targetRow] = await db
        .select({ role: userTable.role })
        .from(userTable)
        .where(eq(userTable.id, req.params.id))
        .limit(1);
      if (!targetRow) throw ERR.USR_001();

      const callerRole = await getCallerRole(req);
      if (!canAdminTargetUser(callerRole, targetRow.role)) {
        throw ERR.AUTH_011("Insufficient permissions to enable this user");
      }

      await auth.api.unbanUser({
        headers: fromNodeHeaders(req.headers),
        body: { userId: req.params.id },
      });
      await reply.send({ ok: true });
    },
  );

  // POST /api/admin/users/:id/set-password — set a new password for a
  // strictly lower-ranked user and invalidate everything that authenticated
  // before. The native `/admin/set-user-password` endpoint is deliberately not
  // used: it writes the credential and nothing else, so a caller reaching it
  // would reset the password while leaving the account's existing sessions and
  // OAuth tokens alive — the opposite of a remediation. The admin role is not
  // granted `user:set-password` either (src/auth.ts), so this route is the only
  // path that can change a password and the revocation below cannot be skipped.
  fastify.post<{ Params: { id: string } }>(
    "/:id/set-password",
    async (req, reply) => {
      const parsed = setPasswordSchema.safeParse(req.body);
      if (!parsed.success)
        throw ERR.USR_003("Invalid password data", parsed.error.flatten());
      const { newPassword } = parsed.data;

      const [targetRow] = await db
        .select({ role: userTable.role })
        .from(userTable)
        .where(eq(userTable.id, req.params.id))
        .limit(1);
      if (!targetRow) throw ERR.USR_001();

      const callerRole = await getCallerRole(req);
      // Strict hierarchy — the same rule the native admin guard applies
      // (`src/auth.ts`), NOT the looser `canAdminTargetUser` the neighbouring
      // routes use: a superadmin may not reset a peer's password either.
      if (!canManageRole(callerRole, targetRow.role)) {
        throw ERR.AUTH_011(
          "Insufficient permissions to set this user's password",
        );
      }

      const authCtx = await auth.$context;
      // Length policy comes from the running auth instance (min 8 / max 128,
      // `emailAndPassword` in src/auth.ts) so this route can never accept a
      // password the native credential writer would refuse.
      if (
        newPassword.length < authCtx.password.config.minPasswordLength ||
        newPassword.length > authCtx.password.config.maxPasswordLength
      ) {
        throw ERR.AUTH_009();
      }

      const passwordHash = await authCtx.password.hash(newPassword);
      const credential = await authCtx.internalAdapter.findCredentialAccount(
        req.params.id,
      );
      if (credential) {
        await authCtx.internalAdapter.updatePassword(
          req.params.id,
          passwordHash,
        );
      } else {
        await authCtx.internalAdapter.createAccount({
          userId: req.params.id,
          providerId: "credential",
          accountId: req.params.id,
          password: passwordHash,
        });
      }

      // Unconditional and not configurable: a session or refresh token minted
      // before the reset is exactly what the reset is meant to take away.
      await revokeUserSessionsAndTokens(req.params.id);

      await reply.send({ ok: true });
    },
  );

  // POST /api/admin/users/:id/mfa/reset — remove every second factor and
  // revoke everything that authenticated before. This is the operational
  // recovery path when a user has lost their passkeys and TOTP device; it
  // deliberately bypasses the "last factor" policy that protects self-service
  // removal.
  fastify.post<{ Params: { id: string } }>(
    "/:id/mfa/reset",
    async (req, reply) => {
      const [targetRow] = await db
        .select({ role: userTable.role })
        .from(userTable)
        .where(eq(userTable.id, req.params.id))
        .limit(1);
      if (!targetRow) throw ERR.USR_001();

      const callerRole = await getCallerRole(req);
      if (!canManageRole(callerRole, targetRow.role)) {
        throw ERR.AUTH_011("Insufficient permissions to reset this user's MFA");
      }

      // Serialise with in-flight passkey/TOTP verification: otherwise a
      // verification that already read its credential can create a session
      // after this reset revokes everything.
      const release = await acquireUserLock(req.params.id);
      try {
        // Revoke first: if this fails, the factors are still present and the
        // account is not left in a weaker state.
        await revokeUserSessionsAndTokens(req.params.id);

        const [passwordAccount] = await db
          .select({ id: accountTable.id })
          .from(accountTable)
          .where(
            and(
              eq(accountTable.userId, req.params.id),
              eq(accountTable.providerId, "credential"),
            ),
          )
          .limit(1);

        await db.transaction(async (tx) => {
          // A passkey on a passwordless account is a primary login credential,
          // not an MFA factor: deleting it would lock the user out.
          if (passwordAccount) {
            await tx
              .delete(passkeyTable)
              .where(eq(passkeyTable.userId, req.params.id));
          }
          await tx
            .delete(twoFactorTable)
            .where(eq(twoFactorTable.userId, req.params.id));
          // Trusted-device and pending 2FA records are keyed by user id in
          // `verification`; leaving them would let an old device bypass a newly
          // enrolled factor after the reset.
          await tx
            .delete(verificationTable)
            .where(
              and(
                eq(verificationTable.value, req.params.id),
                or(
                  like(verificationTable.identifier, "trust-device-%"),
                  like(verificationTable.identifier, "2fa-%"),
                ),
              ),
            );
          await tx
            .update(userTable)
            .set({ twoFactorEnabled: false })
            .where(eq(userTable.id, req.params.id));
        });
        const mfa = await reconcileMfaFlag(req.params.id);
        await refreshUserSessionSnapshots(
          (await auth.$context).internalAdapter,
          req.params.id,
        );
        publishEvent("user.changed", [ADMIN_ROOM, userRoom(req.params.id)]);

        await reply.send({ ok: true, mfa });
      } finally {
        release();
      }
    },
  );

  // POST /api/admin/users/:id/send-verification — re-send the verification mail
  fastify.post<{ Params: { id: string } }>(
    "/:id/send-verification",
    async (req, reply) => {
      const [targetRow] = await db
        .select({
          role: userTable.role,
          email: userTable.email,
          emailVerified: userTable.emailVerified,
        })
        .from(userTable)
        .where(eq(userTable.id, req.params.id))
        .limit(1);
      if (!targetRow) throw ERR.USR_001();

      const callerRole = await getCallerRole(req);
      if (!canAdminTargetUser(callerRole, targetRow.role)) {
        throw ERR.AUTH_011("Insufficient permissions to email this user");
      }
      if (!isMailConfigured()) {
        throw ERR.MAIL_002("SMTP is not configured for this deployment");
      }

      // Re-sending also reverts the account to unverified: the new link must
      // prove ownership again, exactly like a fresh sign-up.
      const adapter = (await auth.$context).internalAdapter;
      await mutateUserAndRefreshSnapshots(
        adapter,
        req.params.id,
        async (tx) => {
          await tx
            .update(userTable)
            .set({ emailVerified: false })
            .where(eq(userTable.id, req.params.id));
        },
      );

      // No session: BetterAuth only allows a mismatched target address on the
      // unauthenticated branch of /send-verification-email.
      try {
        await auth.api.sendVerificationEmail({
          body: { email: targetRow.email },
        });
      } catch (err) {
        // Do not leave a previously-verified account locked out (with
        // REQUIRE_EMAIL_VERIFICATION) when the send fails. The flag restore is
        // a plain DB write so a Redis outage cannot roll it back and mask the
        // original mail error; the mirror refresh is best-effort.
        if (targetRow.emailVerified) {
          try {
            await db
              .update(userTable)
              .set({ emailVerified: true })
              .where(eq(userTable.id, req.params.id));
            await refreshUserSessionSnapshots(adapter, req.params.id);
          } catch (revertErr) {
            req.log.error(
              { err: revertErr },
              "failed to restore email verification after a failed send",
            );
          }
        }
        throw err;
      }
      publishEvent("user.changed", [ADMIN_ROOM, userRoom(req.params.id)]);
      await reply.send({ ok: true });
    },
  );

  // POST /api/admin/users/:id/verify-email — mark an address verified manually
  fastify.post<{ Params: { id: string } }>(
    "/:id/verify-email",
    async (req, reply) => {
      const [targetRow] = await db
        .select({ role: userTable.role })
        .from(userTable)
        .where(eq(userTable.id, req.params.id))
        .limit(1);
      if (!targetRow) throw ERR.USR_001();

      const callerRole = await getCallerRole(req);
      if (!canAdminTargetUser(callerRole, targetRow.role)) {
        throw ERR.AUTH_011("Insufficient permissions to verify this user");
      }

      await mutateUserAndRefreshSnapshots(
        (await auth.$context).internalAdapter,
        req.params.id,
        async (tx) => {
          await tx
            .update(userTable)
            .set({ emailVerified: true })
            .where(eq(userTable.id, req.params.id));
        },
      );
      publishEvent("user.changed", [ADMIN_ROOM, userRoom(req.params.id)]);
      await reply.send({ ok: true });
    },
  );

  // DELETE /api/admin/users/:id
  fastify.delete<{ Params: { id: string } }>("/:id", async (req, reply) => {
    // Verify the target user exists
    const [targetRow] = await db
      .select({ id: userTable.id, role: userTable.role })
      .from(userTable)
      .where(eq(userTable.id, req.params.id))
      .limit(1);
    if (!targetRow) throw ERR.USR_001();

    // Prevent anyone from deleting themselves (takes precedence over role checks)
    const session = await auth.api.getSession({
      headers: fromNodeHeaders(req.headers),
    });
    if (session?.user.id === req.params.id) {
      throw ERR.USR_003("You cannot delete your own account");
    }

    const callerRole = await getCallerRole(req);

    // Admins cannot delete other admins or superadmins
    if (!canAdminTargetUser(callerRole, targetRow.role)) {
      throw ERR.AUTH_011("Insufficient permissions to delete this user");
    }

    // Prevent deleting the last superadmin
    if (targetRow.role === "superadmin") {
      const [{ total }] = await db
        .select({ total: count() })
        .from(userTable)
        .where(eq(userTable.role, "superadmin"));
      if (Number(total) <= 1) {
        throw ERR.USR_002();
      }
    }

    // Delete the user — cascade constraints in auth-schema handle BetterAuth-owned records.
    // Our custom tables store userId as plain text without a FK, so we clean them manually.
    await db.transaction(async (tx) => {
      await tx
        .delete(userAppRoles)
        .where(eq(userAppRoles.userId, req.params.id));
      await tx
        .delete(userSubscriptions)
        .where(eq(userSubscriptions.userId, req.params.id));
      await tx
        .delete(consumptionAggregates)
        .where(eq(consumptionAggregates.userId, req.params.id));
      await tx
        .delete(consumptionEntries)
        .where(eq(consumptionEntries.userId, req.params.id));
      await tx
        .delete(userApplications)
        .where(eq(userApplications.userId, req.params.id));
      // Resources and grants name the user by a plain id, with no foreign key.
      await deleteResourcesOwnedByUser(req.params.id, tx);
      await deleteGrantsNamingSubject("user", req.params.id, tx);
      await tx.delete(userTable).where(eq(userTable.id, req.params.id));
    });

    // After the transaction, so the row is really gone before any client
    // re-reads the user list.
    publishEvent("user.changed", [ADMIN_ROOM, userRoom(req.params.id)]);

    await reply.status(204).send();
  });

  // ── Application ↔ User Access (legacy stubs — moved to applicationRoutes) ──
  // These endpoints now live at /api/admin/applications/:appId/users[/:userId]
  // handled by src/routes/admin/applications.ts, registered with the correct prefix.
}
