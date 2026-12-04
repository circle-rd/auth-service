import { sql } from "drizzle-orm";
import { check, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { user } from "./auth-schema.js";

/**
 * One MCP access key per developer account. Only the SHA-256 hash of the key
 * is stored; the plaintext is returned once, at issuance, and never kept.
 */
export const developerMcpKeys = pgTable(
  "developer_mcp_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: "cascade" }),
    keyHash: text("key_hash").notNull().unique(),
    maskedKey: text("masked_key").notNull(),
    // null = the key never expires; the owner chooses the lifetime.
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    check("developer_mcp_keys_hash_check", sql`length(${t.keyHash}) = 43`),
    check(
      "developer_mcp_keys_masked_check",
      sql`length(${t.maskedKey}) BETWEEN 1 AND 64`,
    ),
  ],
);
