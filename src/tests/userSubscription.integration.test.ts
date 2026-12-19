import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  beforeEach,
} from "vitest";
import { userRoutes } from "../routes/user.js";
import type * as StripeModule from "../services/stripe.js";
import { createTestApp } from "./helpers/app.js";
import { db } from "../db/index.js";
import { eq } from "drizzle-orm";
import {
  applications,
  userApplications,
  userSubscriptions,
  subscriptionPlans,
  subscriptionPlanPrices,
} from "../db/schema.js";
import { user as userTable } from "../db/auth-schema.js";
import { cleanDb } from "./helpers/db.js";
import { makeUserSession } from "./helpers/auth.js";
import { auth } from "../auth.js";

// ── Mocks ──────────────────────────────────────────────────────────────────

vi.mock("better-auth/node", () => ({ fromNodeHeaders: vi.fn(() => ({})) }));

// Stripe configuration is process-wide; expose a mutable flag so the
// self-service gate can be exercised in both states.
// A paid plan is handed to Stripe Checkout: the client answers with a URL.
const { stripeState } = vi.hoisted(() => ({
  stripeState: {
    configured: false,
    client: null as unknown,
  },
}));
vi.mock("../services/stripe.js", async (importOriginal) => {
  const actual = await importOriginal<typeof StripeModule>();
  return {
    ...actual,
    get stripe() {
      return stripeState.client;
    },
    isStripeConfigured: () => stripeState.configured,
  };
});

// ── App ────────────────────────────────────────────────────────────────────

const app = createTestApp();

beforeAll(async () => {
  await app.register(userRoutes);
  await app.ready();
});

afterAll(() => app.close());

beforeEach(async () => {
  await cleanDb();
  stripeState.client = null;
  vi.restoreAllMocks();
  stripeState.configured = false;
});

// ── Helpers ────────────────────────────────────────────────────────────────

type SessionLike = ReturnType<typeof auth.api.getSession> extends Promise<infer T> ? T : never;

function asUser(id = "user-1") {
  vi.spyOn(auth.api, "getSession").mockResolvedValue(
    makeUserSession(id) as unknown as SessionLike,
  );
}

async function seedApp(slug = "test-app", url: string | null = null) {
  const [a] = await db
    .insert(applications)
    .values({ name: "Test App", slug, isActive: true, url })
    .returning();
  return a!;
}

async function seedUser(id = "user-1", email = "user@example.com") {
  await db.insert(userTable).values({
    id,
    name: "Test User",
    email,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

async function seedPlan(
  appId: string,
  name = "basic",
  features: Record<string, unknown> = {},
) {
  const [plan] = await db
    .insert(subscriptionPlans)
    .values({ applicationId: appId, name, features, isDefault: false })
    .returning();
  return plan!;
}

async function seedPrice(
  planId: string,
  amount = "999",
  currency = "usd",
  interval = "month",
  stripePriceId: string | null = null,
) {
  const [price] = await db
    .insert(subscriptionPlanPrices)
    .values({ planId, name: "monthly", amount, currency, interval, stripePriceId })
    .returning();
  return price!;
}

async function grantAccess(
  userId: string,
  appId: string,
  planId: string | null = null,
) {
  await db.insert(userApplications).values({
    userId,
    applicationId: appId,
    isActive: true,
    subscriptionPlanId: planId,
  });
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe("userRoutes — GET /subscription", () => {
  it("401 when not authenticated", async () => {
    vi.spyOn(auth.api, "getSession").mockResolvedValue(null);
    const res = await app.inject({ method: "GET", url: "/subscription" });
    expect(res.statusCode).toBe(401);
  });

  it("200 with empty subscriptions when user has no app access", async () => {
    await seedUser();
    asUser();
    const res = await app.inject({ method: "GET", url: "/subscription" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ subscriptions: unknown[] }>();
    expect(body.subscriptions).toHaveLength(0);
  });

  it("200 with plan null when user has access but no plan assigned", async () => {
    await seedUser();
    const a = await seedApp();
    await grantAccess("user-1", a.id, null);
    asUser();
    const res = await app.inject({ method: "GET", url: "/subscription" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      subscriptions: Array<{ applicationSlug: string; plan: null }>;
    }>();
    expect(body.subscriptions).toHaveLength(1);
    expect(body.subscriptions[0]!.applicationSlug).toBe("test-app");
    expect(body.subscriptions[0]!.plan).toBeNull();
  });

  it("200 exposes the application URL for clickable profile rows", async () => {
    await seedUser();
    const a = await seedApp("clickable-app", "https://app.example.com");
    await grantAccess("user-1", a.id, null);
    asUser();
    const res = await app.inject({ method: "GET", url: "/subscription" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      subscriptions: Array<{ applicationUrl: string | null }>;
    }>();
    expect(body.subscriptions[0]!.applicationUrl).toBe(
      "https://app.example.com",
    );
  });

  it("200 hides the infrastructure (system) applications of the user", async () => {
    await seedUser();
    const visible = await seedApp("visible-app");
    const [system] = await db
      .insert(applications)
      .values({
        name: "LiteLLM admin interface",
        slug: "litellm-ui",
        isActive: true,
        isSystem: true,
      })
      .returning();
    await grantAccess("user-1", visible.id);
    await grantAccess("user-1", system!.id);
    asUser();
    const res = await app.inject({ method: "GET", url: "/subscription" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ subscriptions: Array<{ applicationSlug: string }> }>();
    expect(body.subscriptions.map((s) => s.applicationSlug)).toEqual([
      "visible-app",
    ]);
  });

  it("200 with plan details when subscription plan is assigned", async () => {
    await seedUser();
    const a = await seedApp();
    const plan = await seedPlan(a.id, "pro");
    await grantAccess("user-1", a.id, plan.id);
    asUser();
    const res = await app.inject({ method: "GET", url: "/subscription" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      subscriptions: Array<{ plan: { name: string; prices: unknown[] } | null }>;
    }>();
    expect(body.subscriptions[0]!.plan?.name).toBe("pro");
  });

  it("200 includes prices array in plan when prices exist", async () => {
    await seedUser();
    const a = await seedApp();
    const plan = await seedPlan(a.id, "paid");
    await seedPrice(plan.id, "999", "usd", "month");
    await seedPrice(plan.id, "9999", "usd", "year");
    await grantAccess("user-1", a.id, plan.id);
    asUser();
    const res = await app.inject({ method: "GET", url: "/subscription" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      subscriptions: Array<{
        plan: {
          prices: Array<{ amount: string; currency: string; interval: string }>;
        } | null;
      }>;
    }>();
    const prices = body.subscriptions[0]!.plan?.prices ?? [];
    expect(prices).toHaveLength(2);
    expect(prices.find((p) => p.interval === "month")?.amount).toBe("999");
    expect(prices.find((p) => p.interval === "year")?.amount).toBe("9999");
  });

  it("200 exposes the full price shape, metered fields included", async () => {
    await seedUser();
    const a = await seedApp();
    const plan = await seedPlan(a.id, "metered");
    await seedPrice(plan.id, "1500", "eur", "month", "price_monthly");
    const [metered] = await db
      .insert(subscriptionPlanPrices)
      .values({
        planId: plan.id,
        name: "API calls",
        amount: "2",
        currency: "eur",
        interval: "month",
        billingType: "metered",
        featureKey: "api.calls",
        unit: "call",
        usageLimit: 10000,
      })
      .returning();
    await grantAccess("user-1", a.id, plan.id);
    asUser();
    const res = await app.inject({ method: "GET", url: "/subscription" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      subscriptions: Array<{
        plan: { prices: Array<Record<string, unknown>> } | null;
      }>;
    }>();
    const prices = body.subscriptions[0]!.plan?.prices ?? [];
    expect(prices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: metered!.id,
          billingType: "metered",
          featureKey: "api.calls",
          unit: "call",
          usageLimit: 10000,
        }),
        expect.objectContaining({
          billingType: "fixed",
          featureKey: null,
          unit: null,
          usageLimit: null,
        }),
      ]),
    );
  });

  it("200 prices array is empty when plan has no prices", async () => {
    await seedUser();
    const a = await seedApp();
    const plan = await seedPlan(a.id, "free");
    await grantAccess("user-1", a.id, plan.id);
    asUser();
    const res = await app.inject({ method: "GET", url: "/subscription" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      subscriptions: Array<{ plan: { prices: unknown[] } | null }>;
    }>();
    expect(body.subscriptions[0]!.plan?.prices).toHaveLength(0);
  });

  it("200 includes metered features in plan", async () => {
    await seedUser();
    const a = await seedApp();
    const features = { apiCalls: { type: "metered", limit: 5000 } };
    const plan = await seedPlan(a.id, "metered", features);
    await grantAccess("user-1", a.id, plan.id);
    asUser();
    const res = await app.inject({ method: "GET", url: "/subscription" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      subscriptions: Array<{ plan: { features: unknown } | null }>;
    }>();
    expect(body.subscriptions[0]!.plan?.features).toMatchObject(features);
  });

  it("200 exposes every available plan and the Stripe flag", async () => {
    await seedUser();
    const a = await seedApp();
    const free = await seedPlan(a.id, "free");
    await seedPlan(a.id, "pro");
    await grantAccess("user-1", a.id, free.id);
    asUser();
    const res = await app.inject({ method: "GET", url: "/subscription" });
    expect(res.statusCode).toBe(200);
    const body = res.json<{
      stripeConfigured: boolean;
      subscriptions: Array<{ availablePlans: Array<{ name: string }> }>;
    }>();
    expect(body.stripeConfigured).toBe(false);
    expect(
      body.subscriptions[0]!.availablePlans.map((p) => p.name).sort(),
    ).toEqual(["free", "pro"]);
  });
});

describe("userRoutes — PATCH /subscription/:applicationId", () => {
  it("401 when not authenticated", async () => {
    vi.spyOn(auth.api, "getSession").mockResolvedValue(null);
    const res = await app.inject({
      method: "PATCH",
      url: "/subscription/00000000-0000-0000-0000-0000000000aa",
      payload: { planId: "00000000-0000-0000-0000-0000000000bb" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("403 SUB_005 without Stripe configured", async () => {
    await seedUser();
    const a = await seedApp();
    const plan = await seedPlan(a.id, "pro");
    await grantAccess("user-1", a.id, null);
    asUser();
    const res = await app.inject({
      method: "PATCH",
      url: `/subscription/${a.id}`,
      payload: { planId: plan.id },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json<{ error: { code: string } }>().error.code).toBe("SUB_005");
  });

  it("200 hands a paid plan to Stripe Checkout and grants nothing locally", async () => {
    await seedUser();
    const a = await seedApp();
    const paid = await seedPlan(a.id, "pro");
    await seedPrice(paid.id, "2900", "eur", "month", "price_pro_test");
    await grantAccess("user-1", a.id, null);
    asUser();
    stripeState.configured = true;
    stripeState.client = {
      customers: { create: async () => ({ id: "cus_test" }) },
      checkout: {
        sessions: {
          create: async () => ({ id: "cs_test", url: "https://checkout.stripe.test/paid" }),
        },
      },
    };

    const res = await app.inject({
      method: "PATCH",
      url: `/subscription/${a.id}`,
      payload: { planId: paid.id },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      ok: true,
      changed: false,
      checkoutUrl: "https://checkout.stripe.test/paid",
    });
    // No canonical subscription row: the plan is granted by the completion event.
    const granted = await db
      .select({ id: userSubscriptions.id })
      .from(userSubscriptions)
      .where(eq(userSubscriptions.userId, "user-1"));
    expect(granted).toHaveLength(0);
  });

  it("200 switches to a free plan when Stripe is configured", async () => {
    await seedUser();
    const a = await seedApp();
    const current = await seedPlan(a.id, "free");
    const other = await seedPlan(a.id, "basic");
    await grantAccess("user-1", a.id, current.id);
    asUser();
    stripeState.configured = true;

    const res = await app.inject({
      method: "PATCH",
      url: `/subscription/${a.id}`,
      payload: { planId: other.id },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ changed: boolean }>().changed).toBe(true);
  });
});
