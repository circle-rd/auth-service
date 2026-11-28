import { db } from "../db/index.js";
import {
  applications,
  appRoles,
  appPermissions,
  appRolePermissions,
  userAppRoles,
  userSubscriptions,
  subscriptionPlans,
  userApplications,
} from "../db/schema.js";
import { and, eq, inArray } from "drizzle-orm";

interface UserClaims {
  roles?: string[];
  permissions?: string[];
  features?: Record<string, unknown>;
  // Standard OIDC profile scope claims
  name?: string | null;
  given_name?: string | null;
  family_name?: string | null;
  middle_name?: string | null;
  nickname?: string | null;
  preferred_username?: string | null;
  profile?: string | null;
  picture?: string | null;
  website?: string | null;
  gender?: string | null;
  birthdate?: string | null;
  zoneinfo?: string | null;
  locale?: string | null;
  updated_at?: number | null;
  company?: string; // Proprietary claim within profile scope
  // Standard OIDC email scope claims
  email?: string | null;
  email_verified?: boolean | null;
  // Standard OIDC phone scope claims
  phone_number?: string | null;
  phone_number_verified?: boolean | null;
  // Proprietary age claim: true only for a verified 18+ proof.
  age_verified?: boolean | null;
  card_verified?: boolean | null;
  // features scope extras
  plan?: string; // Human-readable plan name
}

/**
 * Build OIDC custom claims for a user in the context of a specific OAuth client.
 * The clientId maps to applications.slug.
 */
export async function getUserClaims(
  userId: string,
  applicationSlug: string | undefined,
  scopes: string[],
  profile?: {
    email?: string | null;
    emailVerified?: boolean | null;
    name?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    username?: string | null;
    company?: string | null;
    image?: string | null;
    phone?: string | null;
    phoneVerified?: boolean | null;
    ageVerified?: boolean | null;
    cardVerified?: boolean | null;
    updatedAt?: Date | null;
    middleName?: string | null;
    profileUrl?: string | null;
    website?: string | null;
    gender?: string | null;
    birthdate?: string | null;
    zoneinfo?: string | null;
    locale?: string | null;
  },
): Promise<UserClaims> {
  const claims: UserClaims = {};

  // Profile claims come directly from the token — no DB lookup needed
  if (profile) {
    if (scopes.includes("email")) {
      if (profile.email) claims.email = profile.email;
      if (profile.emailVerified !== null && profile.emailVerified !== undefined)
        claims.email_verified = profile.emailVerified;
    }
    if (scopes.includes("profile")) {
      const name = profile.name?.trim() || null;
      const [derivedFirst, ...rest] = name ? name.split(/\s+/) : [];
      const givenName = profile.firstName?.trim() || derivedFirst || null;
      const familyName =
        profile.lastName?.trim() || (rest.length > 0 ? rest.join(" ") : null);

      if (name) claims.name = name;
      if (givenName) claims.given_name = givenName;
      if (familyName) claims.family_name = familyName;
      if (profile.username) claims.nickname = profile.username;
      else if (givenName) claims.nickname = givenName;
      // Only a chosen username is emitted: it becomes a public namespace, so
      // nothing is derived from an e-mail address or a first name.
      if (profile.username) {
        // The stored identifier is validated lowercase; resource servers
        // compare the claim case-insensitively, so emit one canonical form.
        claims.preferred_username = profile.username.toLowerCase();
      }
      if (profile.company) claims.company = profile.company;
      if (profile.image) claims.picture = profile.image;
      claims.age_verified = profile.ageVerified === true;
      claims.card_verified = profile.cardVerified === true;
      if (profile.middleName) claims.middle_name = profile.middleName;
      if (profile.profileUrl) claims.profile = profile.profileUrl;
      if (profile.website) claims.website = profile.website;
      if (profile.gender) claims.gender = profile.gender;
      if (profile.birthdate) claims.birthdate = profile.birthdate;
      if (profile.zoneinfo) claims.zoneinfo = profile.zoneinfo;
      if (profile.locale) claims.locale = profile.locale;
      if (profile.updatedAt)
        claims.updated_at = Math.floor(profile.updatedAt.getTime() / 1000);
    }
    if (scopes.includes("phone") && profile.phone) {
      claims.phone_number = profile.phone;
      claims.phone_number_verified = profile.phoneVerified === true;
    }
  }

  if (!applicationSlug) return claims;

  const needsRoles = scopes.includes("roles");
  const needsPermissions = scopes.includes("permissions");
  const needsFeatures = scopes.includes("features");

  if (!needsRoles && !needsPermissions && !needsFeatures) return claims;

  // Resolve application by slug (slug = oauthClient.clientId)
  const [app] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(eq(applications.slug, applicationSlug))
    .limit(1);

  if (!app) return claims;

  if (needsRoles || needsPermissions) {
    const userRoles = await db
      .select({
        roleName: appRoles.name,
        roleId: appRoles.id,
      })
      .from(userAppRoles)
      .innerJoin(appRoles, eq(userAppRoles.roleId, appRoles.id))
      .where(
        and(
          eq(userAppRoles.userId, userId),
          eq(userAppRoles.applicationId, app.id),
        ),
      );

    if (needsRoles) {
      claims.roles = userRoles.map((r) => r.roleName);
    }

    if (needsPermissions && userRoles.length > 0) {
      const roleIds = userRoles.map((r) => r.roleId);
      const permsRows = await db
        .select({
          resource: appPermissions.resource,
          action: appPermissions.action,
        })
        .from(appRolePermissions)
        .innerJoin(
          appPermissions,
          eq(appRolePermissions.permissionId, appPermissions.id),
        )
        .where(inArray(appRolePermissions.roleId, roleIds));

      // Aggregate permissions across all roles: write supersedes read.
      // If a user has read on a resource via one role and write via another,
      // only the write permission is kept.
      const resourceActions = new Map<string, string>();
      for (const p of permsRows) {
        const current = resourceActions.get(p.resource);
        if (!current || p.action === "write") {
          resourceActions.set(p.resource, p.action);
        }
      }
      claims.permissions = [...resourceActions.entries()].map(
        ([resource, action]) =>
          action === "write" ? `${resource}.write` : resource,
      );
    } else if (needsPermissions) {
      claims.permissions = [];
    }
  }

  if (needsFeatures) {
    const [sub] = await db
      .select({
        features: subscriptionPlans.features,
        planName: subscriptionPlans.name,
        expiresAt: userSubscriptions.expiresAt,
        isActive: userSubscriptions.isActive,
      })
      .from(userSubscriptions)
      .innerJoin(
        subscriptionPlans,
        eq(userSubscriptions.planId, subscriptionPlans.id),
      )
      .where(
        and(
          eq(userSubscriptions.userId, userId),
          eq(userSubscriptions.applicationId, app.id),
          eq(userSubscriptions.isActive, true),
        ),
      )
      .limit(1);

    if (sub) {
      const now = new Date();
      const expired = sub.expiresAt !== null && sub.expiresAt < now;
      claims.features = expired
        ? {}
        : ((sub.features as Record<string, unknown>) ?? {});
      // Always include the plan name so clients can gate on tier without parsing features JSON
      if (!expired) claims.plan = sub.planName;
    } else {
      claims.features = {};
    }
  }

  return claims;
}

/**
 * Verify a user has active access to an application (for consumption endpoint).
 */
export async function userHasAppAccess(
  userId: string,
  applicationId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ isActive: userApplications.isActive })
    .from(userApplications)
    .where(
      and(
        eq(userApplications.userId, userId),
        eq(userApplications.applicationId, applicationId),
        eq(userApplications.isActive, true),
      ),
    )
    .limit(1);

  return row !== undefined;
}

/**
 * Verify a user has active access to an application identified by its slug (OAuth clientId).
 * Used in the OAuth flow where only the clientId (= slug) is available.
 */
export async function userHasAppAccessBySlug(
  userId: string,
  slug: string,
): Promise<boolean> {
  const [app] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(eq(applications.slug, slug))
    .limit(1);

  if (!app) return false;
  return userHasAppAccess(userId, app.id);
}

/**
 * Assigns the application's default role to a user if:
 *  - the app has a role marked as isDefault = true
 *  - the user does not already have any role for that app
 */
export async function assignDefaultRoleIfNeeded(
  userId: string,
  applicationId: string,
): Promise<void> {
  const [defaultRole] = await db
    .select({ id: appRoles.id })
    .from(appRoles)
    .where(
      and(
        eq(appRoles.applicationId, applicationId),
        eq(appRoles.isDefault, true),
      ),
    )
    .limit(1);

  if (!defaultRole) return;

  // Check if user already has a role for this app
  const [existing] = await db
    .select({ roleId: userAppRoles.roleId })
    .from(userAppRoles)
    .where(
      and(
        eq(userAppRoles.userId, userId),
        eq(userAppRoles.applicationId, applicationId),
      ),
    )
    .limit(1);

  if (existing) return;

  await db
    .insert(userAppRoles)
    .values({ userId, applicationId, roleId: defaultRole.id })
    .onConflictDoNothing();
}
