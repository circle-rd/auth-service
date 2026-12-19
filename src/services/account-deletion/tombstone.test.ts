import { describe, expect, it } from "vitest";
import type { DbExecutor } from "../credential-user.js";
import {
  resourceAccessEvents,
  resourceUsageRecords,
} from "../../db/resource-schema.js";
import { pseudonymizeUserReferences, TOMBSTONE_PREFIX } from "./tombstone.js";

interface UpdateCall {
  table: unknown;
  values: Record<string, unknown>;
  where: unknown;
}

function sqlTokens(value: unknown): unknown[] {
  if (typeof value !== "object" || value === null) return [value];
  if (Array.isArray(value)) return value.flatMap(sqlTokens);
  if ("queryChunks" in value && Array.isArray(value.queryChunks)) {
    return value.queryChunks.flatMap(sqlTokens);
  }
  if ("value" in value) return sqlTokens(value.value);
  if ("name" in value && typeof value.name === "string") return [value.name];
  return [];
}

describe("pseudonymizeUserReferences", () => {
  it("pseudonymizes the owner of the user's own resource rows", async () => {
    const updates: UpdateCall[] = [];
    const tx = {
      update: (table: unknown) => ({
        set: (values: Record<string, unknown>) => ({
          where: (condition: unknown) => {
            updates.push({ table, values, where: condition });
            return Promise.resolve();
          },
        }),
      }),
    } as unknown as DbExecutor;
    const tombstone = `${TOMBSTONE_PREFIX}tombstone`;

    await pseudonymizeUserReferences(tx, "user-1", tombstone);

    for (const [table, column] of [
      [resourceUsageRecords, "owner_id"],
      [resourceAccessEvents, "owner_id"],
    ] as const) {
      const ownerUpdate = updates.find(
        (update) =>
          update.table === table && update.values.ownerId === tombstone,
      );
      expect(ownerUpdate, `${column} update missing`).toBeDefined();
      expect(sqlTokens(ownerUpdate?.where)).toEqual(
        expect.arrayContaining(["owner_type", "user", column, "user-1"]),
      );
    }
  });
});
