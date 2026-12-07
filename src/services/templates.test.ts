import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderAuthPage } from "./templates.js";

// The built-in login/register templates are used (no external templates dir).
const NO_EXTERNAL_DIR = null;
const BUILTIN_TEMPLATES_DIR = fileURLToPath(
  new URL("../../templates", import.meta.url),
);

describe("renderAuthPage external volume without default/", () => {
  it("falls back to the built-in page when the volume only holds per-app overrides", () => {
    const dir = mkdtempSync(join(tmpdir(), "auth-pages-test-"));
    try {
      mkdirSync(join(dir, "my-app"), { recursive: true });
      writeFileSync(join(dir, "my-app", "login.html"), "<p>custom login</p>");
      const vars = {
        actionUrl: "/a",
        redirectTo: "/r",
        appSlug: "my-app",
        authUrl: "https://auth.example.com",
      };

      expect(renderAuthPage("login", vars, "my-app", dir)).toContain(
        "custom login",
      );
      // register.html is not overridden and the volume has no default/ dir.
      const fallback = renderAuthPage("register", vars, "my-app", dir);
      expect(fallback).toContain("https://auth.example.com");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("renderAuthPage", () => {
  describe("variable substitution", () => {
    it("substitutes all standard variables", () => {
      const html = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/dashboard",
          appSlug: "my-app",
          authUrl: "https://auth.example.com",
        },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).toContain("/api/auth/sign-in/email");
      expect(html).toContain("/dashboard");
      expect(html).toContain("https://auth.example.com");
    });

    it("renders empty OAUTH_QUERY when oauthQuery is not provided", () => {
      const html = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/",
          appSlug: "",
          authUrl: "https://auth.example.com",
        },
        null,
        NO_EXTERNAL_DIR,
      );

      // The placeholder must be replaced (not left as literal {{OAUTH_QUERY}})
      expect(html).not.toContain("{{OAUTH_QUERY}}");
      // The hidden input should carry an empty value
      expect(html).toContain('name="oauthQuery" value=""');
    });

    it("renders OAUTH_QUERY when oauthQuery is provided", () => {
      const rawQs =
        "response_type=code&client_id=my-app&redirect_uri=https%3A%2F%2Fapp.example.com%2Fcallback&scope=openid&exp=9999999999&sig=abc123";

      const html = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/",
          appSlug: "my-app",
          authUrl: "https://auth.example.com",
          oauthQuery: rawQs,
        },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).not.toContain("{{OAUTH_QUERY}}");
      // The raw query string should appear HTML-escaped in the value attribute.
      // "&" becomes "&amp;" so "scope=openid&exp" → "scope=openid&amp;exp"
      expect(html).toContain("scope=openid&amp;exp=9999999999");
    });

    it("HTML-escapes oauthQuery special characters", () => {
      const html = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/",
          appSlug: "",
          authUrl: "https://auth.example.com",
          oauthQuery: 'a=1&b=<script>"',
        },
        null,
        NO_EXTERNAL_DIR,
      );

      // The dangerous chars must be escaped
      expect(html).not.toContain("<script>");
      expect(html).toContain("&lt;script&gt;");
      expect(html).toContain("&quot;");
    });

    it("renders empty ERROR_MESSAGE when errorMessage is not provided", () => {
      const html = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/",
          appSlug: "",
          authUrl: "https://auth.example.com",
        },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).not.toContain("{{ERROR_MESSAGE}}");
    });

    it("renders errorMessage when provided", () => {
      const html = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/",
          appSlug: "",
          authUrl: "https://auth.example.com",
          errorMessage: "Invalid credentials",
        },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).toContain("Invalid credentials");
    });
  });

  describe("register page", () => {
    it("includes oauthQuery hidden input", () => {
      const rawQs = "client_id=app&sig=xyz";
      const html = renderAuthPage(
        "register",
        {
          actionUrl: "/api/auth/sign-up/email",
          redirectTo: "/",
          appSlug: "app",
          authUrl: "https://auth.example.com",
          oauthQuery: rawQs,
        },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).not.toContain("{{OAUTH_QUERY}}");
      expect(html).toContain('name="oauthQuery"');
      expect(html).toContain("client_id=app&amp;sig=xyz");
    });
  });

  describe("per-application template override", () => {
    it("falls back to built-in template when appSlug has no override", () => {
      // No external dir means built-in is always used regardless of appSlug
      const html = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/",
          appSlug: "nonexistent-app",
          authUrl: "https://auth.example.com",
        },
        "nonexistent-app",
        NO_EXTERNAL_DIR,
      );

      expect(html).toContain("</html>");
    });
  });

  describe("email-verified confirmation page", () => {
    const baseVars = {
      actionUrl: "/api/auth/sign-in/email",
      redirectTo: "/",
      appSlug: "",
      authUrl: "https://auth.example.com",
    };

    it("tells the two flows apart from the status marker", () => {
      const activated = renderAuthPage(
        "email-verified",
        { ...baseVars, confirmationStatus: "activated" },
        null,
        NO_EXTERNAL_DIR,
      );
      const updated = renderAuthPage(
        "email-verified",
        { ...baseVars, confirmationStatus: "updated" },
        null,
        NO_EXTERNAL_DIR,
      );

      // Distinct wording per flow, and neither carries the other's label.
      expect(activated).toContain("Account activated");
      expect(activated).not.toContain("Email address updated");
      expect(updated).toContain("Email address updated");
      expect(updated).not.toContain("Account activated");
    });

    it("renders the neutral wording when no status is supplied", () => {
      const html = renderAuthPage(
        "email-verified",
        baseVars,
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).toContain("Email confirmed");
      // The status variable is empty, never a raw query echo.
      expect(html).not.toContain("ACTIVATED");
    });

    it("links to the sign-in page and never to a protected area", () => {
      const html = renderAuthPage(
        "email-verified",
        { ...baseVars, loginUrl: "/login" },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).toContain('href="/login"');
      expect(html).not.toContain("/profile");
    });

    it("honours a per-application override of the confirmation page", () => {
      const dir = mkdtempSync(join(tmpdir(), "auth-pages-test-"));
      try {
        mkdirSync(join(dir, "my-app"), { recursive: true });
        writeFileSync(
          join(dir, "my-app", "email-verified.html"),
          "<p>custom <%= it.CONFIRMATION_HEADING %></p>",
        );

        const html = renderAuthPage(
          "email-verified",
          { ...baseVars, appSlug: "my-app", confirmationStatus: "activated" },
          "my-app",
          dir,
        );

        expect(html).toContain("custom Account activated");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("allowRegister substitution", () => {
    it("injects ALLOW_REGISTER as the boolean literal true", () => {
      const html = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/",
          appSlug: "",
          authUrl: "https://auth.example.com",
          allowRegister: true,
        },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).not.toContain("{{ALLOW_REGISTER}}");
      expect(html).toContain("const allowRegister = true");
      expect(html).not.toContain("const allowRegister = 'true'");
    });

    it("injects ALLOW_REGISTER as the boolean literal false", () => {
      const html = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/",
          appSlug: "",
          authUrl: "https://auth.example.com",
          allowRegister: false,
        },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).not.toContain("{{ALLOW_REGISTER}}");
      expect(html).toContain("const allowRegister = false");
    });

    it("defaults ALLOW_REGISTER to the boolean true when allowRegister is omitted", () => {
      const html = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/",
          appSlug: "",
          authUrl: "https://auth.example.com",
          // allowRegister intentionally omitted
        },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).not.toContain("{{ALLOW_REGISTER}}");
      expect(html).toContain("const allowRegister = true");
    });
  });

  describe("error page", () => {
    const errorVars = {
      actionUrl: "",
      redirectTo: "",
      appSlug: "",
      authUrl: "https://auth.example.com",
    };

    it("renders the copy for a known error code", () => {
      const html = renderAuthPage(
        "error",
        { ...errorVars, errorCode: "REGISTRATION_CLOSED" },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).toContain("Registration is not available");
      expect(html).toContain("Registration closed");
      expect(html).toContain("Back to sign in");
    });

    it("falls back to neutral copy for an unknown code", () => {
      const html = renderAuthPage(
        "error",
        { ...errorVars, errorCode: "some_unexpected_value" },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).toContain("Something went wrong");
    });

    it("HTML-escapes the provider error description", () => {
      const html = renderAuthPage(
        "error",
        {
          ...errorVars,
          errorCode: "access_denied",
          errorDescription: '<script>alert("x")</script>',
        },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).not.toContain("<script>alert");
      expect(html).toContain("&lt;script&gt;");
    });

    it("honours a per-application override of the error page", () => {
      const dir = mkdtempSync(join(tmpdir(), "auth-pages-test-"));
      try {
        mkdirSync(join(dir, "my-app"), { recursive: true });
        writeFileSync(
          join(dir, "my-app", "error.html"),
          "<p>custom <%= it.ERROR_HEADING %></p>",
        );

        const html = renderAuthPage(
          "error",
          { ...errorVars, appSlug: "my-app", errorCode: "access_denied" },
          "my-app",
          dir,
        );

        expect(html).toContain("custom Access denied");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("invitation template script safety", () => {
    it("serialises dynamic values for the inline script instead of HTML-escaping them", () => {
      const html = renderAuthPage(
        "accept-invitation",
        {
          actionUrl: "/api/registration/organization-invitation/complete",
          acceptUrl: "/api/registration/organization-invitation/accept",
          socialUrl: "/api/registration/organization-invitation/social",
          redirectTo: "",
          appSlug: "",
          authUrl: "https://auth.example.com",
          appName: "Auth",
          invitationKind: "organization" as const,
          invitationId: "inv-1",
          targetName: "Acme & </script><img src=x>",
          email: "user@example.com",
          sessionEmail: "user&admin@example.com",
          sessionMatches: true,
          hasAccount: true,
          loginUrl: "/login",
          socialProvidersJson: "[]",
        },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).not.toContain("</script><img src=x>");
      expect(html).toContain("\\u0026");
      expect(html).toContain("\\u003c/script\\u003e");
      expect(html).toContain("\\u003cimg src=x\\u003e");
    });
  });

  describe("social provider variables", () => {
    it("exposes the narrowed and full provider lists separately", () => {
      const html = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/",
          appSlug: "",
          authUrl: "https://auth.example.com",
          socialProvidersJson: JSON.stringify(["github"]),
          socialProvidersAllJson: JSON.stringify(["github", "google"]),
        },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).toContain('["github"]');
      expect(html).toContain('["github","google"]');
    });

    it("defaults the full list to the narrowed list when omitted", () => {
      const html = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/",
          appSlug: "",
          authUrl: "https://auth.example.com",
          socialProvidersJson: JSON.stringify(["google"]),
        },
        null,
        NO_EXTERNAL_DIR,
      );

      expect(html).toContain('["google"]');
      expect(html).not.toContain("SOCIAL_PROVIDERS_ALL_JSON");
    });
  });

  describe("demo-mode login banner placement", () => {
    it("renders after the subtitle and before the login card", () => {
      const html = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/",
          appSlug: "test-app",
          authUrl: "https://auth.example.com",
          demoMode: true,
        },
        "test-app",
        BUILTIN_TEMPLATES_DIR,
      );
      const subtitleStart = html.indexOf('id="subtitle"');
      const subtitleEnd = html.indexOf("</p>", subtitleStart) + "</p>".length;
      const bannerStart = html.indexOf("DEMO MODE");
      const cardStart = html.indexOf('<div class="card">', subtitleEnd);

      expect(subtitleStart).toBeGreaterThanOrEqual(0);
      expect(bannerStart).toBeGreaterThan(subtitleEnd);
      expect(cardStart).toBeGreaterThan(bannerStart);
    });
  });

  describe("public journey templates", () => {
    const base = {
      actionUrl: "",
      redirectTo: "/",
      appSlug: "acme",
      authUrl: "https://auth.example.com",
      clientSlug: "acme",
      clientName: "Acme",
      clientIconUrl: "https://cdn.example.com/acme.png",
    };

    it("renders the logout states without the plugin markup", () => {
      const confirm = renderAuthPage(
        "logout",
        {
          ...base,
          logoutState: "confirm",
          logoutHeading: "Sign out?",
          logoutMessage: "End this session?",
          logoutConfirmUrl: "/api/auth/oauth2/end-session/confirm",
        },
        "acme",
        BUILTIN_TEMPLATES_DIR,
      );
      expect(confirm).toContain(
        'action="/api/auth/oauth2/end-session/confirm"',
      );
      expect(confirm).toContain('value="confirm"');
      expect(confirm).toContain("Acme");
      expect(confirm).not.toContain("data-oidc-logout");

      const success = renderAuthPage(
        "logout",
        {
          ...base,
          logoutState: "success",
          logoutHeading: "Signed out",
          logoutMessage: "You have been signed out.",
        },
        "acme",
        BUILTIN_TEMPLATES_DIR,
      );
      expect(success).toContain("Signed out");
      expect(success).toContain("Sign in again");

      const error = renderAuthPage(
        "logout",
        {
          ...base,
          logoutState: "error",
          logoutHeading: "Logout failed",
          logoutMessage: "Try again.",
        },
        "acme",
        BUILTIN_TEMPLATES_DIR,
      );
      expect(error).toContain("Logout failed");
      expect(error).toContain("Back to sign in");
    });

    it("renders the consent page with scopes", () => {
      const html = renderAuthPage(
        "consent",
        {
          ...base,
          oauthQuery: "client_id=acme&scope=openid&sig=abc",
          pageData: {
            CONSENT_INVALID: false,
            SCOPES: [
              { id: "openid", label: "Verify your identity" },
              { id: "profile", label: "Read your profile" },
            ],
          },
        },
        "acme",
        BUILTIN_TEMPLATES_DIR,
      );

      expect(html).toContain("Authorization request");
      expect(html).toContain("Verify your identity");
      expect(html).toContain("Read your profile");
      expect(html).toContain("/api/auth/oauth2/consent");
    });

    it("renders the password reset request and landing pages", () => {
      const forgot = renderAuthPage(
        "forgot-password",
        { ...base, loginUrl: "/login" },
        "acme",
        BUILTIN_TEMPLATES_DIR,
      );
      expect(forgot).toContain("Reset your password");
      expect(forgot).toContain("/api/auth/request-password-reset");

      const reset = renderAuthPage(
        "reset-password",
        {
          ...base,
          loginUrl: "/login",
          resetToken: "token-123",
          resetError: "",
        },
        "acme",
        BUILTIN_TEMPLATES_DIR,
      );
      expect(reset).toContain("Choose a new password");
      expect(reset).toContain('id="reset-token" value="token-123"');
      expect(reset).toContain("/api/auth/reset-password");
    });

    it("keeps passkey MFA inside the template flow", () => {
      const login = renderAuthPage(
        "login",
        {
          actionUrl: "/api/auth/sign-in/email",
          redirectTo: "/",
          appSlug: "acme",
          authUrl: "https://auth.example.com",
        },
        null,
        BUILTIN_TEMPLATES_DIR,
      );
      expect(login).not.toContain("/auth?");
      expect(login).toContain("/two-factor");

      const twoFactor = renderAuthPage(
        "two-factor",
        {
          actionUrl: "",
          redirectTo: "/",
          appSlug: "acme",
          authUrl: "https://auth.example.com",
        },
        null,
        BUILTIN_TEMPLATES_DIR,
      );
      expect(twoFactor).not.toContain("/auth?");
      expect(twoFactor).toContain("/api/auth/mfa/passkey/options");
      expect(twoFactor).toContain(
        "/api/auth/mfa/passkey/verify-authentication",
      );
    });
  });

  function assertInlineScriptsParse(html: string): void {
    const withoutComments = html.replace(/<!--[\s\S]*?-->/g, "");
    const scripts = Array.from(
      withoutComments.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g),
    );
    for (const match of scripts) {
      const source = match[1] ?? "";
      if (!source.trim()) continue;
      expect(() => new Function(source)).not.toThrow();
    }
  }

  describe("application template sets", () => {
    const apps = ["raiversed", "gine", "vandal-app", "mcp-central"];
    const base = {
      actionUrl: "/api/auth/sign-in/email",
      redirectTo: "/",
      appSlug: "acme",
      authUrl: "https://auth.example.com",
      appName: "Acme",
      logoUrl: "https://cdn.example.com/logo.svg",
      logoDarkUrl: "https://cdn.example.com/logo-dark.svg",
      email: "user@example.com",
      oauthQuery: "client_id=acme&sig=abc",
      clientSlug: "acme",
      clientName: "Acme",
      clientIconUrl: "https://cdn.example.com/acme.png",
      logoutState: "confirm" as const,
      logoutHeading: "Sign out?",
      logoutMessage: "End this session?",
      logoutConfirmUrl: "/api/auth/oauth2/end-session/confirm",
      resetToken: "token-123",
      resetError: "",
      deviceAutoCloseSeconds: 5,
      targetName: "Acme",
      inviterName: "Ada",
      invitationRole: "member",
      sessionEmail: "user@example.com",
      sessionMatches: true,
      hasAccount: true,
      acceptUrl: "/api/invitations/accept",
      socialUrl: "/api/invitations/social",
      invitationToken: "invite-token",
      invitationKind: "organization" as const,
      invitationId: "invite-id",
      pageData: {
        SCOPES: [{ id: "openid", label: "Verify your identity" }],
        CONSENT_INVALID: false,
        CARD: null,
        CARD_AVAILABLE: true,
        APPLICATION_ID: "app-1",
        APPLICATION_NAME: "Acme",
        BILLING_PORTAL_AVAILABLE: false,
        PLANS: [],
        FEATURES: [],
        HAS_FEATURES: false,
        INVOICES: [],
        HAS_INVOICES: false,
        NEXT_CURSOR: null,
        LOCALE: "en",
        PERIOD_START: "2026-01-01",
        RETURN_TO: "",
        ALLOW_REGISTER: true,
      },
    };

    const pages = [
      "login",
      "register",
      "two-factor",
      "device",
      "verify-email",
      "email-verified",
      "select-org",
      "complete-registration",
      "accept-invitation",
      "error",
      "logout",
      "consent",
      "forgot-password",
      "reset-password",
      "subscribe",
      "invoices",
      "billing-usage",
      "card",
    ] as const;

    for (const app of apps) {
      for (const page of pages) {
        it(`renders ${app}/${page}`, () => {
          const html = renderAuthPage(page, base, app, BUILTIN_TEMPLATES_DIR);
          expect(html.length).toBeGreaterThan(100);
          assertInlineScriptsParse(html);
          if (page === "login") {
            expect(html).not.toContain("/auth?");
            expect(html).toContain("/two-factor");
          }
          if (page === "two-factor") {
            expect(html).not.toContain("/auth?");
            expect(html).not.toContain("redirectAfterMfa");
            expect(html).toContain("/api/auth/mfa/passkey/options");
            expect(html).toContain(
              "/api/auth/mfa/passkey/verify-authentication",
            );
          }
          if (page === "device") {
            expect(html).toContain("showSuccess");
            expect(html).toContain("AUTO_CLOSE_SECONDS");
          }
        });
      }
    }
  });
});
