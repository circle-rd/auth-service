/**
 * Integration test — the newly templated pages: RP-initiated logout, OAuth
 * consent, password reset request/landing and the device success screen.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  makeAuthServer,
  signUpAndSignIn,
  type AuthServerHandle,
} from "./helpers/server.js";
import { cookiesFromResponse } from "./helpers/email-capture.js";
import { config } from "../config.js";
import { db } from "../db/index.js";
import { applications } from "../db/schema.js";
import { oauthClient } from "../db/auth-schema.js";
import { cleanDb } from "./helpers/db.js";

describe("Templated auth pages (integration)", () => {
  let handle: AuthServerHandle;
  let dir: string;
  let sessionCookie = "";
  const mutableConfig = config as unknown as {
    templatesDir: string | null;
    features: { deviceAuthorization: boolean };
  };
  const originalDir = mutableConfig.templatesDir;
  const originalDevice = mutableConfig.features.deviceAuthorization;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "templated-pages-"));
    mkdirSync(join(dir, "default"), { recursive: true });
    writeFileSync(
      join(dir, "default", "logout.html"),
      '<main data-test="logout"><%= it.LOGOUT_STATE %>|<%= it.CLIENT_SLUG %>|<%= it.CLIENT_NAME %>|<%= it.CLIENT_ICON_URL %>|<%= it.LOGOUT_HEADING %></main>',
    );
    writeFileSync(
      join(dir, "default", "consent.html"),
      '<main data-test="consent"><%= it.CONSENT_INVALID %>|<%= it.CLIENT_NAME %>|<% it.SCOPES.forEach(function (scope) { %><span><%= scope.id %>:<%= scope.label %></span><% }) %></main>',
    );
    writeFileSync(
      join(dir, "default", "forgot-password.html"),
      '<main data-test="forgot"><%= it.CLIENT_NAME %>|<%= it.LOGIN_URL %></main>',
    );
    writeFileSync(
      join(dir, "default", "reset-password.html"),
      '<main data-test="reset"><%= it.RESET_TOKEN %>|<%= it.RESET_ERROR %>|<%= it.LOGIN_URL %></main>',
    );
    mutableConfig.templatesDir = dir;
    mutableConfig.features.deviceAuthorization = true;

    handle = await makeAuthServer();
    await cleanDb();
    await db.insert(applications).values({
      name: "Acme",
      slug: "acme",
      icon: "https://cdn.example.com/acme.png",
    });
    await db.insert(oauthClient).values({
      id: "oc-acme",
      clientId: "acme",
      redirectUris: ["https://app.example.com/callback"],
      postLogoutRedirectUris: ["https://app.example.com/logout/callback"],
      enableEndSession: true,
    });

    const signedIn = await signUpAndSignIn(handle, {
      email: "templated@example.com",
      password: "password-12345",
      name: "Templated",
    });
    sessionCookie = signedIn.cookie;
  });

  afterAll(async () => {
    mutableConfig.templatesDir = originalDir;
    mutableConfig.features.deviceAuthorization = originalDevice;
    await handle.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  it("renders the logout confirmation with the relying-party identity", async () => {
    const res = await handle.app.inject({
      method: "GET",
      url: "/api/auth/oauth2/end-session?client_id=acme",
      headers: { cookie: sessionCookie, accept: "text/html" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain('data-test="logout"');
    expect(res.body).toContain(
      "confirm|acme|Acme|https://cdn.example.com/acme.png|Sign out?",
    );
    expect(res.body).not.toContain("data-oidc-logout-confirmation");
    expect(String(res.headers["content-security-policy"])).toContain(
      "frame-ancestors 'none'",
    );
  });

  it("adds the hint audience as client_id before the logout confirmation", async () => {
    const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ aud: "acme" })).toString("base64url");
    const hint = `${header}.${payload}.sig`;
    const callback = encodeURIComponent(
      "https://app.example.com/logout/callback",
    );

    const initial = await handle.app.inject({
      method: "GET",
      url: `/api/auth/oauth2/end-session?post_logout_redirect_uri=${callback}&id_token_hint=${hint}`,
      headers: { cookie: sessionCookie, accept: "text/html" },
    });

    expect(initial.statusCode).toBe(302);
    expect(initial.headers.location).toContain("client_id=acme");

    const confirmation = await handle.app.inject({
      method: "GET",
      url: String(initial.headers.location),
      headers: { cookie: sessionCookie, accept: "text/html" },
    });

    expect(confirmation.statusCode).toBe(200);
    expect(confirmation.body).toContain(
      "confirm|acme|Acme|https://cdn.example.com/acme.png|Sign out?",
    );
  });

  it("keeps the protocol JSON response untouched for non-browser clients", async () => {
    const res = await handle.app.inject({
      method: "GET",
      url: "/api/auth/oauth2/end-session",
      headers: { cookie: sessionCookie, accept: "application/json" },
    });

    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.body).not.toContain('data-test="logout"');
  });

  it("renders the device success screen with its countdown", async () => {
    const res = await handle.app.inject({
      method: "GET",
      url: "/device",
      headers: { cookie: sessionCookie },
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('id="success-view"');
    expect(res.body).toContain("Device connected");
    expect(res.body).toContain('id="progress-bar"');
    expect(res.body).toContain("AUTO_CLOSE_SECONDS = Number('5')");
  });

  it("renders the templated success page after confirmation", async () => {
    const confirmation = await handle.app.inject({
      method: "GET",
      url: "/api/auth/oauth2/end-session",
      headers: { cookie: sessionCookie, accept: "text/html" },
    });
    expect(confirmation.statusCode).toBe(200);
    const confirmationCookies = cookiesFromResponse(
      confirmation.headers["set-cookie"],
    );

    const confirmed = await handle.app.inject({
      method: "POST",
      url: "/api/auth/oauth2/end-session/confirm",
      payload: "action=confirm",
      headers: {
        cookie: `${sessionCookie}; ${confirmationCookies}`,
        "content-type": "application/x-www-form-urlencoded",
        accept: "text/html",
      },
    });

    expect(confirmed.statusCode).toBe(200);
    expect(confirmed.body).toContain('data-test="logout"');
    expect(confirmed.body).toContain("success|");
    expect(confirmed.body).toContain("Signed out");
  });

  it("redirects to the registered post-logout URI after confirmation", async () => {
    const confirmation = await handle.app.inject({
      method: "GET",
      url:
        "/api/auth/oauth2/end-session?client_id=acme&post_logout_redirect_uri=" +
        encodeURIComponent("https://app.example.com/logout/callback"),
      headers: { cookie: sessionCookie, accept: "text/html" },
    });
    expect(confirmation.statusCode).toBe(200);
    const confirmationCookies = cookiesFromResponse(
      confirmation.headers["set-cookie"],
    );

    const confirmed = await handle.app.inject({
      method: "POST",
      url: "/api/auth/oauth2/end-session/confirm",
      payload: "action=confirm",
      headers: {
        cookie: `${sessionCookie}; ${confirmationCookies}`,
        "content-type": "application/x-www-form-urlencoded",
        accept: "text/html",
      },
    });

    expect(confirmed.statusCode).toBe(302);
    expect(confirmed.headers.location).toBe(
      "https://app.example.com/logout/callback",
    );
  });

  it("renders the consent page with labelled scopes", async () => {
    const res = await handle.app.inject({
      method: "GET",
      url: "/oauth2/consent?client_id=acme&scope=openid%20profile&sig=abc",
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('data-test="consent"');
    expect(res.body).toContain("false|Acme|");
    expect(res.body).toContain("openid:Verify your identity");
    expect(res.body).toContain("profile:Read your profile (name, avatar)");
  });

  it("marks a consent request without a signature as invalid", async () => {
    const res = await handle.app.inject({
      method: "GET",
      url: "/oauth2/consent?client_id=acme&scope=openid",
    });

    expect(res.body).toContain("true|Acme|");
  });

  it("renders the forgot-password page with the application name", async () => {
    const res = await handle.app.inject({
      method: "GET",
      url: "/forgot-password?client_id=acme&sig=abc",
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('data-test="forgot"');
    expect(res.body).toContain("Acme|");
  });

  it("renders the reset-password page with the token and callback error", async () => {
    const res = await handle.app.inject({
      method: "GET",
      url: "/reset-password/token-123?error=INVALID_TOKEN",
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('data-test="reset"');
    expect(res.body).toContain("token-123|INVALID_TOKEN|");
  });

});
