import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import { eq } from "drizzle-orm";
import {
  makeAuthServer,
  signUpAndSignIn,
  type AuthServerHandle,
} from "./helpers/server.js";
import { db } from "../db/index.js";
import { user as userTable } from "../db/auth-schema.js";
import { cleanDb } from "./helpers/db.js";
import { config } from "../config.js";
import { signLandingPayload } from "../services/landing-signature.js";

const SECRET = "landing-test-secret-0123456789abcdef";
let handle: AuthServerHandle;

beforeAll(async () => {
  handle = await makeAuthServer();
});

afterAll(async () => {
  await handle.cleanup();
});

function setSecret(secret: string | undefined): void {
  const landing = (config as unknown as {
    landing: Record<string, unknown>;
  }).landing;
  (config as unknown as { landing: Record<string, unknown> }).landing = {
    ...landing,
    internalSecret: secret,
  };
}

beforeEach(async () => {
  await cleanDb();
  handle.capture.clear();
  setSecret(SECRET);
});

afterEach(() => {
  setSecret(undefined);
});

let nextIp = 0;

async function signIn(email: string): Promise<{ userId: string }> {
  const { cookie } = await signUpAndSignIn(handle, {
    email,
    password: "Password123!",
    name: email,
    remoteAddress: `10.2.0.${++nextIp}`,
  });
  const session = await handle.app.inject({
    method: "GET",
    url: "/api/auth/get-session",
    headers: { cookie },
  });
  return { userId: session.json<{ user: { id: string } }>().user.id };
}

function signed(
  userId: string,
  payload: Record<string, unknown>,
): {
  url: string;
  headers: Record<string, string>;
  payload: string;
} {
  const body = JSON.stringify(payload);
  const timestamp = Math.floor(Date.now() / 1000).toString();
  return {
    url: `/api/internal/landing/users/${userId}/verifications`,
    headers: {
      "content-type": "application/json",
      "x-circle-timestamp": timestamp,
      "x-circle-signature": signLandingPayload(SECRET, timestamp, body),
    },
    payload: body,
  };
}

async function readUser(userId: string) {
  const [row] = await db
    .select({
      role: userTable.role,
      cardVerified: userTable.cardVerified,
      method: userTable.cardVerificationMethod,
    })
    .from(userTable)
    .where(eq(userTable.id, userId));
  return row;
}

describe("landing internal verifications", () => {
  it("marks a card verified and promotes a user to developer", async () => {
    const { userId } = await signIn("card@example.com");
    const res = await handle.app.inject({
      method: "POST",
      ...signed(userId, {
        kind: "card",
        verified: true,
        method: "stripe_setup",
      }),
    });
    expect(res.statusCode).toBe(200);
    expect(await readUser(userId)).toMatchObject({
      role: "developer",
      cardVerified: true,
      method: "stripe_setup",
    });
  });

  it("rejects an invalid signature without changing the user", async () => {
    const { userId } = await signIn("tampered@example.com");
    const request = signed(userId, {
      kind: "card",
      verified: true,
      method: "stripe_setup",
    });
    const res = await handle.app.inject({
      method: "POST",
      url: request.url,
      headers: { ...request.headers, "x-circle-signature": "deadbeef" },
      payload: request.payload,
    });
    expect(res.statusCode).toBe(403);
    expect(await readUser(userId)).toMatchObject({
      role: "user",
      cardVerified: false,
    });
  });

  it("keeps the developer role when the card is later unverified", async () => {
    const { userId } = await signIn("unverify@example.com");
    await handle.app.inject({
      method: "POST",
      ...signed(userId, { kind: "card", verified: true, method: "stripe_setup" }),
    });
    const res = await handle.app.inject({
      method: "POST",
      ...signed(userId, {
        kind: "card",
        verified: false,
        method: "stripe_setup",
      }),
    });
    expect(res.statusCode).toBe(200);
    expect(await readUser(userId)).toMatchObject({
      role: "developer",
      cardVerified: false,
      method: null,
    });
  });

  it("fails closed when no shared secret is configured", async () => {
    const { userId } = await signIn("closed@example.com");
    setSecret(undefined);
    const res = await handle.app.inject({
      method: "POST",
      ...signed(userId, { kind: "card", verified: true, method: "stripe_setup" }),
    });
    expect(res.statusCode).toBe(503);
  });
});
