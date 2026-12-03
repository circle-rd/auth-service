import { describe, expect, it } from "vitest";
import {
  assertDeveloperAppSettings,
  assertDeveloperRedirectUris,
} from "./developer-policy.js";

describe("assertDeveloperAppSettings", () => {
  it("accepts the settings a developer application starts with", () => {
    expect(() =>
      assertDeveloperAppSettings({
        allowedScopes: ["openid", "profile", "email", "offline_access"],
        skipConsent: false,
        autoShareRelayModels: false,
        backchannelLogoutUri: null,
        redirectUris: ["https://app.example.com/callback"],
        postLogoutRedirectUris: ["https://app.example.com/"],
      }),
    ).not.toThrow();
  });

  it("keeps the scopes the resource and team flags own", () => {
    expect(() =>
      assertDeveloperAppSettings({
        allowedScopes: [
          "openid",
          "resources:self:manage",
          "organizations:self:manage",
        ],
      }),
    ).not.toThrow();
  });

  it.each([
    ["skipConsent", { skipConsent: true }],
    ["autoShareRelayModels", { autoShareRelayModels: true }],
    [
      "backchannelLogoutUri",
      { backchannelLogoutUri: "https://app.example.com/bc" },
    ],
    ["a wallet scope", { allowedScopes: ["openid", "wallet:self:read"] }],
    ["a gateway scope", { allowedScopes: ["gateway:entitlements:read"] }],
  ])("refuses %s with AUTH_011", (_label, settings) => {
    expect(() => assertDeveloperAppSettings(settings)).toThrow(
      expect.objectContaining({ code: "AUTH_011" }),
    );
  });

  it("refuses an insecure redirect URI with APP_001", () => {
    expect(() =>
      assertDeveloperAppSettings({
        redirectUris: ["http://app.example.com/cb"],
      }),
    ).toThrow(expect.objectContaining({ code: "APP_001" }));
  });
});

describe("assertDeveloperRedirectUris", () => {
  it.each([
    "https://app.example.com/callback",
    "http://localhost:5173/callback",
    "http://127.0.0.1:3000/cb",
    "http://[::1]:3000/cb",
  ])("accepts %s", (uri) => {
    expect(() =>
      assertDeveloperRedirectUris([uri], "redirectUris"),
    ).not.toThrow();
  });

  it.each([
    "http://app.example.com/callback",
    "http://localhost.evil.example/cb",
    "javascript:alert(1)",
    "data:text/html,x",
    "https://user:pass@app.example.com/cb",
    "https://app.example.com/cb#frag",
  ])("refuses %s", (uri) => {
    expect(() => assertDeveloperRedirectUris([uri], "redirectUris")).toThrow(
      expect.objectContaining({ code: "APP_001" }),
    );
  });
});
