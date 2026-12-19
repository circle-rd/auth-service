import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../errors.js";
import { config } from "../config.js";

const { mockDb, mockVerify, state } = vi.hoisted(() => {
  const state = {
    client: [] as unknown[],
    application: [] as unknown[],
    clientSelects: 0,
    applicationSelects: 0,
  };
  const mockDb = {
    select: (fields: unknown) => {
      const isApplicationQuery =
        typeof fields === "object" &&
        fields !== null &&
        "application" in fields;
      if (isApplicationQuery) state.applicationSelects += 1;
      else state.clientSelects += 1;
      const rows = isApplicationQuery ? state.application : state.client;
      const chain: Record<string, unknown> = {
        from: () => chain,
        where: () => chain,
        limit: () => Promise.resolve(rows),
      };
      return chain;
    },
  };
  return { mockDb, mockVerify: vi.fn(), state };
});

vi.mock("../db/index.js", () => ({ db: mockDb }));
vi.mock("./oauth-tokens.js", () => ({ verifyBearerAccessToken: mockVerify }));

const { requireMachineApplication, requireMachineScope } =
  await import("./machine-auth.js");

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ApiError);
  return err as ApiError;
}

const verified = (overrides: Record<string, unknown> = {}) => ({
  clientId: "gateway",
  userId: null,
  audiences: [],
  expiresAt: null,
  scopes: ["wallet:read"],
  ...overrides,
});

beforeEach(() => {
  mockVerify.mockReset();
  state.client = [{ disabled: false, scopes: ["wallet:read"] }];
  state.application = [];
  state.clientSelects = 0;
  state.applicationSelects = 0;
});

describe("requireMachineScope", () => {
  it("returns the client id for a valid token carrying the scope", async () => {
    mockVerify.mockResolvedValue(verified());
    expect(await requireMachineScope("Bearer tok", "wallet:read")).toEqual({
      clientId: "gateway",
    });
    expect(mockVerify).toHaveBeenCalledWith("tok");
  });

  it.each([undefined, "", "Basic abc", "bearer tok"])(
    "answers 401 without a Bearer header (%j)",
    async (header) => {
      const err = await rejection(requireMachineScope(header, "wallet:read"));
      expect(err.statusCode).toBe(401);
      expect(mockVerify).not.toHaveBeenCalled();
    },
  );

  it("answers 401 for a token that does not verify", async () => {
    mockVerify.mockResolvedValue(null);
    const err = await rejection(
      requireMachineScope("Bearer tok", "wallet:read"),
    );
    expect(err.statusCode).toBe(401);
  });

  it("answers 403 for a user-bound token", async () => {
    mockVerify.mockResolvedValue(verified({ userId: "u1" }));
    const err = await rejection(
      requireMachineScope("Bearer tok", "wallet:read"),
    );
    expect(err.statusCode).toBe(403);
    expect(err.code).toBe("AUTH_011");
  });

  it("answers 403 for a JWT minted for another resource server", async () => {
    mockVerify.mockResolvedValue(
      verified({ audiences: ["https://other-api.example"] }),
    );
    const err = await rejection(
      requireMachineScope("Bearer tok", "wallet:read"),
    );
    expect(err.statusCode).toBe(403);
    expect(err.code).toBe("AUTH_011");
  });

  it("accepts a JWT whose audience includes this API, and an opaque token", async () => {
    mockVerify.mockResolvedValue(
      verified({
        audiences: ["https://other-api.example", config.betterAuth.url],
      }),
    );
    await expect(
      requireMachineScope("Bearer tok", "wallet:read"),
    ).resolves.toEqual({ clientId: "gateway" });
    mockVerify.mockResolvedValue(verified({ audiences: [] }));
    await expect(
      requireMachineScope("Bearer tok", "wallet:read"),
    ).resolves.toEqual({ clientId: "gateway" });
  });

  it("answers 403 when the token lacks the scope", async () => {
    mockVerify.mockResolvedValue(verified({ scopes: ["m2m"] }));
    const err = await rejection(
      requireMachineScope("Bearer tok", "wallet:read"),
    );
    expect(err.statusCode).toBe(403);
  });

  it("answers 403 when the client no longer exists", async () => {
    mockVerify.mockResolvedValue(verified());
    state.client = [];
    const err = await rejection(
      requireMachineScope("Bearer tok", "wallet:read"),
    );
    expect(err.statusCode).toBe(403);
  });

  it("answers 403 when the client is disabled", async () => {
    mockVerify.mockResolvedValue(verified());
    state.client = [{ disabled: true, scopes: ["wallet:read"] }];
    const err = await rejection(
      requireMachineScope("Bearer tok", "wallet:read"),
    );
    expect(err.statusCode).toBe(403);
  });

  it("answers 403 when the scope was removed from the client after issuance", async () => {
    mockVerify.mockResolvedValue(verified());
    state.client = [{ disabled: false, scopes: ["m2m"] }];
    const err = await rejection(
      requireMachineScope("Bearer tok", "wallet:read"),
    );
    expect(err.statusCode).toBe(403);
  });

  it("answers 403 when the client has no scopes at all", async () => {
    mockVerify.mockResolvedValue(verified());
    state.client = [{ disabled: false, scopes: null }];
    const err = await rejection(
      requireMachineScope("Bearer tok", "wallet:read"),
    );
    expect(err.statusCode).toBe(403);
  });
});

describe("requireMachineApplication", () => {
  it("authorizes the application linked through metadata.applicationId", async () => {
    mockVerify.mockResolvedValue(verified({ clientId: "gpu-relay-sdk" }));
    state.client = [
      {
        disabled: false,
        scopes: ["wallet:read"],
        metadata: { applicationId: "app-1" },
      },
    ];
    state.application = [{ application: { id: "app-1" } }];

    await expect(
      requireMachineApplication("Bearer tok", "wallet:read"),
    ).resolves.toEqual({
      applicationId: "app-1",
      clientId: "gpu-relay-sdk",
    });
    expect(state.clientSelects).toBe(1);
    expect(state.applicationSelects).toBe(1);
  });

  it("falls back to the client id slug for a client without a link", async () => {
    mockVerify.mockResolvedValue(verified());
    state.client = [
      { disabled: false, scopes: ["wallet:read"], metadata: null },
    ];
    state.application = [{ application: { id: "app-slug" } }];

    await expect(
      requireMachineApplication("Bearer tok", "wallet:read"),
    ).resolves.toEqual({
      applicationId: "app-slug",
      clientId: "gateway",
    });
    expect(state.clientSelects).toBe(1);
    expect(state.applicationSelects).toBe(1);
  });

  it.each([null, "", 42])(
    "refuses a present but broken link (%j) without falling back to the slug",
    async (applicationId) => {
      mockVerify.mockResolvedValue(verified());
      state.client = [
        {
          disabled: false,
          scopes: ["wallet:read"],
          metadata: { applicationId },
        },
      ];
      state.application = [{ application: { id: "app-slug" } }];

      const err = await rejection(
        requireMachineApplication("Bearer tok", "wallet:read"),
      );
      expect(err.code).toBe("APP_002");
      expect(state.applicationSelects).toBe(0);
    },
  );

  it("refuses a linked application that no longer exists", async () => {
    mockVerify.mockResolvedValue(verified());
    state.client = [
      {
        disabled: false,
        scopes: ["wallet:read"],
        metadata: { applicationId: "missing-app" },
      },
    ];
    state.application = [];

    const err = await rejection(
      requireMachineApplication("Bearer tok", "wallet:read"),
    );
    expect(err.code).toBe("APP_002");
  });

  it("enforces the scope before resolving the application", async () => {
    mockVerify.mockResolvedValue(verified({ scopes: [] }));

    const err = await rejection(
      requireMachineApplication("Bearer tok", "wallet:read"),
    );
    expect(err.statusCode).toBe(403);
    expect(state.applicationSelects).toBe(0);
  });
});
