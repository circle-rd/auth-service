import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { userAccountRoutes } from "../routes/user-account.js";
import { createTestApp } from "./helpers/app.js";
import { db } from "../db/index.js";
import {
  account,
  member,
  organization,
  session as sessionTable,
  user as userTable,
} from "../db/auth-schema.js";
import {
  billingCustomers,
  stripeInvoices,
  userApplications,
  walletAccounts,
  walletTransactions,
} from "../db/schema.js";
import { auth } from "../auth.js";
import { cleanDb } from "./helpers/db.js";
import { makeUserSession } from "./helpers/auth.js";
import { publishEvent } from "../services/event-bus.js";
import { getOrCreateWalletAccount } from "../services/wallet/accounts.js";
import { creditWallet } from "../services/wallet/ledger.js";
import { isDeletedStripeCustomer } from "../services/account-deletion/stripe.js";
import { TOMBSTONE_PREFIX } from "../services/account-deletion/tombstone.js";
import type * as EventBusModule from "../services/event-bus.js";

const { stripeHolder, stripeClient, calls } = vi.hoisted(() => {
  const calls = {
    subscriptionUpdates: [] as [string, unknown][],
    detached: [] as string[],
    customerUpdates: [] as [string, unknown][],
  };
  const stripeClient = {
    subscriptions: {
      list: vi.fn(async () => ({
        data: [{ id: "sub_1", status: "active", cancel_at_period_end: false }],
      })),
      update: vi.fn(async (id: string, params: unknown) => {
        calls.subscriptionUpdates.push([id, params]);
        return { id };
      }),
    },
    paymentMethods: {
      list: vi.fn(async () => ({ data: [{ id: "pm_1" }] })),
      detach: vi.fn(async (id: string) => {
        calls.detached.push(id);
        return { id };
      }),
    },
    customers: {
      update: vi.fn(async (id: string, params: unknown) => {
        calls.customerUpdates.push([id, params]);
        return { id };
      }),
    },
  };
  return {
    stripeHolder: { stripe: stripeClient as unknown as Stripe | null },
    stripeClient,
    calls,
  };
});

vi.mock("../services/stripe.js", () => ({
  get stripe() {
    return stripeHolder.stripe;
  },
  isStripeConfigured: () => stripeHolder.stripe !== null,
}));

vi.mock("../services/event-bus.js", async (importOriginal) => {
  const actual = await importOriginal<typeof EventBusModule>();
  return { ...actual, publishEvent: vi.fn() };
});

const BASE = "/api/user/account/delete";
const PASSWORD = "correct-horse-battery-staple";
const app = createTestApp();

beforeAll(async () => {
  await app.register(userAccountRoutes, { prefix: "/api/user/account" });
  await app.ready();
});

afterAll(() => app.close());

beforeEach(async () => {
  await cleanDb();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  calls.subscriptionUpdates.length = 0;
  calls.detached.length = 0;
  calls.customerUpdates.length = 0;
  stripeHolder.stripe = stripeClient as unknown as Stripe;
});

type SessionLike =
  ReturnType<typeof auth.api.getSession> extends Promise<infer T> ? T : never;

function asUser(id: string, createdAt?: Date) {
  const session = makeUserSession(id) as unknown as {
    session: { createdAt: Date };
  };
  if (createdAt) session.session.createdAt = createdAt;
  vi.spyOn(auth.api, "getSession").mockResolvedValue(
    session as unknown as SessionLike,
  );
}

async function seedUser(
  id: string,
  options: { password?: boolean; role?: string; twoFactorEnabled?: boolean } = {},
): Promise<void> {
  await db.insert(userTable).values({
    id,
    name: id,
    email: `${id}@example.com`,
    emailVerified: true,
    role: options.role ?? "user",
    twoFactorEnabled: options.twoFactorEnabled ?? false,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  if (options.password) {
    await db.insert(account).values({
      id: `acc-${id}`,
      accountId: id,
      providerId: "credential",
      userId: id,
      password: await hashPassword(PASSWORD),
    });
  }
}

async function post(body: unknown) {
  return app.inject({ method: "POST", url: BASE, payload: body as object });
}

describe("POST /api/user/account/delete — re-authentication", () => {
  it("→ 401 without a session", async () => {
    vi.spyOn(auth.api, "getSession").mockResolvedValue(null);
    const res = await post({ password: PASSWORD });
    expect(res.statusCode).toBe(401);
  });

  it("→ 403 AUTH_017 when the password is missing or wrong", async () => {
    await seedUser("del-user", { password: true });
    asUser("del-user");
    const missing = await post({});
    const wrong = await post({ password: "not-the-password" });
    for (const res of [missing, wrong]) {
      expect(res.statusCode).toBe(403);
      expect(res.json().error.code).toBe("AUTH_017");
    }
    expect(await db.select().from(userTable)).toHaveLength(1);
  });

  it("→ 403 AUTH_018 when two-factor is enabled and no code is sent", async () => {
    await seedUser("del-user", { password: true, twoFactorEnabled: true });
    asUser("del-user");
    const res = await post({ password: PASSWORD });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("AUTH_018");
  });

  it("→ 403 AUTH_018 when the TOTP code is rejected", async () => {
    await seedUser("del-user", { password: true, twoFactorEnabled: true });
    asUser("del-user");
    vi.spyOn(auth.api, "verifyTOTP").mockRejectedValue(new Error("invalid"));
    const res = await post({ password: PASSWORD, totpCode: "000000" });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("AUTH_018");
  });

  it("→ 403 AUTH_019 for a passwordless account whose sign-in is stale", async () => {
    await seedUser("del-user");
    asUser("del-user", new Date(Date.now() - 60 * 60_000));
    const res = await post({});
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("AUTH_019");
  });

  it("→ 400 USR_003 on a malformed TOTP code", async () => {
    await seedUser("del-user", { password: true });
    asUser("del-user");
    const res = await post({ password: PASSWORD, totpCode: "12" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("USR_003");
  });
});

describe("POST /api/user/account/delete — deletion", () => {
  it("removes the person and keeps the accounting records under a tombstone", async () => {
    await seedUser("del-user", { password: true });
    await seedUser("other-user");
    asUser("del-user");
    await db.insert(sessionTable).values({
      id: "sess-del",
      token: "tok-del",
      userId: "del-user",
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    await db.insert(billingCustomers).values({
      ownerType: "user",
      ownerId: "del-user",
      stripeCustomerId: "cus_del",
    });
    await db.insert(stripeInvoices).values({
      stripeInvoiceId: "in_1",
      userId: "del-user",
      status: "paid",
      currency: "eur",
      amountDue: 1000,
      amountPaid: 1000,
      amountRemaining: 0,
      stripeCreatedAt: new Date(),
      lastEventAt: new Date(),
    });
    const wallet = await getOrCreateWalletAccount("user", "del-user");
    await creditWallet({
      accountId: wallet.id,
      type: "topup",
      amount: 5_000_000n,
      idempotencyKey: "test:topup:1",
      metadata: { source: "test" },
    });

    const res = await post({ password: PASSWORD });

    expect(res.statusCode).toBe(204);
    expect(await db.select().from(userTable).where(eq(userTable.id, "del-user"))).toEqual([]);
    expect(await db.select().from(account).where(eq(account.userId, "del-user"))).toEqual([]);
    expect(await db.select().from(sessionTable).where(eq(sessionTable.userId, "del-user"))).toEqual([]);
    expect(await db.select().from(userApplications).where(eq(userApplications.userId, "del-user"))).toEqual([]);

    const [kept] = await db
      .select({ ownerId: walletAccounts.ownerId })
      .from(walletAccounts)
      .where(eq(walletAccounts.id, wallet.id));
    expect(kept.ownerId.startsWith(TOMBSTONE_PREFIX)).toBe(true);
    const transactions = await db
      .select({ id: walletTransactions.id })
      .from(walletTransactions)
      .where(eq(walletTransactions.accountId, wallet.id));
    expect(transactions).toHaveLength(1);

    const [invoice] = await db
      .select({ userId: stripeInvoices.userId })
      .from(stripeInvoices);
    expect(invoice.userId.startsWith(TOMBSTONE_PREFIX)).toBe(true);

    expect(await isDeletedStripeCustomer("cus_del")).toBe(true);
    expect(await db.select().from(userTable).where(eq(userTable.id, "other-user"))).toHaveLength(1);
  });

  it("winds down Stripe: cancels at period end, detaches cards, blanks the Customer", async () => {
    await seedUser("del-user", { password: true });
    asUser("del-user");
    await db.insert(billingCustomers).values({
      ownerType: "user",
      ownerId: "del-user",
      stripeCustomerId: "cus_del",
    });

    const res = await post({ password: PASSWORD });

    expect(res.statusCode).toBe(204);
    expect(calls.subscriptionUpdates).toEqual([
      ["sub_1", { cancel_at_period_end: true }],
    ]);
    expect(calls.detached).toEqual(["pm_1"]);
    expect(calls.customerUpdates).toHaveLength(1);
    expect(calls.customerUpdates[0][0]).toBe("cus_del");
    expect(calls.customerUpdates[0][1]).toMatchObject({ name: "Deleted user", email: "" });
  });

  it("leaves the account intact when Stripe cannot be reached", async () => {
    await seedUser("del-user", { password: true });
    asUser("del-user");
    await db.insert(billingCustomers).values({
      ownerType: "user",
      ownerId: "del-user",
      stripeCustomerId: "cus_del",
    });
    stripeClient.paymentMethods.list.mockRejectedValueOnce(new Error("down"));

    const res = await post({ password: PASSWORD });

    expect(res.statusCode).toBe(500);
    expect(await db.select().from(userTable).where(eq(userTable.id, "del-user"))).toHaveLength(1);
  });

  it("deletes an organization whose only owner is the deleted user and informs its members", async () => {
    await seedUser("del-user", { password: true });
    await seedUser("member-user");
    await db.insert(organization).values({
      id: "org-solo",
      name: "Solo team",
      slug: "solo-team",
      team: true,
      createdAt: new Date(),
    });
    await db.insert(member).values([
      { id: "m1", organizationId: "org-solo", userId: "del-user", role: "owner", createdAt: new Date() },
      { id: "m2", organizationId: "org-solo", userId: "member-user", role: "member", createdAt: new Date() },
    ]);
    asUser("del-user");

    const res = await post({ password: PASSWORD });

    expect(res.statusCode).toBe(204);
    expect(await db.select().from(organization).where(eq(organization.id, "org-solo"))).toEqual([]);
    expect(await db.select().from(member).where(eq(member.organizationId, "org-solo"))).toEqual([]);
    expect(vi.mocked(publishEvent)).toHaveBeenCalledWith(
      "organization.changed",
      expect.arrayContaining(["user:member-user"]),
    );
  });

  it("keeps an organization that still has another owner", async () => {
    await seedUser("del-user", { password: true });
    await seedUser("co-owner");
    await db.insert(organization).values({
      id: "org-shared",
      name: "Shared team",
      slug: "shared-team",
      team: true,
      createdAt: new Date(),
    });
    await db.insert(member).values([
      { id: "m1", organizationId: "org-shared", userId: "del-user", role: "owner", createdAt: new Date() },
      { id: "m2", organizationId: "org-shared", userId: "co-owner", role: "owner", createdAt: new Date() },
    ]);
    asUser("del-user");

    const res = await post({ password: PASSWORD });

    expect(res.statusCode).toBe(204);
    expect(await db.select().from(organization).where(eq(organization.id, "org-shared"))).toHaveLength(1);
    expect(await db.select().from(member).where(eq(member.organizationId, "org-shared"))).toHaveLength(1);
  });

  it("→ 400 USR_002 when the account is the last superadmin", async () => {
    await seedUser("root", { password: true, role: "superadmin" });
    asUser("root");
    const res = await post({ password: PASSWORD });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe("USR_002");
    expect(await db.select().from(userTable).where(eq(userTable.id, "root"))).toHaveLength(1);
  });
});
