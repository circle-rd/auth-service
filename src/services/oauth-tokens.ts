import { createHash } from "node:crypto";
import { verifyJwsAccessToken } from "better-auth/oauth2";
import { and, eq, isNull, ne, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { VerificationCache } from "./verification-cache.js";
import {
  jwks as jwksTable,
  oauthAccessToken,
  oauthRefreshToken,
  oauthResource,
} from "../db/auth-schema.js";
import { config } from "../config.js";

type JwksFetchOptions = Parameters<typeof verifyJwsAccessToken>[1];
type JwksFetchFn = Exclude<JwksFetchOptions["jwksFetch"], string>;
type Jwks = Awaited<ReturnType<JwksFetchFn>>;

// The audience list is read on every JWT verification: BetterAuth caches the
// JWKS itself (5 min TTL, 30 s refetch cooldown, unknown-`kid` refetch) but
// only when the caller supplies a stable `jwksCacheKey`, so one is provided
// below. The resource list has no upstream cache, so it is cached here
// (RESOURCE_CACHE_TTL_SECONDS; 0 disables) and invalidated on
// protected-resource changes. A change is visible to every instance within
// the TTL — the locked phase-1 decision.
// A constant object: its identity is the BetterAuth cache key.
const jwksCacheKey: object = { source: "auth-service/local-jwks" };
const audiencesCache = new VerificationCache<string[]>(
  "audiences",
  config.verificationCache.resourcesTtlSeconds * 1_000,
  async () => await acceptedAudiences(),
);

/** Invalidate the cached audience set: called on protected-resource changes. */
export function invalidateAudiencesCache(): void {
  audiencesCache.invalidate();
}

/**
 * Load the verification key set straight from the local `jwks` table instead
 * of fetching our own `/jwks` endpoint over HTTP. Avoids a self network call
 * (which would also be impossible when the app is driven via `inject()`), and
 * mirrors the public JWKs the endpoint would serve — including the `kid`
 * header mapping (key row id) the JWT is signed with.
 */
async function loadLocalJwks(): Promise<Jwks> {
  const rows = await db
    .select({
      id: jwksTable.id,
      publicKey: jwksTable.publicKey,
      alg: jwksTable.alg,
      crv: jwksTable.crv,
      expiresAt: jwksTable.expiresAt,
    })
    .from(jwksTable);
  const now = Date.now();
  // Same default grace period as the jwt plugin (30 days).
  const graceMs = 30 * 24 * 60 * 60 * 1000;
  const keys = rows
    .filter((row) => !row.expiresAt || row.expiresAt.getTime() + graceMs > now)
    .map((row) => ({
      alg: row.alg ?? "EdDSA",
      ...(row.crv ? { crv: row.crv } : {}),
      ...(JSON.parse(row.publicKey) as Record<string, unknown>),
      kid: row.id,
    }));
  return { keys } as Jwks;
}

export interface VerifiedAccessToken {
  /** OAuth client id. It may differ from the application slug (SDK clients). */
  clientId: string;
  /** User id for user-bound tokens; null for client_credentials (M2M) tokens. */
  userId: string | null;
  /** Normalized JWT audiences; opaque tokens expose no trusted audience. */
  audiences: string[];
  scopes: string[];
  /** Expiry as epoch seconds, null when the token carries none. */
  expiresAt: number | null;
}

function normalizeAudiences(aud: unknown): string[] {
  if (typeof aud === "string") return [aud];
  if (Array.isArray(aud)) {
    return [
      ...new Set(
        aud.filter((value): value is string => typeof value === "string"),
      ),
    ];
  }
  return [];
}

/**
 * The set of audiences a token may legitimately carry: every enabled
 * protected resource plus the issuer itself. Passed to the JWKS verifier so a
 * token minted for one application cannot be replayed against another.
 */
async function acceptedAudiences(): Promise<string[]> {
  const rows = await db
    .select({ identifier: oauthResource.identifier })
    .from(oauthResource)
    .where(eq(oauthResource.disabled, false));
  const all = new Set<string>(rows.map((r) => r.identifier));
  all.add(config.betterAuth.url);
  if (config.mcp.enabled) all.add(config.mcp.resourceUrl);
  return [...all];
}

/**
 * Verify a Bearer access token issued by this service and return its bound
 * client. JWT tokens are checked locally against the JWKS (signature, issuer,
 * audience and expiry); opaque tokens are validated against their database
 * row. Returns null when the token is invalid, expired or not bound to a
 * client, so callers can fail closed.
 */
/** BetterAuth stores opaque access tokens as SHA-256, base64url without padding. */
export function hashOpaqueToken(token: string): string {
  return createHash("sha256").update(token).digest("base64url");
}

export async function verifyBearerAccessToken(
  token: string,
): Promise<VerifiedAccessToken | null> {
  if (token.split(".").length === 3) {
    try {
      const payload = await verifyJwsAccessToken(token, {
        jwksFetch: loadLocalJwks,
        jwksCacheKey,
        verifyOptions: {
          issuer: config.betterAuth.url,
          audience: await audiencesCache.get(),
        },
      });
      const clientId = typeof payload.azp === "string" ? payload.azp : null;
      if (!clientId) return null;
      const sub = typeof payload.sub === "string" ? payload.sub : null;
      return {
        clientId,
        // For client_credentials tokens BetterAuth sets `sub` to the client id
        // (there is no user) and `azp` to the same client id; a user-bound
        // token has a distinct `sub`.
        userId: sub && sub !== clientId ? sub : null,
        audiences: normalizeAudiences((payload as Record<string, unknown>).aud),
        scopes:
          typeof payload.scope === "string" ? payload.scope.split(" ") : [],
        expiresAt: typeof payload.exp === "number" ? payload.exp : null,
      };
    } catch {
      return null;
    }
  }

  const [row] = await db
    .select({
      clientId: oauthAccessToken.clientId,
      userId: oauthAccessToken.userId,
      scopes: oauthAccessToken.scopes,
      expiresAt: oauthAccessToken.expiresAt,
      revoked: oauthAccessToken.revoked,
    })
    .from(oauthAccessToken)
    .where(eq(oauthAccessToken.token, hashOpaqueToken(token)))
    .limit(1);
  if (!row || row.revoked) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) return null;
  return {
    clientId: row.clientId,
    userId: row.userId ?? null,
    // Opaque bearer tokens do not expose a resource-server-verifiable
    // audience claim, so caller-specific audience checks must fail closed.
    audiences: [],
    scopes: row.scopes ?? [],
    expiresAt: row.expiresAt
      ? Math.floor(row.expiresAt.getTime() / 1000)
      : null,
  };
}

/**
 * Revoke every OAuth token a user holds for a single client. Used when access
 * to an application is revoked so an existing refresh token cannot keep minting
 * access tokens.
 */
export async function revokeUserClientTokens(
  userId: string,
  clientId: string,
): Promise<void> {
  await db
    .update(oauthRefreshToken)
    .set({ revoked: new Date() })
    .where(
      and(
        eq(oauthRefreshToken.userId, userId),
        eq(oauthRefreshToken.clientId, clientId),
      ),
    );
  await db
    .delete(oauthAccessToken)
    .where(
      and(
        eq(oauthAccessToken.userId, userId),
        eq(oauthAccessToken.clientId, clientId),
      ),
    );
}

/** Revoke every refresh token a user holds, leaving access-token rows alone. */
export async function revokeUserRefreshTokens(userId: string): Promise<void> {
  await db
    .update(oauthRefreshToken)
    .set({ revoked: new Date() })
    .where(eq(oauthRefreshToken.userId, userId));
}

/** Delete every access-token row a user holds. */
export async function deleteUserAccessTokens(userId: string): Promise<void> {
  await db.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId));
}

/**
 * Revoke every refresh token except the current session's, including offline
 * tokens whose session was removed by an earlier sign-out. Used by "sign out
 * other devices" so a token minted on another device cannot keep refreshing.
 */
export async function revokeOtherUserRefreshTokens(
  userId: string,
  currentSessionId: string,
): Promise<void> {
  await db
    .update(oauthRefreshToken)
    .set({ revoked: new Date() })
    .where(
      and(
        eq(oauthRefreshToken.userId, userId),
        or(
          isNull(oauthRefreshToken.sessionId),
          ne(oauthRefreshToken.sessionId, currentSessionId),
        ),
      ),
    );
}

/** Revoke every token issued to a client (secret rotation, app deletion). */
export async function revokeClientTokens(clientId: string): Promise<void> {
  await db
    .update(oauthRefreshToken)
    .set({ revoked: new Date() })
    .where(eq(oauthRefreshToken.clientId, clientId));
  await db
    .delete(oauthAccessToken)
    .where(eq(oauthAccessToken.clientId, clientId));
}
