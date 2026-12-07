import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  readdirSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderEmail, resolveEmailTemplate } from "./email-templates.js";

describe("renderEmail", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "email-templates-test-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function writeTemplate(
    appSlug: string | null,
    name: string,
    content: string,
  ): void {
    const base = appSlug
      ? join(dir, appSlug, "emails")
      : join(dir, "default", "emails");
    mkdirSync(base, { recursive: true });
    writeFileSync(join(base, `${name}.eml`), content);
  }

  it("renders subject, html, and text sections with Eta", () => {
    writeTemplate(
      null,
      "welcome",
      `---
subject: Hello <%= it.name %>
---
<p>Welcome <%= it.name %>!</p>
===TEXT===
Welcome <%= it.name %>!
`,
    );

    const out = renderEmail("welcome", { name: "Alice" }, null, dir);
    expect(out.subject).toBe("Hello Alice");
    expect(out.html).toContain("Welcome Alice!");
    expect(out.text).toBe("Welcome Alice!");
  });

  it("HTML-escapes user-supplied values in the html section", () => {
    writeTemplate(
      null,
      "esc",
      `---
subject: x
---
<p><%= it.payload %></p>
===TEXT===
<%= it.payload %>
`,
    );

    const out = renderEmail("esc", { payload: "<img onerror=x>" }, null, dir);
    expect(out.html).toContain("&lt;img onerror=x&gt;");
    // The text part is not HTML: values are inserted as they are.
    expect(out.text).toContain("<img onerror=x>");
  });

  it("does not HTML-escape the subject line or the text part", () => {
    writeTemplate(
      null,
      "names",
      `---
subject: Hello <%= it.name %>
---
<p><%= it.name %></p>
===TEXT===
Hi <%= it.name %>
`,
    );

    const out = renderEmail("names", { name: "AT&T O'Brien" }, null, dir);
    expect(out.subject).toBe("Hello AT&T O'Brien");
    expect(out.text).toBe("Hi AT&T O'Brien");
    expect(out.html).toContain("AT&amp;T O&#39;Brien");
  });

  it.each(["../escape", "a/b", "UPPER", "tenant.a", ""])(
    "never resolves an override for the unsafe slug %j",
    (slug) => {
      const outside = join(dir, "..", "escape", "emails");
      mkdirSync(outside, { recursive: true });
      writeFileSync(
        join(outside, "verify-email.eml"),
        "---\nsubject: Escaped\n---\n<p>escaped</p>\n",
      );
      try {
        const resolved = resolveEmailTemplate("verify-email", slug, dir);
        expect(resolved).not.toContain("escape");
        expect(resolved).toContain("verify-email.eml");
      } finally {
        rmSync(join(dir, "..", "escape"), { recursive: true, force: true });
      }
    },
  );

  it("falls back to a plain-text version of the HTML when text section is missing", () => {
    writeTemplate(
      null,
      "no-text",
      `---
subject: x
---
<p>Hello <strong><%= it.name %></strong>!</p>
`,
    );

    const out = renderEmail("no-text", { name: "Bob" }, null, dir);
    expect(out.text).toContain("Hello Bob!");
    expect(out.text).not.toContain("<strong>");
  });

  it("prefers per-app override over default", () => {
    writeTemplate(
      null,
      "verify-email",
      `---
subject: Default subject
---
<p>default</p>
`,
    );
    writeTemplate(
      "tenant-a",
      "verify-email",
      `---
subject: Tenant A subject
---
<p>tenant a</p>
`,
    );

    const def = renderEmail("verify-email", {}, null, dir);
    const tenant = renderEmail("verify-email", {}, "tenant-a", dir);
    expect(def.subject).toBe("Default subject");
    expect(tenant.subject).toBe("Tenant A subject");
    expect(tenant.html).toContain("tenant a");
  });

  it("falls back to the built-in template when the mounted volume has no default/ directory", () => {
    // Typical deployment: TEMPLATES_DIR mounts a volume holding only per-app
    // overrides. Templates that are not overridden must still resolve.
    writeTemplate(
      "tenant-a",
      "magic-link",
      `---
subject: Tenant A magic link
---
<p>tenant a</p>
`,
    );

    const overridden = renderEmail("magic-link", {}, "tenant-a", dir);
    expect(overridden.subject).toBe("Tenant A magic link");

    const fallback = renderEmail(
      "verify-email",
      { appName: "Test", url: "https://x.test/v", expiresInHours: 1 },
      "tenant-a",
      dir,
    );
    expect(fallback.subject).toContain("Test");
    expect(fallback.html).toContain("https://x.test/v");
  });

  it("falls back to built-in template when no override exists", () => {
    // No external dir, no override — should resolve the bundled built-in.
    const out = renderEmail(
      "verify-email",
      { appName: "Test", url: "https://x.test/verify", expiresInHours: 1 },
      null,
      null,
    );
    expect(out.subject).toContain("Test");
    expect(out.html).toContain("https://x.test/verify");
    expect(out.text).toContain("https://x.test/verify");
  });

  it("wraps built-in templates with the branded shell, preheader and CID logo", () => {
    const out = renderEmail(
      "verify-email",
      {
        appName: "Test",
        email: "a@test.dev",
        url: "https://x.test/verify",
        expiresInHours: 1,
        hasLogo: true,
        logoCid: "app-logo",
      },
      null,
      null,
    );
    expect(out.html).toContain("<!DOCTYPE html>");
    expect(out.html).toContain(
      "Confirm your email address to finish setting up your account.",
    );
    expect(out.html).toContain("cid:app-logo");
    expect(out.html).toContain("background-color:#2563eb");
    expect(out.html).not.toMatch(/<link\b/i);
    expect(out.html).not.toMatch(/<img[^>]+src="https?:/i);
  });

  it.each([
    ["verify-email", { expiresInHours: 1 }],
    ["reset-password", { expiresInHours: 1 }],
    ["magic-link", { expiresInMinutes: 15 }],
    ["email-otp", { otp: "123456", type: "sign-in", expiresInMinutes: 5 }],
    ["change-email", { newEmail: "new@example.com", expiresInHours: 1 }],
    ["org-invitation", { inviterName: "Ada", orgName: "Acme", role: "admin" }],
    ["registration-invitation", { inviterName: "Ada", expiresInHours: 72 }],
    [
      "wallet-auto-topup-disabled",
      { reason: "payment_failed", amount: "€10.00" },
    ],
    [
      "application-access-granted",
      {
        inviterName: "Ada",
        appName: "App A",
      },
    ],
    [
      "resource-invitation",
      {
        inviterName: "Ada",
        expiresInHours: 72,
        ownerAppName: "App A",
        planName: "free",
        resourceName: "Model A",
      },
    ],
  ] as const)("renders the built-in %s template", (name, vars) => {
    const out = renderEmail(
      name,
      {
        appName: "Test",
        email: "a@test.dev",
        url: "https://x.test/action",
        authUrl: "https://x.test",
        ...vars,
      },
      null,
      null,
    );
    expect(out.subject.length).toBeGreaterThan(0);
    expect(out.html).toContain("<!DOCTYPE html>");
    if (name !== "email-otp") {
      expect(out.html).toContain("https://x.test/action");
      expect(out.text).toContain("https://x.test/action");
    }
  });

  it("throws when the template is missing required frontmatter", () => {
    writeTemplate(null, "broken", `Hello world`);
    expect(() => renderEmail("broken", {}, null, dir)).toThrow(
      /missing the YAML frontmatter/i,
    );
  });

  it("throws when subject is missing", () => {
    writeTemplate(
      null,
      "no-subject",
      `---
from: foo@bar
---
<p>body</p>
`,
    );
    expect(() => renderEmail("no-subject", {}, null, dir)).toThrow(
      /missing a "subject"/i,
    );
  });

  it("resolveEmailTemplate throws a descriptive error for unknown names", () => {
    expect(() => resolveEmailTemplate("does-not-exist", null, null)).toThrow(
      /No email template found/,
    );
  });
});

const applicationEmailSets = (() => {
  const root = fileURLToPath(new URL("../../templates", import.meta.url));
  const cases: Array<{ app: string; file: string }> = [];
  for (const app of ["raiversed", "gine", "vandal-app", "mcp-central"]) {
    const dir = join(root, app, "emails");
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir)) {
      if (file.endsWith(".eml")) cases.push({ app, file });
    }
  }
  return { root, cases };
})();

// Per-app template sets are gitignored (local branding only); skip when absent (e.g. CI).
describe.skipIf(applicationEmailSets.cases.length === 0)(
  "application email sets",
  () => {
    const root = applicationEmailSets.root;
    const vars = {
      appName: "Acme",
      appSlug: "acme",
      authUrl: "https://auth.example.com",
      supportEmail: "support@example.com",
      logoUrl: "",
      hasLogo: false,
      logoCid: "",
      url: "https://auth.example.com/action",
      email: "user@example.com",
      newEmail: "new@example.com",
      otp: "123456",
      expiresInHours: 24,
      expiresInMinutes: 10,
      inviterName: "Ada",
      organizationName: "Acme Org",
      orgName: "Acme Org",
      domain: "example.com",
      role: "member",
      ownerAppName: "Acme",
      resourceName: "Project",
      planName: "Pro",
      amount: "$10",
      reason: "card_declined",
      type: "invitation",
    };

    for (const { app, file } of applicationEmailSets.cases) {
      it(`renders ${app}/${file}`, () => {
        const out = renderEmail(file.slice(0, -4), vars, app, root);
        expect(out.subject.length).toBeGreaterThan(0);
        expect(out.html.length).toBeGreaterThan(100);
        expect(out.text.length).toBeGreaterThan(20);
      });
    }
  },
);
