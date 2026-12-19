import { beforeEach, describe, expect, it, vi } from "vitest";
import type Stripe from "stripe";
import type { ApiError } from "../../errors.js";

const { state, mockDb, detach, disableAutoTopup, warn, stripeHolder } =
  vi.hoisted(() => {
    const state = {
      selects: [] as unknown[][],
      deletes: [] as unknown[][],
    };
    const mockDb = {
      select: () => {
        const chain = {
          from: () => chain,
          where: () => chain,
          limit: () => Promise.resolve(state.selects.shift() ?? []),
        };
        return chain;
      },
      delete: () => ({
        where: () => ({
          returning: () => Promise.resolve(state.deletes.shift() ?? []),
        }),
      }),
    };
    return {
      state,
      mockDb,
      detach: vi.fn(),
      disableAutoTopup: vi.fn(),
      warn: vi.fn(),
      stripeHolder: { stripe: null as Stripe | null },
    };
  });

vi.mock("../../db/index.js", () => ({ db: mockDb }));
vi.mock("../../logger.js", () => ({ logger: { warn } }));
vi.mock("../stripe.js", () => ({
  get stripe() {
    return stripeHolder.stripe;
  },
}));
vi.mock("../wallet/events.js", () => ({ notifyWalletChanged: vi.fn() }));
vi.mock("../wallet/auto-topup.js", () => ({
  disableAutoTopupForPaymentMethod: disableAutoTopup,
}));
vi.mock("./customers.js", () => ({ getOrCreateBillingCustomer: vi.fn() }));

const { deleteSavedCard } = await import("./payment-methods.js");

beforeEach(() => {
  state.selects.length = 0;
  state.deletes.length = 0;
  detach.mockReset();
  disableAutoTopup.mockReset();
  warn.mockReset();
  stripeHolder.stripe = {
    paymentMethods: { detach },
  } as unknown as Stripe;
});

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  return err as ApiError;
}

describe("deleteSavedCard", () => {
  it("is a no-op when no card is saved", async () => {
    state.selects.push([]);
    await expect(deleteSavedCard("user", "user-1")).resolves.toBe("none");
    expect(detach).not.toHaveBeenCalled();
    expect(disableAutoTopup).not.toHaveBeenCalled();
  });

  it("awaits the auto top-up disable before returning", async () => {
    state.selects.push([{ stripePaymentMethodId: "pm_1" }]);
    state.deletes.push([{ ownerType: "user", ownerId: "user-1" }]);
    let release!: () => void;
    disableAutoTopup.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    let result: "deleted" | "none" | undefined;
    const pending = deleteSavedCard("user", "user-1").then((value) => {
      result = value;
      return value;
    });
    await vi.waitFor(() =>
      expect(disableAutoTopup).toHaveBeenCalledWith("pm_1"),
    );
    expect(detach).toHaveBeenCalledWith("pm_1");
    expect(result).toBeUndefined();

    release();
    await expect(pending).resolves.toBe("deleted");
  });

  it("logs the Stripe failure and answers BIL_004", async () => {
    state.selects.push([{ stripePaymentMethodId: "pm_1" }]);
    const failure = new Error("gateway down");
    detach.mockRejectedValueOnce(failure);

    const err = await rejection(deleteSavedCard("user", "user-1"));

    expect(err.code).toBe("BIL_004");
    expect(warn).toHaveBeenCalledWith(
      { err: String(failure), ownerType: "user", ownerId: "user-1" },
      "[billing] saved card detach failed",
    );
    expect(disableAutoTopup).not.toHaveBeenCalled();
  });

  it("forgets an already-detached card without logging", async () => {
    state.selects.push([{ stripePaymentMethodId: "pm_1" }]);
    state.deletes.push([{ ownerType: "user", ownerId: "user-1" }]);
    detach.mockRejectedValueOnce({ code: "resource_missing" });

    await expect(deleteSavedCard("user", "user-1")).resolves.toBe("deleted");
    expect(warn).not.toHaveBeenCalled();
    expect(disableAutoTopup).toHaveBeenCalledWith("pm_1");
  });
});
