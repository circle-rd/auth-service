/**
 * Platform role hierarchy shared by the auth instance and the admin routes.
 *
 * Ranks follow the Unix convention: the lower the rank, the more privileged the
 * role (root is 0). The gaps leave room for intermediate roles. A user holding
 * several roles (comma-separated) takes the best of them.
 *
 * Kept in its own module (rather than `auth.ts`) so route plugins can reuse the
 * hierarchy without importing the BetterAuth instance.
 */

const ROLE_RANKS = new Map<string, number>([
  ["superadmin", 0],
  ["admin", 10],
  ["developer", 100],
  ["user", 1000],
]);

const USER_RANK = ROLE_RANKS.get("user") ?? 1000;
const ADMIN_RANK = ROLE_RANKS.get("admin") ?? 10;

/** Roles allowed on the administration surface. */
export const ADMIN_ROLES: readonly string[] = ["admin", "superadmin"];

/** Roles allowed to create and manage their own applications (and use MCP). */
export const DEVELOPER_ROLES: readonly string[] = [
  "developer",
  "admin",
  "superadmin",
];

// Each dashboard lists the roles that may read it, so a dedicated role can be
// granted one view later without widening the others.
export const DASHBOARD_ROLES = {
  security: ADMIN_ROLES,
  business: ADMIN_ROLES,
} as const satisfies Record<string, readonly string[]>;

/** A user's roles: BetterAuth stores several as one comma-separated string. */
export function rolesOf(role: string | null | undefined): string[] {
  return role
    ? role
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean)
    : [];
}

export function hasAnyRole(
  role: string | null | undefined,
  allowed: readonly string[],
): boolean {
  const owned = rolesOf(role);
  return allowed.some((entry) => owned.includes(entry));
}

/**
 * The most privileged rank a role list grants. Unknown names and an empty role
 * count as plain users, so an unrecognised value never raises a privilege.
 */
export function roleRank(role: string | null | undefined): number {
  const ranks = rolesOf(role).map(
    (entry) => ROLE_RANKS.get(entry) ?? USER_RANK,
  );
  return ranks.length === 0 ? USER_RANK : Math.min(...ranks);
}

/** A caller may only manage users that rank strictly below them. */
export function canManageRole(
  callerRole: string | null | undefined,
  targetRole: string | null | undefined,
): boolean {
  return roleRank(callerRole) < roleRank(targetRole);
}

/**
 * Admin-route policy, intentionally looser than `canManageRole`: a superadmin
 * may target anyone (including other superadmins, which the last-superadmin
 * guard in the delete route relies on) while an admin may target any account
 * ranked below the admin role, such as developers and plain users.
 */
export function canAdminTargetUser(
  callerRole: string | null | undefined,
  targetRole: string | null | undefined,
): boolean {
  return (
    hasAnyRole(callerRole, ["superadmin"]) || roleRank(targetRole) > ADMIN_RANK
  );
}

/**
 * Roles a machine client may be allowed to grant. Never an administration
 * role: the ceiling holds whatever an application is configured with.
 */
export const GRANTABLE_ROLES: readonly string[] = ["developer"];

/**
 * The role list with `added` on top. Roles are only ever added, never lowered:
 * a user who already ranks at or above `added` (an administrator for
 * `developer`) is left as is. A plain `user` entry is dropped once a role is
 * held.
 */
export function withRole(current: string | null | undefined, added: string) {
  const roles = rolesOf(current).filter((entry) => entry !== "user");
  const addedRank = ROLE_RANKS.get(added) ?? USER_RANK;
  if (roles.length > 0 && roleRank(current) <= addedRank) {
    return roles.join(",");
  }
  return [...roles, added].join(",");
}

/** The role list without `removed`; a user left with none is a plain `user`. */
export function withoutRole(
  current: string | null | undefined,
  removed: string,
): string {
  const roles = rolesOf(current).filter((entry) => entry !== removed);
  return roles.length > 0 ? roles.join(",") : "user";
}
