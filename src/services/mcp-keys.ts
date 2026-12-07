import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { developerMcpKeys } from "../db/mcp-key-schema.js";
import { ERR } from "../errors.js";
import type { DbExecutor } from "./credential-user.js";
import { hashOpaqueToken } from "./oauth-tokens.js";
import { isAccountActive } from "./resources/identity-facts.js";

export const MCP_KEY_PREFIX = "cmk_";
export const MCP_KEY_RE = /^cmk_[A-Za-z0-9_-]{43}$/;

/** Lifetimes an owner may choose; `never` stores no expiry. */
export const MCP_KEY_LIFETIMES = ["30d", "90d", "365d", "never"] as const;
export type McpKeyLifetime = (typeof MCP_KEY_LIFETIMES)[number];

const MCP_KEY_LIFETIME_DAYS: Record<McpKeyLifetime, number | null> = {
  "30d": 30,
  "90d": 90,
  "365d": 365,
  never: null,
};

const DAY_MS = 24 * 60 * 60 * 1000;
const LAST_USED_WRITE_INTERVAL_MS = 5 * 60 * 1000;

export interface McpKeySummary {
  maskedKey: string;
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
}

export type McpKeyState =
  { state: "none" } | ({ state: "active" } & McpKeySummary);

export interface IssuedMcpKey {
  key: string;
  replaced: boolean;
  summary: McpKeySummary;
}

export type ResolvedMcpKey =
  { ok: true; keyId: string; userId: string } | { ok: false };

export function generateMcpKey(): string {
  return `${MCP_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function hashMcpKey(key: string): string {
  return hashOpaqueToken(key);
}

/** Prefix and the first six secret characters, then the last four. */
export function maskMcpKey(key: string): string {
  return `${key.slice(0, 10)}…${key.slice(-4)}`;
}

export function expiresAtFor(lifetime: McpKeyLifetime, now: Date): Date | null {
  const days = MCP_KEY_LIFETIME_DAYS[lifetime];
  return days === null ? null : new Date(now.getTime() + days * DAY_MS);
}

function summaryOf(row: {
  maskedKey: string;
  createdAt: Date;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
}): McpKeySummary {
  return {
    maskedKey: row.maskedKey,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
  };
}

export async function getMcpKey(userId: string): Promise<McpKeyState> {
  const [row] = await db
    .select({
      maskedKey: developerMcpKeys.maskedKey,
      createdAt: developerMcpKeys.createdAt,
      expiresAt: developerMcpKeys.expiresAt,
      lastUsedAt: developerMcpKeys.lastUsedAt,
    })
    .from(developerMcpKeys)
    .where(eq(developerMcpKeys.userId, userId))
    .limit(1);
  return row ? { state: "active", ...summaryOf(row) } : { state: "none" };
}

/**
 * Create the account's key, or replace the existing one: the previous hash is
 * overwritten in the same statement, so the old key stops working at once.
 */
export async function issueMcpKey(
  exec: DbExecutor,
  input: { userId: string; lifetime: McpKeyLifetime; now: Date },
): Promise<IssuedMcpKey> {
  const [existing] = await exec
    .select({ id: developerMcpKeys.id })
    .from(developerMcpKeys)
    .where(eq(developerMcpKeys.userId, input.userId))
    .limit(1);

  const key = generateMcpKey();
  const [row] = await exec
    .insert(developerMcpKeys)
    .values({
      userId: input.userId,
      keyHash: hashMcpKey(key),
      maskedKey: maskMcpKey(key),
      expiresAt: expiresAtFor(input.lifetime, input.now),
      lastUsedAt: null,
      createdAt: input.now,
      updatedAt: input.now,
    })
    .onConflictDoUpdate({
      target: developerMcpKeys.userId,
      set: {
        keyHash: hashMcpKey(key),
        maskedKey: maskMcpKey(key),
        expiresAt: expiresAtFor(input.lifetime, input.now),
        lastUsedAt: null,
        createdAt: input.now,
        updatedAt: input.now,
      },
    })
    .returning({
      maskedKey: developerMcpKeys.maskedKey,
      createdAt: developerMcpKeys.createdAt,
      expiresAt: developerMcpKeys.expiresAt,
      lastUsedAt: developerMcpKeys.lastUsedAt,
    });
  if (!row) throw ERR.SRV_001("Could not store the MCP key");
  return { key, replaced: existing !== undefined, summary: summaryOf(row) };
}

export async function revokeMcpKey(
  exec: DbExecutor,
  userId: string,
): Promise<void> {
  const deleted = await exec
    .delete(developerMcpKeys)
    .where(eq(developerMcpKeys.userId, userId))
    .returning({ id: developerMcpKeys.id });
  if (deleted.length === 0) throw ERR.MCP_002();
}

/**
 * Resolve a presented key to its owner. The owner's account must still be
 * active; the developer role is checked by the caller, which treats OAuth
 * tokens and keys alike.
 */
export async function resolveMcpKey(
  key: string,
  now: Date,
): Promise<ResolvedMcpKey> {
  if (!MCP_KEY_RE.test(key)) return { ok: false };

  const [row] = await db
    .select({
      id: developerMcpKeys.id,
      userId: developerMcpKeys.userId,
      expiresAt: developerMcpKeys.expiresAt,
      lastUsedAt: developerMcpKeys.lastUsedAt,
    })
    .from(developerMcpKeys)
    .where(eq(developerMcpKeys.keyHash, hashMcpKey(key)))
    .limit(1);
  if (!row) return { ok: false };
  if (row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime()) {
    return { ok: false };
  }
  if (!(await isAccountActive(row.userId, now))) return { ok: false };

  if (
    row.lastUsedAt === null ||
    now.getTime() - row.lastUsedAt.getTime() >= LAST_USED_WRITE_INTERVAL_MS
  ) {
    await db
      .update(developerMcpKeys)
      .set({ lastUsedAt: now })
      .where(eq(developerMcpKeys.id, row.id));
  }
  return { ok: true, keyId: row.id, userId: row.userId };
}
