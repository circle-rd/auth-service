import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import { userPaymentMethodRoutes } from "../routes/user-payment-methods.js";
import { stripeWebhookRoutes } from "../routes/stripe-webhook.js";
import { billingPageRoutes } from "../routes/billing-pages.js";
import { createTestApp } from "./helpers/app.js";
import { db } from "../db/index.js";
import { user as userTable } from "../db/auth-schema.js";
import {
  applications,
  billingCustomers,
  billingPaymentMethods,
  userApplications,
} from "../db/schema.js";
import { auth } from "../auth.js";
import { cleanDb } from "./helpers/db.js";
import { makeUserSession } from "./helpers/auth.js";
import {
  completeCardValidation,
  forgetSavedCard,
} from "../services/billing/payment-methods.js";

const { stripeHolder, calls, stripeClient, constructEvent, previousWebhookSecret } =
  vi.hoisted(() => {
    // config is read-only and validated at import time, so the webhook secret
    // must be set before the module graph loads.
    const previousWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_test";
    const constructEvent = vi.fn();
    const calls = {
    sessionCreate: [] as Record<string, unknown>[],
    detached: [] as string[],
    customerUpdates: [] as [string, unknown][],
  };
  const stripeClient = {
    webhooks: { constructEvent },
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
    constructEvent,
    previousWebhookSecret,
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
  await app.register(stripeWebhookRoutes, { prefix: "/api/webhooks/stripe" });
  await app.register(billingPageRoutes);
  await app.ready();
});

afterAll(async () => {
  await app.close();
  if (previousWebhookSecret === undefined) {
    delete process.env.STRIPE_WEBHOOK_SECRET;
  } else {
    process.env.STRIPE_WEBHOOK_SECRET = previousWebhookSecret;
  }
});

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
      payment_method_types: ["card"],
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

    const verified = await completeCardValidation({
      customer: "cus_card",
      setup_intent: "seti_1",
    } as unknown as Stripe.Checkout.Session);

    expect(verified).toBe("card-user");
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
    const verified = await completeCardValidation({
      customer: "cus_card",
      setup_intent: "seti_1",
    } as unknown as Stripe.Checkout.Session);
    expect(verified).toBeNull();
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

describe("DELETE /api/user/billing/payment-method", () => {
  it("→ 401 without a session", async () => {
    vi.spyOn(auth.api, "getSession").mockResolvedValue(null);
    const res = await app.inject({ method: "DELETE", url: BASE });
    expect(res.statusCode).toBe(401);
  });

  it("→ 204 and nothing is touched when no card is saved", async () => {
    await seedUser("card-user");
    asUser("card-user");
    const res = await app.inject({ method: "DELETE", url: BASE });
    expect(res.statusCode).toBe(204);
    expect(calls.detached).toEqual([]);
  });

  it("→ detaches the card at Stripe and forgets the cached row", async () => {
    await seedUser("card-user");
    await completeCardValidation({
      customer: "cus_card",
      setup_intent: "seti_1",
    } as unknown as Stripe.Checkout.Session);

    asUser("card-user");
    const res = await app.inject({ method: "DELETE", url: BASE });

    expect(res.statusCode).toBe(204);
    expect(calls.detached).toContain("pm_new");
    expect(await db.select().from(billingPaymentMethods)).toEqual([]);
    const get = await app.inject({ method: "GET", url: BASE });
    expect(get.json().card).toBeNull();
  });

  it("→ 502 BIL_004 when Stripe refuses the detach", async () => {
    await seedUser("card-user");
    await completeCardValidation({
      customer: "cus_card",
      setup_intent: "seti_1",
    } as unknown as Stripe.Checkout.Session);
    stripeClient.paymentMethods.detach.mockRejectedValueOnce({
      code: "api_error",
    } as never);

    asUser("card-user");
    const res = await app.inject({ method: "DELETE", url: BASE });

    expect(res.statusCode).toBe(502);
    expect(res.json().error.code).toBe("BIL_004");
    // The cache row is kept so a retry can succeed.
    expect(await db.select().from(billingPaymentMethods)).not.toEqual([]);
  });

  it("→ forgets the row when the card is already detached at Stripe", async () => {
    await seedUser("card-user");
    await completeCardValidation({
      customer: "cus_card",
      setup_intent: "seti_1",
    } as unknown as Stripe.Checkout.Session);
    stripeClient.paymentMethods.detach.mockRejectedValueOnce({
      code: "resource_missing",
    } as never);

    asUser("card-user");
    const res = await app.inject({ method: "DELETE", url: BASE });

    expect(res.statusCode).toBe(204);
    expect(await db.select().from(billingPaymentMethods)).toEqual([]);
  });
});

describe("POST /api/webhooks/stripe — card validation", () => {
  function deliver(id: string) {
    constructEvent.mockReturnValue({
      id,
      type: "checkout.session.completed",
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          mode: "setup",
          customer: "cus_card",
          setup_intent: "seti_1",
          metadata: { purpose: "card_validation", userId: "card-user" },
        },
      },
    } as unknown as Stripe.Event);
    return app.inject({
      method: "POST",
      url: "/api/webhooks/stripe/",
      headers: {
        "stripe-signature": "t=1,v1=test",
        "content-type": "application/json",
      },
      payload: JSON.stringify({}),
    });
  }

  async function readVerification(id: string) {
    const [row] = await db
      .select({
        cardVerified: userTable.cardVerified,
        cardVerifiedAt: userTable.cardVerifiedAt,
        cardVerificationMethod: userTable.cardVerificationMethod,
        role: userTable.role,
      })
      .from(userTable)
      .where(eq(userTable.id, id));
    return row;
  }

  it("flags the user as card-verified and grants no role", async () => {
    await seedUser("card-user");
    const before = await readVerification("card-user");
    expect(before?.cardVerified).toBe(false);

    const res = await deliver("evt_card_1");
    expect(res.statusCode).toBe(200);

    const after = await readVerification("card-user");
    expect(after?.cardVerified).toBe(true);
    expect(after?.cardVerifiedAt).toBeInstanceOf(Date);
    expect(after?.cardVerificationMethod).toBe("stripe_setup");
    expect(after?.role).toBe(before?.role);
  });

  it("keeps the first verification instant on a later validation", async () => {
    await seedUser("card-user");
    await deliver("evt_card_1");
    const first = await readVerification("card-user");
    await deliver("evt_card_2");
    const second = await readVerification("card-user");
    expect(second?.cardVerifiedAt).toEqual(first?.cardVerifiedAt);
  });

  it("does not flag the user when the setup did not succeed", async () => {
    await seedUser("card-user");
    stripeClient.setupIntents.retrieve.mockResolvedValueOnce({
      status: "requires_action",
      payment_method: null,
    } as never);
    const res = await deliver("evt_card_1");
    expect(res.statusCode).toBe(200);
    expect((await readVerification("card-user"))?.cardVerified).toBe(false);
  });

  it("refuses a customer that belongs to an organization", async () => {
    await seedUser("card-user");
    await db
      .update(billingCustomers)
      .set({ ownerType: "org" })
      .where(eq(billingCustomers.stripeCustomerId, "cus_card"));
    const res = await deliver("evt_card_1");
    expect(res.statusCode).toBe(500);
    expect((await readVerification("card-user"))?.cardVerified).toBe(false);
  });
});

describe("card validation return address", () => {
  const PORTAL = "https://portal.example.com";

  async function seedPortal(): Promise<void> {
    await seedUser("card-user");
    const [portal] = await db
      .insert(applications)
      .values({
        name: "Portal",
        slug: "portal",
        url: PORTAL,
        redirectUris: [`${PORTAL}/auth/callback`],
        billingMode: "delegated",
      })
      .returning({ id: applications.id });
    await db
      .insert(userApplications)
      .values({ userId: "card-user", applicationId: portal!.id });
  }

  function checkout(body: Record<string, unknown>) {
    return app.inject({
      method: "POST",
      url: `${BASE}/checkout`,
      headers: { "content-type": "application/json" },
      payload: JSON.stringify(body),
    });
  }

  it("returns to the profile page when no address is given", async () => {
    await seedUser("card-user");
    asUser("card-user");
    await app.inject({ method: "POST", url: `${BASE}/checkout` });
    expect(calls.sessionCreate[0]).toMatchObject({
      success_url: expect.stringMatching(/\/profile\?card=success$/),
      cancel_url: expect.stringMatching(/\/profile\?card=cancelled$/),
    });
  });

  it("returns to an address on the application's registered origin", async () => {
    await seedPortal();
    asUser("card-user");
    const res = await checkout({
      clientId: "portal",
      returnTo: `${PORTAL}/welcome?step=card`,
    });
    expect(res.statusCode).toBe(200);
    expect(calls.sessionCreate[0]).toMatchObject({
      success_url: `${PORTAL}/welcome?step=card&card=success`,
      cancel_url: `${PORTAL}/welcome?step=card&card=cancelled`,
    });
  });

  it.each([
    ["another origin", "https://evil.example.com/welcome"],
    ["plain http", "http://portal.example.com/welcome"],
    ["embedded credentials", "https://user:pw@portal.example.com/welcome"],
    ["a fragment", `${PORTAL}/welcome#x`],
    ["a non-URL", "not a url"],
  ])("refuses a return address on %s", async (_label, returnTo) => {
    await seedPortal();
    asUser("card-user");
    const res = await checkout({ clientId: "portal", returnTo });
    expect(res.statusCode).toBe(400);
    expect(calls.sessionCreate).toHaveLength(0);
  });

  it("refuses a return address without the application it belongs to", async () => {
    await seedPortal();
    asUser("card-user");
    const res = await checkout({ returnTo: `${PORTAL}/welcome` });
    expect(res.statusCode).toBe(400);
    expect(calls.sessionCreate).toHaveLength(0);
  });

  it("serves the card page with a validated return address", async () => {
    await seedPortal();
    asUser("card-user");
    const res = await app.inject({
      method: "GET",
      url: `/billing/card?client_id=portal&returnTo=${encodeURIComponent(`${PORTAL}/welcome`)}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("Verify my card");
    expect(res.body).toContain(`data-return-to="${PORTAL}/welcome"`);
  });

  it("refuses the card page for a return address the application did not register", async () => {
    await seedPortal();
    asUser("card-user");
    const res = await app.inject({
      method: "GET",
      url: `/billing/card?client_id=portal&returnTo=${encodeURIComponent("https://evil.example.com/")}`,
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).toContain("Invalid return address");
    expect(res.body).not.toContain("evil.example.com");
  });

  it("shows the saved card on the page", async () => {
    await seedPortal();
    asUser("card-user");
    await completeCardValidation({
      customer: "cus_card",
      setup_intent: "seti_1",
    } as unknown as Stripe.Checkout.Session);
    const res = await app.inject({
      method: "GET",
      url: "/billing/card?client_id=portal",
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("4242");
    expect(res.body).toContain("Replace my card");
  });
});
