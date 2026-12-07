/**
 * Platform role ranking — the client-side mirror of `src/services/roles.ts`.
 *
 * The server is the authority: `src/services/roles.ts` holds the same table and
 * the same two predicates. The SPA is a separate package (the root tsconfig
 * excludes `frontend/`, and there is no shared workspace package), so the rule
 * is mirrored here in ONE place per side rather than re-derived at each call
 * site — a UI gate that disagreed with the server would either hide an action
 * the server would accept or offer one it refuses with a 403.
 *
 * Unix convention: the lower the rank, the more privileged the role.
 */

const ROLE_RANKS = new Map<string, number>([
  ['superadmin', 0],
  ['admin', 10],
  ['developer', 100],
  ['user', 1000],
]);

const USER_RANK = ROLE_RANKS.get('user') ?? 1000;
const ADMIN_RANK = ROLE_RANKS.get('admin') ?? 10;

const ADMIN_ROLES: readonly string[] = ['admin', 'superadmin'];

// Mirrors `DASHBOARD_ROLES` in `src/services/roles.ts`; the server is the authority.
export const DASHBOARD_ROLES = {
  security: ADMIN_ROLES,
  business: ADMIN_ROLES,
} as const satisfies Record<string, readonly string[]>;

/** A user's roles: BetterAuth stores several as one comma-separated string. */
export function rolesOf(role: string | null | undefined): string[] {
  return role ? role.split(',').map((entry) => entry.trim()).filter(Boolean) : [];
}

export function hasAnyRole(role: string | null | undefined, allowed: readonly string[]): boolean {
  const owned = rolesOf(role);
  return allowed.some((entry) => owned.includes(entry));
}

export function roleRank(role: string | null | undefined): number {
  const ranks = rolesOf(role).map((entry) => ROLE_RANKS.get(entry) ?? USER_RANK);
  return ranks.length === 0 ? USER_RANK : Math.min(...ranks);
}

/**
 * Strict policy — a caller may only act on a user who ranks strictly below
 * them. Mirrors `canManageRole` in `src/services/roles.ts`; the server applies
 * it to password resets (and to the native admin endpoints).
 */
export function canManageRole(
  callerRole: string | null | undefined,
  targetRole: string | null | undefined,
): boolean {
  return roleRank(callerRole) < roleRank(targetRole);
}

/**
 * Loose admin-route policy — a superadmin may target anyone, an admin any
 * account ranked below the admin role. Mirrors `canAdminTargetUser` in
 * `src/services/roles.ts`; used by the neighbouring admin actions (edit, ban,
 * verify), NOT by the password reset.
 */
export function canAdminTargetUser(
  callerRole: string | null | undefined,
  targetRole: string | null | undefined,
): boolean {
  return hasAnyRole(callerRole, ['superadmin']) || roleRank(targetRole) > ADMIN_RANK;
}

