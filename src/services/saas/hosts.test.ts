import { describe, expect, it } from "vitest";
import { resolveSaasHosts } from "./hosts.js";

const base = { baseDomain: "circle-cyber.com" };

describe("SaaS host resolution", () => {
  it("derives the tenant from a prefixed auth host", () => {
    expect(
      resolveSaasHosts({
        ...base,
        authHost: "auth.acme.circle-cyber.com",
        llmHost: "llm.acme.circle-cyber.com",
        litellmEnabled: true,
      }),
    ).toEqual({
      clientName: "acme",
      authHost: "auth.acme.circle-cyber.com",
      llmHost: "llm.acme.circle-cyber.com",
      relayHost: "relay.acme.circle-cyber.com",
      url: "https://auth.acme.circle-cyber.com",
    });
  });

  it("accepts an auth host at the tenant root", () => {
    expect(
      resolveSaasHosts({
        ...base,
        authHost: "acme.circle-cyber.com",
        llmHost: null,
        litellmEnabled: false,
      }).clientName,
    ).toBe("acme");
  });

  it("rejects a host outside the base domain, a reserved name or a mismatched LLM host", () => {
    expect(() =>
      resolveSaasHosts({
        ...base,
        authHost: "auth.acme.example.com",
        llmHost: null,
        litellmEnabled: false,
      }),
    ).toThrow();
    expect(() =>
      resolveSaasHosts({
        ...base,
        authHost: "auth.admin.circle-cyber.com",
        llmHost: null,
        litellmEnabled: false,
      }),
    ).toThrow();
    expect(() =>
      resolveSaasHosts({
        ...base,
        authHost: "auth.acme.circle-cyber.com",
        llmHost: "llm.other.circle-cyber.com",
        litellmEnabled: true,
      }),
    ).toThrow();
    expect(() =>
      resolveSaasHosts({
        ...base,
        authHost: "auth.acme.circle-cyber.com",
        llmHost: "llm.acme.circle-cyber.com",
        litellmEnabled: false,
      }),
    ).toThrow();
  });
});
