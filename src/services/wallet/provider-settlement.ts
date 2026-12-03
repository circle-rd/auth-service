import { and, eq, gte, lt, sql } from "drizzle-orm";
import { db } from "../../db/index.js";
import { user } from "../../db/auth-schema.js";
import { resourceUsageRecords } from "../../db/resource-schema.js";
import { walletAccounts, walletTransactions } from "../../db/schema.js";
import { ERR } from "../../errors.js";
import { logger } from "../../logger.js";
import { getOrCreateWalletAccount } from "./accounts.js";
import { creditWallet, debitWallet } from "./ledger.js";
import { providerEarningsMicroEur } from "./pricing.js";
import { getUsdPricing } from "./pricing-settings.js";

const MONTH_PATTERN = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
const MICRO_PER_EUR = 1_000_000n;
const PAYOUT_THRESHOLD = 10n * MICRO_PER_EUR;
const RETAINED_AFTER_PAYOUT = MICRO_PER_EUR;
const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1_000;
const CLOSE_GRACE_MS = 24 * 60 * 60 * 1_000;

export interface ProviderSettlementResult {
  month: string;
  accounts: number;
  creditedMicroEur: string;
  paidOutMicroEur: string;
}

export function previousMonthKey(now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const previous = new Date(Date.UTC(year, month - 1, 1));
  return `${String(previous.getUTCFullYear())}-${String(previous.getUTCMonth() + 1).padStart(2, "0")}`;
}

function monthWindow(month: string): { start: Date; end: Date } {
  if (!MONTH_PATTERN.test(month)) {
    throw ERR.WAL_004("Settlement month must use YYYY-MM");
  }
  const [year, monthNumber] = month.split("-").map(Number);
  return {
    start: new Date(Date.UTC(year!, monthNumber! - 1, 1)),
    end: new Date(Date.UTC(year!, monthNumber!, 1)),
  };
}

/**
 * Credit one closed month of provider earnings to each provider wallet, then
 * prepare the payout that leaves the retained euro untouched.
 */
export async function settleProviderMonth(
  month: string,
  now: Date = new Date(),
): Promise<ProviderSettlementResult> {
  const { start, end } = monthWindow(month);
  if (end.getTime() > now.getTime()) {
    throw ERR.WAL_004("Settlement month is not closed");
  }
  const pricing = await getUsdPricing();
  const rows = await db
    .select({
      ownerId: resourceUsageRecords.ownerId,
      costUsd: sql<string>`COALESCE(SUM(${resourceUsageRecords.costUsd}), 0)::text`,
    })
    .from(resourceUsageRecords)
    .innerJoin(user, eq(user.id, resourceUsageRecords.ownerId))
    .where(
      and(
        eq(resourceUsageRecords.ownerType, "user"),
        gte(resourceUsageRecords.occurredAt, start),
        lt(resourceUsageRecords.occurredAt, end),
        sql`${resourceUsageRecords.costUsd} > 0`,
      ),
    )
    .groupBy(resourceUsageRecords.ownerId);

  let credited = 0n;
  let paidOut = 0n;
  let accounts = 0;
  for (const row of rows) {
    const amount = providerEarningsMicroEur(row.costUsd, pricing.usdToEurRate);
    if (amount === 0n) continue;
    const account = await getOrCreateWalletAccount("user", row.ownerId);
    const credit = await creditWallet({
      accountId: account.id,
      type: "grant",
      amount,
      idempotencyKey: `provider-earnings:${month}`,
      metadata: {
        source: "provider_earnings",
        month,
        costUsd: row.costUsd,
        usdToEurRate: pricing.usdToEurRate,
      },
    });
    credited += credit.replayed ? 0n : amount;
    const payout = await prepareProviderPayout(account.id, month);
    paidOut += payout;
    accounts += 1;
  }
  return {
    month,
    accounts,
    creditedMicroEur: credited.toString(),
    paidOutMicroEur: paidOut.toString(),
  };
}

/**
 * Prepare the monthly payout for one provider account. Only provider earnings,
 * never consumer top-ups, are cashable; the wallet balance caps the payout when
 * the provider already spent part of those earnings.
 */
export async function prepareProviderPayout(
  accountId: string,
  month: string,
): Promise<bigint> {
  const [account] = await db
    .select({ balance: walletAccounts.balance })
    .from(walletAccounts)
    .where(eq(walletAccounts.id, accountId))
    .limit(1);
  if (!account) throw ERR.WAL_001();

  const [totals] = await db
    .select({
      earnings: sql<string>`COALESCE(SUM(
        CASE WHEN ${walletTransactions.type} = 'grant'
          AND ${walletTransactions.metadata}->>'source' = 'provider_earnings'
        THEN ${walletTransactions.amount} ELSE 0 END
      ), 0)::text`,
      payouts: sql<string>`COALESCE(SUM(
        CASE WHEN ${walletTransactions.type} = 'adjust'
          AND ${walletTransactions.metadata}->>'source' = 'provider_payout'
        THEN -${walletTransactions.amount} ELSE 0 END
      ), 0)::text`,
    })
    .from(walletTransactions)
    .where(eq(walletTransactions.accountId, accountId));
  const earnings = BigInt(totals?.earnings ?? "0");
  const payouts = BigInt(totals?.payouts ?? "0");
  const available = earnings > payouts ? earnings - payouts : 0n;
  const cashable = available < account.balance ? available : account.balance;
  if (cashable <= PAYOUT_THRESHOLD) return 0n;

  const amount = cashable - RETAINED_AFTER_PAYOUT;
  if (amount <= 0n) return 0n;
  await debitWallet({
    accountId,
    type: "adjust",
    amount,
    idempotencyKey: `provider-payout:${month}`,
    metadata: {
      source: "provider_payout",
      month,
      retainedMicroEur: RETAINED_AFTER_PAYOUT.toString(),
      earningsMicroEur: earnings.toString(),
      previousPayoutsMicroEur: payouts.toString(),
      balanceBefore: account.balance.toString(),
    },
  });
  return amount;
}

/**
 * Settle the previous UTC month at startup and every six hours. The ledger
 * idempotency keys make every retry safe; a month missed while no process ran
 * is not backfilled.
 */
export function startProviderSettlementSweeper(): void {
  let running = false;
  const run = async (): Promise<void> => {
    if (running) return;
    const now = new Date();
    const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    if (now.getTime() < monthStart + CLOSE_GRACE_MS) return;
    running = true;
    try {
      await settleProviderMonth(previousMonthKey(now), now);
    } catch (error) {
      logger.error({ err: error }, "provider settlement failed");
    } finally {
      running = false;
    }
  };
  void run();
  setInterval(() => void run(), SWEEP_INTERVAL_MS).unref();
}
