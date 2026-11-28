import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Signature scheme shared with the onboarding backend:
 * `hex(hmac_sha256(secret, `${timestamp}.${rawBody}`))`.
 *
 * The timestamp is part of the signed material so a captured request cannot be
 * replayed after the accepted clock skew.
 */
export function signLandingPayload(
  secret: string,
  timestamp: string,
  rawBody: string,
): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
}

export function verifyLandingSignature(input: {
  secret: string;
  timestamp: string | undefined;
  signature: string | undefined;
  rawBody: string;
  maxSkewSeconds: number;
  now?: number;
}): boolean {
  const { secret, timestamp, signature, rawBody, maxSkewSeconds } = input;
  if (!timestamp || !signature) return false;
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  if (
    Math.abs((input.now ?? Date.now()) / 1000 - Number(timestamp)) >
    maxSkewSeconds
  ) {
    return false;
  }
  const expected = signLandingPayload(secret, timestamp, rawBody);
  const given = signature.trim().toLowerCase();
  if (expected.length !== given.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}
