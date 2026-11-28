import { describe, expect, it } from "vitest";
import { buildIntegration, SDK_INTEGRATIONS } from "./integration.js";

const base = {
  issuer: "https://auth.example.com",
  clientId: "acme-app",
  redirectUris: ["https://app.example.com/callback"],
  scopes: ["openid", "profile"],
};

describe("MCP integration config", () => {
  it("exposes the official SDKs with their documentation", () => {
    expect(SDK_INTEGRATIONS.map((sdk) => sdk.language)).toEqual([
      "typescript",
      "python",
      "rust",
    ]);
    for (const sdk of SDK_INTEGRATIONS) {
      expect(sdk.docsUrl).toMatch(/^https:\/\/docs\./);
    }
  });

  it("never puts a client secret in a SPA configuration", () => {
    const config = buildIntegration({
      ...base,
      language: "typescript",
      clientType: "spa",
      clientSecret: null,
    });
    expect(JSON.stringify(config)).not.toContain("clientSecret");
    expect(config.env.AUTH_CLIENT_SECRET).toBeUndefined();
    expect(config.env.VITE_AUTH_CLIENT_ID).toBe("acme-app");
  });

  it("gives a backend client its secret and SDK package", () => {
    const config = buildIntegration({
      ...base,
      language: "python",
      clientType: "backend",
      clientSecret: "s3cret",
    });
    expect(config.env.AUTH_CLIENT_SECRET).toBe("s3cret");
    expect(config.sdk?.package).toBe("auth-ai");
    expect(config.snippet).toContain("client_secret");
  });

  it("falls back to a generic OIDC configuration without a known SDK", () => {
    const config = buildIntegration({
      ...base,
      language: "other",
      clientType: "backend",
      clientSecret: "s3cret",
    });
    expect(config.sdk).toBeNull();
    expect(config.env.AUTH_ISSUER).toBe("https://auth.example.com");
    expect(config.snippet).toContain("authorization_code");
  });
});
