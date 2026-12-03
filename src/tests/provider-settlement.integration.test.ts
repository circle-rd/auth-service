import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { user } from "../db/auth-schema.js";
import { db } from "../db/index.js";
import { resourceUsageRecords } from "../db/resource-schema.js";
import { walletAccounts, walletTransactions } from "../db/schema.js";
import {
  findWalletAccount,
  settleProviderMonth,
} from "../services/wallet/index.js";
import { cleanDb } from "./helpers/db.js";

const OCTOBER = "2026-10";
const NOVEMBER = "2026-11";

async function seedUser(id: string): Promise<void> {
  await db.insert(user).values({
    id,
    name: id,
    email: `${id}@example.com`,
    emailVerified: true,
    role: "user",
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

async function usage(
  userId: string,
  costUsd: string,
  occurredAt: Date,
): Promise<void> {
  await db.insert(resourceUsageRecords).values({
    occurredAt,
    uri: `llm://${userId}/model`,
    scheme: "llm",
    ownerType: "user",
    ownerId: userId,
    clientId: "raiversed",
    requestId: randomUUID(),
    promptTokens: 100,
    completionTokens: 50,
    totalTokens: 150,
    costUsd,
    usageSource: "provider",
  });
}

async function balanceOf(userId: string): Promise<bigint> {
  const account = await findWalletAccount("user", userId);
  if (!account) throw new Error("wallet account missing");
  const [row] = await db
    .select({ balance: walletAccounts.balance })
    .from(walletAccounts)
    .where(eq(walletAccounts.id, account.id));
  return row!.balance;
}

async function ledgerOf(userId: string) {
  const account = await findWalletAccount("user", userId);
  if (!account) throw new Error("wallet account missing");
  return db
    .select()
    .from(walletTransactions)
    .where(eq(walletTransactions.accountId, account.id));
}

beforeEach(async () => {
  await cleanDb();
});

describe("provider settlement", () => {
  it("credits earnings and prepares a payout that keeps one euro", async () => {
    await seedUser("provider");
    await usage("provider", "20", new Date(Date.UTC(2026, 9, 15)));

    const result = await settleProviderMonth(OCTOBER, new Date("2026-11-01T00:00:00Z"));

    expect(result).toEqual({
      month: OCTOBER,
      accounts: 1,
      creditedMicroEur: "18000000",
      paidOutMicroEur: "17000000",
    });
    expect(await balanceOf("provider")).toBe(1_000_000n);
    const rows = await ledgerOf("provider");
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.type === "grant")?.metadata).toMatchObject({
      source: "provider_earnings",
      month: OCTOBER,
    });
    expect(rows.find((row) => row.type === "adjust")?.metadata).toMatchObject({
      source: "provider_payout",
      month: OCTOBER,
      retainedMicroEur: "1000000",
    });
  });

  it("is idempotent when the sweeper retries the same month", async () => {
    await seedUser("provider");
    await usage("provider", "20", new Date(Date.UTC(2026, 9, 15)));

    await settleProviderMonth(OCTOBER, new Date("2026-11-01T00:00:00Z"));
    const retry = await settleProviderMonth(
      OCTOBER,
      new Date("2026-11-02T00:00:00Z"),
    );

    expect(retry.creditedMicroEur).toBe("0");
    expect(retry.paidOutMicroEur).toBe("0");
    expect(await balanceOf("provider")).toBe(1_000_000n);
    expect(await ledgerOf("provider")).toHaveLength(2);
  });

  it("does not pay out below the ten-euro threshold", async () => {
    await seedUser("provider");
    await usage("provider", "5", new Date(Date.UTC(2026, 9, 15)));

    const result = await settleProviderMonth(OCTOBER, new Date("2026-11-01T00:00:00Z"));

    expect(result.creditedMicroEur).toBe("4500000");
    expect(result.paidOutMicroEur).toBe("0");
    expect(await balanceOf("provider")).toBe(4_500_000n);
  });

  it("pays out accumulated earnings once they cross the threshold", async () => {
    await seedUser("provider");
    await usage("provider", "6", new Date(Date.UTC(2026, 9, 15)));
    await usage("provider", "6", new Date(Date.UTC(2026, 10, 15)));

    await settleProviderMonth(OCTOBER, new Date("2026-11-01T00:00:00Z"));
    expect(await balanceOf("provider")).toBe(5_400_000n);

    const november = await settleProviderMonth(
      NOVEMBER,
      new Date("2026-12-01T00:00:00Z"),
    );
    expect(november.creditedMicroEur).toBe("5400000");
    expect(november.paidOutMicroEur).toBe("9800000");
    expect(await balanceOf("provider")).toBe(1_000_000n);
  });

  it("ignores usage whose provider account no longer exists", async () => {
    await usage("deleted-provider", "20", new Date(Date.UTC(2026, 9, 15)));

    const result = await settleProviderMonth(OCTOBER, new Date("2026-11-01T00:00:00Z"));

    expect(result).toEqual({
      month: OCTOBER,
      accounts: 0,
      creditedMicroEur: "0",
      paidOutMicroEur: "0",
    });
  });

  it("rejects an open month", async () => {
    await expect(
      settleProviderMonth("2026-11", new Date("2026-11-15T00:00:00Z")),
    ).rejects.toMatchObject({ code: "WAL_004" });
  });
});
