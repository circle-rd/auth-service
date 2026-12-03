import {
  and,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  lt,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { db } from "../../db/index.js";
import { user } from "../../db/auth-schema.js";
import { walletAccounts, walletTransactions } from "../../db/schema.js";
import type {
  AdminWalletStats,
  UserSpendStats,
  WalletBreakdownEntry,
  WalletDailyPoint,
  WalletKindEntry,
  WalletListFilter,
  WalletListItem,
  WalletModelEntry,
  WalletOriginEntry,
  WalletSessionUsage,
  WalletSpendDay,
  WalletTopConsumer,
} from "./types.js";

// Aggregates use `sql` templates because `date_trunc` and conditional sums are
// not exposed by the typed builder; every value is bound, never concatenated.

const TOP_CONSUMERS = 5;
const BREAKDOWN_LIMIT = 8;

function startOfWindow(days: number): Date {
  const since = new Date();
  since.setUTCDate(since.getUTCDate() - (days - 1));
  since.setUTCHours(0, 0, 0, 0);
  return since;
}

/** Zero-filled daily series, so a chart needs no interpolation. */
function denseSeries(
  rows: { day: string; amount: string; count: number }[],
  days: number,
): WalletDailyPoint[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const out: WalletDailyPoint[] = [];
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    const date = d.toISOString().slice(0, 10);
    const row = byDay.get(date);
    out.push({ date, amount: row?.amount ?? "0", count: row?.count ?? 0 });
  }
  return out;
}

function sumAmounts(series: { amount: string; count: number }[]): {
  total: string;
  count: number;
} {
  return {
    total: series.reduce((sum, p) => sum + BigInt(p.amount), 0n).toString(),
    count: series.reduce((sum, p) => sum + p.count, 0),
  };
}

/** Rows of the given ledger type, optionally limited to one account. */
function ledgerFilter(
  type: "usage" | "topup",
  since: Date,
  accountId?: string,
): SQL {
  return sql`t.type = ${type}
    AND t.created_at >= ${since.toISOString()}::timestamptz
    ${accountId ? sql`AND t.account_id = ${accountId}::uuid` : sql``}`;
}

async function dailySeries(
  type: "usage" | "topup",
  days: number,
  accountId?: string,
): Promise<WalletDailyPoint[]> {
  const sign = type === "usage" ? sql`-SUM(t.amount)` : sql`SUM(t.amount)`;
  const rows = (await db.execute(
    sql`SELECT to_char(date_trunc('day', t.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
               (${sign})::text AS amount,
               COUNT(*)::int AS count
        FROM wallet_transactions t
        WHERE ${ledgerFilter(type, startOfWindow(days), accountId)}
        GROUP BY day`,
  )) as unknown as { day: string; amount: string; count: number }[];
  return denseSeries(rows, days);
}

/** Spend recorded but never deducted: usage on unlimited accounts (`delta = 0`). */
async function notBilledTotal(
  days: number,
  accountId?: string,
): Promise<string> {
  const rows = (await db.execute(
    sql`SELECT COALESCE(-SUM(t.amount), 0)::text AS total
        FROM wallet_transactions t
        WHERE ${ledgerFilter("usage", startOfWindow(days), accountId)}
          AND t.delta = 0`,
  )) as unknown as { total: string }[];
  return rows[0]!.total;
}

async function byApplication(
  days: number,
  accountId?: string,
): Promise<WalletBreakdownEntry[]> {
  const rows = (await db.execute(
    sql`SELECT t.application_id AS "applicationId",
               COALESCE(a.name, t.metadata->>'applicationSlug') AS name,
               COALESCE(a.slug, t.metadata->>'applicationSlug') AS slug,
               (-SUM(t.amount))::text AS amount,
               COUNT(*)::int AS count
        FROM wallet_transactions t
        LEFT JOIN applications a ON a.id = t.application_id
        WHERE ${ledgerFilter("usage", startOfWindow(days), accountId)}
        GROUP BY t.application_id, a.name, a.slug, t.metadata->>'applicationSlug'
        ORDER BY SUM(t.amount) ASC
        LIMIT ${BREAKDOWN_LIMIT}`,
  )) as unknown as WalletBreakdownEntry[];
  return rows;
}

async function byOrigin(
  days: number,
  accountId?: string,
): Promise<WalletOriginEntry[]> {
  return (await db.execute(
    sql`SELECT COALESCE(t.metadata->>'origin', 'application') AS origin,
               t.application_id AS "applicationId",
               COALESCE(a.name, t.metadata->>'applicationSlug') AS name,
               COALESCE(a.slug, t.metadata->>'applicationSlug') AS slug,
               (-SUM(t.amount))::text AS amount,
               COUNT(*)::int AS count
        FROM wallet_transactions t
        LEFT JOIN applications a ON a.id = t.application_id
        WHERE ${ledgerFilter("usage", startOfWindow(days), accountId)}
        GROUP BY origin, t.application_id, a.name, a.slug, t.metadata->>'applicationSlug'
        ORDER BY SUM(t.amount) ASC`,
  )) as unknown as WalletOriginEntry[];
}

async function byKind(
  days: number,
  accountId?: string,
): Promise<WalletKindEntry[]> {
  return (await db.execute(
    sql`SELECT COALESCE(t.metadata->>'kind', 'other') AS kind,
               (-SUM(t.amount))::text AS amount,
               COUNT(*)::int AS count
        FROM wallet_transactions t
        WHERE ${ledgerFilter("usage", startOfWindow(days), accountId)}
        GROUP BY kind
        ORDER BY SUM(t.amount) ASC`,
  )) as unknown as WalletKindEntry[];
}

/** `YYYY-MM-DD` keys for the last `days` days (UTC), oldest first. */
function dayKeys(days: number): string[] {
  const out: string[] = [];
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

function groupBy<T, K>(rows: T[], key: (row: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = out.get(k);
    if (list) list.push(row);
    else out.set(k, [row]);
  }
  return out;
}

/**
 * Token quantity of a usage row, summed. The value is user-space JSON, so a
 * malformed or missing one counts as zero rather than failing the whole report.
 */
function tokenSum(field: string): SQL {
  return sql`COALESCE(SUM(
    CASE WHEN (t.metadata->>${field}) ~ '^[0-9]+$'
      THEN (t.metadata->>${field})::bigint ELSE 0 END), 0)::int`;
}

// A usage row with no model is an MCP tool call, or (rarely) an LLM call the
// gateway did not name; both are grouped under a readable label.
const MODEL_KEY = sql`COALESCE(NULLIF(t.metadata->>'model', ''),
  CASE WHEN t.metadata->>'kind' = 'mcp' THEN 'mcp' ELSE 'other' END)`;

async function byModel(
  days: number,
  accountId?: string,
): Promise<WalletModelEntry[]> {
  return (await db.execute(
    sql`SELECT ${MODEL_KEY} AS model,
               (-SUM(t.amount))::text AS amount,
               COUNT(*)::int AS count,
               ${tokenSum("promptTokens")} AS "promptTokens",
               ${tokenSum("completionTokens")} AS "completionTokens",
               ${tokenSum("totalTokens")} AS "totalTokens"
        FROM wallet_transactions t
        WHERE ${ledgerFilter("usage", startOfWindow(days), accountId)}
        GROUP BY model
        ORDER BY SUM(t.amount) ASC`,
  )) as unknown as WalletModelEntry[];
}

async function dailyByApplication(
  days: number,
  accountId?: string,
): Promise<(WalletBreakdownEntry & { day: string })[]> {
  return (await db.execute(
    sql`SELECT to_char(date_trunc('day', t.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
               t.application_id AS "applicationId",
               COALESCE(a.name, t.metadata->>'applicationSlug') AS name,
               COALESCE(a.slug, t.metadata->>'applicationSlug') AS slug,
               (-SUM(t.amount))::text AS amount,
               COUNT(*)::int AS count
        FROM wallet_transactions t
        LEFT JOIN applications a ON a.id = t.application_id
        WHERE ${ledgerFilter("usage", startOfWindow(days), accountId)}
        GROUP BY day, t.application_id, a.name, a.slug, t.metadata->>'applicationSlug'
        ORDER BY day, SUM(t.amount) ASC`,
  )) as unknown as (WalletBreakdownEntry & { day: string })[];
}

async function dailyByOrigin(
  days: number,
  accountId?: string,
): Promise<(WalletOriginEntry & { day: string })[]> {
  return (await db.execute(
    sql`SELECT to_char(date_trunc('day', t.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
               COALESCE(t.metadata->>'origin', 'application') AS origin,
               t.application_id AS "applicationId",
               COALESCE(a.name, t.metadata->>'applicationSlug') AS name,
               COALESCE(a.slug, t.metadata->>'applicationSlug') AS slug,
               (-SUM(t.amount))::text AS amount,
               COUNT(*)::int AS count
        FROM wallet_transactions t
        LEFT JOIN applications a ON a.id = t.application_id
        WHERE ${ledgerFilter("usage", startOfWindow(days), accountId)}
        GROUP BY day, origin, t.application_id, a.name, a.slug, t.metadata->>'applicationSlug'
        ORDER BY day, SUM(t.amount) ASC`,
  )) as unknown as (WalletOriginEntry & { day: string })[];
}

async function dailyByModel(
  days: number,
  accountId?: string,
): Promise<(WalletModelEntry & { day: string })[]> {
  return (await db.execute(
    sql`SELECT to_char(date_trunc('day', t.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
               ${MODEL_KEY} AS model,
               (-SUM(t.amount))::text AS amount,
               COUNT(*)::int AS count,
               ${tokenSum("promptTokens")} AS "promptTokens",
               ${tokenSum("completionTokens")} AS "completionTokens",
               ${tokenSum("totalTokens")} AS "totalTokens"
        FROM wallet_transactions t
        WHERE ${ledgerFilter("usage", startOfWindow(days), accountId)}
        GROUP BY day, model
        ORDER BY day, SUM(t.amount) ASC`,
  )) as unknown as (WalletModelEntry & { day: string })[];
}

/** Per-day spend, each day split by application and by model (zero-filled). */
async function daily(
  days: number,
  accountId?: string,
): Promise<WalletSpendDay[]> {
  const [appRows, originRows, modelRows] = await Promise.all([
    dailyByApplication(days, accountId),
    dailyByOrigin(days, accountId),
    dailyByModel(days, accountId),
  ]);
  const appsByDay = groupBy(appRows, (r) => r.day);
  const originsByDay = groupBy(originRows, (r) => r.day);
  const modelsByDay = groupBy(modelRows, (r) => r.day);
  return dayKeys(days).map((date) => {
    const apps = (appsByDay.get(date) ?? []).map(
      ({ day: _day, ...entry }) => entry,
    );
    const origins = (originsByDay.get(date) ?? []).map(
      ({ day: _day, ...entry }) => entry,
    );
    const models = (modelsByDay.get(date) ?? []).map(
      ({ day: _day, ...entry }) => entry,
    );
    return {
      date,
      amount: apps.reduce((sum, a) => sum + BigInt(a.amount), 0n).toString(),
      count: apps.reduce((sum, a) => sum + a.count, 0),
      byApplication: apps,
      byOrigin: origins,
      byModel: models,
    };
  });
}

/** What one wallet spent over the last `days` days (UTC). */
export async function getUserSpendStats(
  accountId: string,
  days: number,
): Promise<UserSpendStats> {
  const [series, applications, origins, kinds, notBilled, models, dayRows] =
    await Promise.all([
      dailySeries("usage", days, accountId),
      byApplication(days, accountId),
      byOrigin(days, accountId),
      byKind(days, accountId),
      notBilledTotal(days, accountId),
      byModel(days, accountId),
      daily(days, accountId),
    ]);
  const { total, count } = sumAmounts(series);
  return {
    days,
    total,
    notBilled,
    calls: count,
    series,
    byApplication: applications,
    byOrigin: origins,
    byKind: kinds,
    byModel: models,
    daily: dayRows,
  };
}

/**
 * What one chat session spent, for the user it belongs to. A caller that is an
 * application (a bearer token) is bound to its own `application_slug`, so two
 * applications that happen to pick the same session id cannot read each other.
 */
export async function getSessionUsage(input: {
  accountId: string;
  sessionId: string;
  applicationSlug?: string;
  days: number;
}): Promise<WalletSessionUsage> {
  const since = startOfWindow(input.days).toISOString();
  const filter = sql`t.type = 'usage'
    AND t.created_at >= ${since}::timestamptz
    AND t.account_id = ${input.accountId}::uuid
    AND t.metadata->>'sessionId' = ${input.sessionId}
    ${input.applicationSlug ? sql`AND t.metadata->>'applicationSlug' = ${input.applicationSlug}` : sql``}`;
  const [totalsRows, notBilledRows, modelRows] = await Promise.all([
    db.execute(
      sql`SELECT COALESCE(-SUM(t.amount), 0)::text AS total, COUNT(*)::int AS calls
          FROM wallet_transactions t
          WHERE ${filter}`,
    ),
    db.execute(
      sql`SELECT COALESCE(-SUM(t.amount), 0)::text AS total
          FROM wallet_transactions t
          WHERE ${filter} AND t.delta = 0`,
    ),
    db.execute(
      sql`SELECT ${MODEL_KEY} AS model,
                 (-SUM(t.amount))::text AS amount,
                 COUNT(*)::int AS count,
                 ${tokenSum("promptTokens")} AS "promptTokens",
                 ${tokenSum("completionTokens")} AS "completionTokens",
                 ${tokenSum("totalTokens")} AS "totalTokens"
          FROM wallet_transactions t
          WHERE ${filter}
          GROUP BY model
          ORDER BY SUM(t.amount) ASC`,
    ),
  ]);
  const totals = (
    totalsRows as unknown as { total: string; calls: number }[]
  )[0]!;
  const notBilled = (notBilledRows as unknown as { total: string }[])[0]!.total;
  return {
    sessionId: input.sessionId,
    applicationSlug: input.applicationSlug ?? null,
    days: input.days,
    total: totals.total,
    notBilled,
    calls: totals.calls,
    byModel: modelRows as unknown as WalletModelEntry[],
  };
}

/** Platform-wide wallet figures for the admin dashboard. */
export async function getAdminWalletStats(
  days: number,
): Promise<AdminWalletStats> {
  const [
    totalsRows,
    spendSeries,
    topUpSeries,
    topRows,
    applications,
    kinds,
    models,
    notBilled,
  ] = await Promise.all([
    db.execute(
      sql`SELECT COUNT(*)::int AS accounts,
                   COUNT(*) FILTER (WHERE balance < 0)::int AS "accountsInDebt",
                   COUNT(*) FILTER (WHERE is_unlimited)::int AS "unlimitedAccounts",
                   COALESCE(SUM(balance) FILTER (WHERE balance > 0 AND NOT is_unlimited), 0)::text AS "outstandingCredit",
                   COALESCE(-SUM(balance) FILTER (WHERE balance < 0), 0)::text AS "outstandingDebt"
            FROM wallet_accounts`,
    ),
    dailySeries("usage", days),
    dailySeries("topup", days),
    db.execute(
      sql`SELECT a.owner_type AS "ownerType", a.owner_id AS "ownerId",
                   u.name AS name, u.email AS email,
                   (-SUM(t.amount))::text AS amount, COUNT(*)::int AS count
            FROM wallet_transactions t
            JOIN wallet_accounts a ON a.id = t.account_id
            LEFT JOIN "user" u ON a.owner_type = 'user' AND u.id = a.owner_id
            WHERE ${ledgerFilter("usage", startOfWindow(days))}
            GROUP BY a.owner_type, a.owner_id, u.name, u.email
            ORDER BY SUM(t.amount) ASC
            LIMIT ${TOP_CONSUMERS}`,
    ),
    byApplication(days),
    byKind(days),
    byModel(days),
    notBilledTotal(days),
  ]);

  const spend = sumAmounts(spendSeries);
  const topUps = sumAmounts(topUpSeries);
  return {
    days,
    totals: (totalsRows as unknown as AdminWalletStats["totals"][])[0]!,
    spend: {
      total: spend.total,
      notBilled,
      calls: spend.count,
      series: spendSeries,
    },
    topUps: { total: topUps.total, count: topUps.count, series: topUpSeries },
    topConsumers: topRows as unknown as WalletTopConsumer[],
    byApplication: applications,
    byKind: kinds,
    byModel: models,
  };
}

export interface ListWalletsInput {
  page: number;
  limit: number;
  search?: string;
  filter: WalletListFilter;
}

/** LIKE wildcards typed by an administrator are searched for literally. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export async function listWalletAccounts(
  input: ListWalletsInput,
): Promise<{ wallets: WalletListItem[]; total: number }> {
  const conditions: (SQL | undefined)[] = [];
  if (input.filter === "debt") conditions.push(lt(walletAccounts.balance, 0n));
  if (input.filter === "credit") {
    conditions.push(
      and(
        gte(walletAccounts.balance, 1n),
        eq(walletAccounts.isUnlimited, false),
      ),
    );
  }
  if (input.filter === "unlimited")
    conditions.push(eq(walletAccounts.isUnlimited, true));
  if (input.search) {
    const pattern = `%${escapeLike(input.search)}%`;
    conditions.push(
      or(
        ilike(user.email, pattern),
        ilike(user.name, pattern),
        ilike(walletAccounts.ownerId, pattern),
      ),
    );
  }
  const where = and(...conditions);

  const [rows, [count]] = await Promise.all([
    db
      .select({
        id: walletAccounts.id,
        ownerType: walletAccounts.ownerType,
        ownerId: walletAccounts.ownerId,
        name: user.name,
        email: user.email,
        balance: walletAccounts.balance,
        isUnlimited: walletAccounts.isUnlimited,
        updatedAt: walletAccounts.updatedAt,
      })
      .from(walletAccounts)
      .leftJoin(
        user,
        and(
          eq(walletAccounts.ownerType, "user"),
          eq(user.id, walletAccounts.ownerId),
        ),
      )
      .where(where)
      .orderBy(
        input.filter === "debt"
          ? walletAccounts.balance
          : desc(walletAccounts.updatedAt),
      )
      .limit(input.limit)
      .offset((input.page - 1) * input.limit),
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(walletAccounts)
      .leftJoin(
        user,
        and(
          eq(walletAccounts.ownerType, "user"),
          eq(user.id, walletAccounts.ownerId),
        ),
      )
      .where(where),
  ]);

  const spent = new Map<string, string>();
  if (rows.length > 0) {
    const spentRows = await db
      .select({
        accountId: walletTransactions.accountId,
        amount: sql<string>`(-sum(${walletTransactions.amount}))::text`,
      })
      .from(walletTransactions)
      .where(
        and(
          eq(walletTransactions.type, "usage"),
          gte(walletTransactions.createdAt, startOfWindow(30)),
          inArray(
            walletTransactions.accountId,
            rows.map((r) => r.id),
          ),
        ),
      )
      .groupBy(walletTransactions.accountId);
    for (const r of spentRows) spent.set(r.accountId, r.amount);
  }

  return {
    total: count?.total ?? 0,
    wallets: rows.map((r) => ({
      id: r.id,
      ownerType: r.ownerType,
      ownerId: r.ownerId,
      name: r.name,
      email: r.email,
      balance: r.balance.toString(),
      isUnlimited: r.isUnlimited,
      canSpend: r.isUnlimited || r.balance > 0n,
      spent30d: spent.get(r.id) ?? "0",
      updatedAt: r.updatedAt.toISOString(),
    })),
  };
}
