import { describe, expect, it } from "vitest";
import {
  expiresAtFor,
  generateMcpKey,
  hashMcpKey,
  maskMcpKey,
  MCP_KEY_RE,
} from "./mcp-keys.js";

describe("MCP keys", () => {
  it("generates keys in the documented format", () => {
    const key = generateMcpKey();
    expect(key).toMatch(MCP_KEY_RE);
    expect(key).toHaveLength(47);
    expect(generateMcpKey()).not.toBe(key);
  });

  it("masks the prefix and first six secret characters, then the last four", () => {
    const key = `cmk_AbCdEf${"x".repeat(33)}wXyZ`;
    expect(maskMcpKey(key)).toBe("cmk_AbCdEf…wXyZ");
  });

  it("hashes to a 43-character digest that never equals the key", () => {
    const key = generateMcpKey();
    const digest = hashMcpKey(key);
    expect(digest).toHaveLength(43);
    expect(digest).not.toContain(key);
    expect(hashMcpKey(key)).toBe(digest);
  });

  it("computes the expiry from the chosen lifetime, or none", () => {
    const now = new Date("2026-01-01T00:00:00Z");
    expect(expiresAtFor("30d", now)?.toISOString()).toBe(
      "2026-01-31T00:00:00.000Z",
    );
    expect(expiresAtFor("90d", now)?.toISOString()).toBe(
      "2026-04-01T00:00:00.000Z",
    );
    expect(expiresAtFor("365d", now)?.toISOString()).toBe(
      "2027-01-01T00:00:00.000Z",
    );
    expect(expiresAtFor("never", now)).toBeNull();
  });

  it("rejects strings that are not keys", () => {
    expect("cgk_" + "a".repeat(43)).not.toMatch(MCP_KEY_RE);
    expect("cmk_short").not.toMatch(MCP_KEY_RE);
  });
});
