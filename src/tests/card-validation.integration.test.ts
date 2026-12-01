import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import { userPaymentMethodRoutes } from "../routes/user-payment-methods.js";
import { createTestApp } from "./helpers/app.js";
import { db } from "../db/index.js";
import { user as userTable } from "../db/auth-schema.js";
import { billingCustomers, billingPaymentMethods } from "../db/schema.js";
import { auth } from "../auth.js";
import { cleanDb } from "./helpers/db.js";
import { makeUserSession } from "./helpers/auth.js";
import {
  completeCardValidation,
  forgetSavedCard,
} from "../services/billing/payment-methods.js";

const { stripeHolder, calls, stripeClient } = vi.hoisted(() => {
  const calls = {
    sessionCreate: [] as Record<string, unknown>[],
    detached: [] as string[],
    customerUpdates: [] as [string, unknown][],
  };
  const stripeClient = {
    customers: {
      create: vi.fn(async () => ({ id: "cus_card" })),
      update: vi.fn(async (id: string, params: unknown) => {
        calls.customerUpdates.push([id, params]);
        return { id };
      }),
    },
    checkout: {
      sessions: {
        create: vi.fn(async (params: Record<string, unknown>) => {
          calls.sessionCreate.push(params);
          return { url: "https://checkout.stripe.test/setup" };
        }),
      },
    },
    setupIntents: {
      retrieve: vi.fn(async () => ({
        status: "succeeded",
        payment_method: "pm_new",
      })),
    },
    paymentMethods: {
      retrieve: vi.fn(async (id: string) => ({
        id,
        type: "card",
        card: { brand: "visa", last4: "4242", exp_month: 12, exp_year: 2030 },
      })),
      list: vi.fn(async () => ({ data: [{ id: "pm_old" }, { id: "pm_new" }] })),
      detach: vi.fn(async (id: string) => {
        calls.detached.push(id);
        return { id };
      }),
    },
  };
  return {
    stripeHolder: { stripe: stripeClient as unknown as Stripe | null },
    calls,
    stripeClient,
  };
});

vi.mock("../services/stripe.js", () => ({
  get stripe() {
    return stripeHolder.stripe;
  },
  isStripeConfigured: () => stripeHolder.stripe !== null,
}));

const BASE = "/api/user/billing/payment-method";
const app = createTestApp();

beforeAll(async () => {
  await app.register(userPaymentMethodRoutes, {
    prefix: "/api/user/billing/payment-method",
  });
  await app.ready();
});

afterAll(() => app.close());

beforeEach(async () => {
  await cleanDb();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  calls.sessionCreate.length = 0;
  calls.detached.length = 0;
  calls.customerUpdates.length = 0;
  stripeHolder.stripe = stripeClient as unknown as Stripe;
});

type SessionLike =
  ReturnType<typeof auth.api.getSession> extends Promise<infer T> ? T : never;

function asUser(id: string) {
  vi.spyOn(auth.api, "getSession").mockResolvedValue(
    makeUserSession(id) as unknown as SessionLike,
  );
}

async function seedUser(id: string): Promise<void> {
  await db.insert(userTable).values({
    id,
    name: id,
    email: `${id}@example.com`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  await db.insert(billingCustomers).values({
    ownerType: "user",
    ownerId: id,
    stripeCustomerId: "cus_card",
  });
}

describe("GET /api/user/billing/payment-method", () => {
  it("→ 401 without a session", async () => {
    vi.spyOn(auth.api, "getSession").mockResolvedValue(null);
    const res = await app.inject({ method: "GET", url: BASE });
    expect(res.statusCode).toBe(401);
  });

  it("→ no card and available when nothing is saved", async () => {
    await seedUser("card-user");
    asUser("card-user");
    const res = await app.inject({ method: "GET", url: BASE });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ available: true, card: null });
  });

  it("→ unavailable when Stripe is not configured", async () => {
    await seedUser("card-user");
    asUser("card-user");
    stripeHolder.stripe = null;
    const res = await app.inject({ method: "GET", url: BASE });
    expect(res.json()).toEqual({ available: false, card: null });
  });
});

describe("POST /api/user/billing/payment-method/checkout", () => {
  it("→ a setup-mode Checkout tagged for card validation, nothing charged", async () => {
    await seedUser("card-user");
    asUser("card-user");
    const res = await app.inject({ method: "POST", url: `${BASE}/checkout` });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ url: "https://checkout.stripe.test/setup" });
    expect(calls.sessionCreate).toHaveLength(1);
    expect(calls.sessionCreate[0]).toMatchObject({
      mode: "setup",
      customer: "cus_card",
      metadata: { purpose: "card_validation", userId: "card-user" },
    });
  });

  it("→ 503 BIL_001 when Stripe is not configured", async () => {
    await seedUser("card-user");
    asUser("card-user");
    stripeHolder.stripe = null;
    const res = await app.inject({ method: "POST", url: `${BASE}/checkout` });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("BIL_001");
  });
});

describe("card validation completion", () => {
  it("keeps exactly one card: detaches the others and makes the new one the default", async () => {
    await seedUser("card-user");
    asUser("card-user");

    await completeCardValidation({
      customer: "cus_card",
      setup_intent: "seti_1",
    } as unknown as Stripe.Checkout.Session);

    expect(calls.detached).toEqual(["pm_old"]);
    expect(calls.customerUpdates).toEqual([
      ["cus_card", { invoice_settings: { default_payment_method: "pm_new" } }],
    ]);
    const res = await app.inject({ method: "GET", url: BASE });
    expect(res.json().card).toEqual({
      brand: "visa",
      last4: "4242",
      expMonth: 12,
      expYear: 2030,
    });
  });

  it("replaces the stored card when another one is validated", async () => {
    await seedUser("card-user");
    await completeCardValidation({
      customer: "cus_card",
      setup_intent: "seti_1",
    } as unknown as Stripe.Checkout.Session);
    stripeClient.setupIntents.retrieve.mockResolvedValueOnce({
      status: "succeeded",
      payment_method: "pm_newer",
    } as never);
    stripeClient.paymentMethods.list.mockResolvedValueOnce({
      data: [{ id: "pm_new" }, { id: "pm_newer" }],
    } as never);
    await completeCardValidation({
      customer: "cus_card",
      setup_intent: "seti_2",
    } as unknown as Stripe.Checkout.Session);

    const rows = await db
      .select({ id: billingPaymentMethods.stripePaymentMethodId })
      .from(billingPaymentMethods)
      .where(eq(billingPaymentMethods.ownerId, "card-user"));
    expect(rows).toEqual([{ id: "pm_newer" }]);
    expect(calls.detached).toEqual(["pm_old", "pm_new"]);
  });

  it("ignores a setup that did not succeed", async () => {
    await seedUser("card-user");
    stripeClient.setupIntents.retrieve.mockResolvedValueOnce({
      status: "requires_action",
      payment_method: null,
    } as never);
    await completeCardValidation({
      customer: "cus_card",
      setup_intent: "seti_1",
    } as unknown as Stripe.Checkout.Session);
    expect(calls.detached).toEqual([]);
    expect(await db.select().from(billingPaymentMethods)).toEqual([]);
  });

  it("forgets the card when Stripe reports its detachment", async () => {
    await seedUser("card-user");
    await completeCardValidation({
      customer: "cus_card",
      setup_intent: "seti_1",
    } as unknown as Stripe.Checkout.Session);
    await forgetSavedCard("pm_new");

    asUser("card-user");
    const res = await app.inject({ method: "GET", url: BASE });
    expect(res.json().card).toBeNull();
  });
});
