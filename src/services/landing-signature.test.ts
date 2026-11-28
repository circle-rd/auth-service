import { describe, expect, it } from "vitest";
import {
  signLandingPayload,
  verifyLandingSignature,
} from "./landing-signature.js";

const SECRET = "a".repeat(32);
const BODY = '{"kind":"card","verified":true}';

describe("landing signatures", () => {
  it("accepts a fresh signature over the timestamp and raw body", () => {
    const timestamp = "1795800000";
    const signature = signLandingPayload(SECRET, timestamp, BODY);
    expect(
      verifyLandingSignature({
        secret: SECRET,
        timestamp,
        signature,
        rawBody: BODY,
        maxSkewSeconds: 300,
        now: 1795800000_000,
      }),
    ).toBe(true);
  });

  it("rejects a tampered body, timestamp or missing signature", () => {
    const timestamp = "1795800000";
    const signature = signLandingPayload(SECRET, timestamp, BODY);
    expect(
      verifyLandingSignature({
        secret: SECRET,
        timestamp,
        signature,
        rawBody: `${BODY} `,
        maxSkewSeconds: 300,
        now: 1795800000_000,
      }),
    ).toBe(false);
    expect(
      verifyLandingSignature({
        secret: SECRET,
        timestamp: "1795800001",
        signature,
        rawBody: BODY,
        maxSkewSeconds: 300,
        now: 1795800001_000,
      }),
    ).toBe(false);
    expect(
      verifyLandingSignature({
        secret: SECRET,
        timestamp,
        signature: undefined,
        rawBody: BODY,
        maxSkewSeconds: 300,
        now: 1795800000_000,
      }),
    ).toBe(false);
  });

  it("rejects a signature outside the accepted clock skew", () => {
    const timestamp = "1795800000";
    const signature = signLandingPayload(SECRET, timestamp, BODY);
    expect(
      verifyLandingSignature({
        secret: SECRET,
        timestamp,
        signature,
        rawBody: BODY,
        maxSkewSeconds: 300,
        now: 1795801000_000,
      }),
    ).toBe(false);
  });
});
