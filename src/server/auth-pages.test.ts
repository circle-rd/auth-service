import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestApp } from "../tests/helpers/app.js";
import { config } from "../config.js";
import type { FastifyInstance } from "fastify";

const { mockResolve } = vi.hoisted(() => ({ mockResolve: vi.fn() }));

vi.mock("../services/client-application.js", () => ({
  loadApplicationForClient: vi.fn(),
  resolveApplicationForClient: mockResolve,
}));
vi.mock("../auth.js", () => ({ auth: { api: {} } }));
vi.mock("../db/index.js", () => ({ db: {} }));

const { registerAuthPages } = await import("./auth-pages.js");
const { createSpaFallback, registerStaticFrontend } = await import("./spa.js");

describe("registerAuthPages", () => {
  let app: FastifyInstance;
  let templatesDir: string;
  let frontendDist: string;
  const mutableConfig = config as unknown as {
    templatesDir: string | null;
  };
  const originalTemplatesDir = mutableConfig.templatesDir;

  const writeTemplate = (slug: string, page: string, body: string) => {
    mkdirSync(join(templatesDir, slug), { recursive: true });
    writeFileSync(join(templatesDir, slug, `${page}.html`), body);
  };

  beforeAll(async () => {
    templatesDir = mkdtempSync(join(tmpdir(), "auth-pages-unit-"));
    writeTemplate("default", "login", "<p>default-login</p>");
    writeTemplate("default", "error", "<p>default-error</p>");
    writeTemplate("broken-app", "login", "<p>other-login</p>");
    writeTemplate("broken-app", "error", "<p>other-error</p>");
    writeTemplate("linked-app", "login", "<p>linked-login</p>");
    writeTemplate("linked-app", "error", "<p>linked-error</p>");
    writeTemplate("legacy", "login", "<p>legacy-login</p>");
    writeTemplate("legacy", "error", "<p>legacy-error</p>");

    frontendDist = mkdtempSync(join(tmpdir(), "auth-pages-unit-dist-"));
    writeFileSync(
      join(frontendDist, "index.html"),
      "<!doctype html><title>SPA</title>",
    );

    app = createTestApp();
    await registerStaticFrontend(app, frontendDist);
    registerAuthPages(app, {
      frontendDist,
      sendSpaFallback: createSpaFallback(app, frontendDist),
    });
    await app.ready();
  });

  afterAll(async () => {
    mutableConfig.templatesDir = originalTemplatesDir;
    await app.close();
    rmSync(templatesDir, { recursive: true, force: true });
    rmSync(frontendDist, { recursive: true, force: true });
  });

  beforeEach(() => {
    mockResolve.mockReset();
    mutableConfig.templatesDir = templatesDir;
  });

  it("does not select another application's template for a broken link", async () => {
    mockResolve.mockResolvedValue({ kind: "rejected" });

    const res = await app.inject({
      method: "GET",
      url: "/login?client_id=broken-app",
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("default-login");
    expect(res.body).not.toContain("other-login");
  });

  it("uses the resolved application slug as the template for a linked client", async () => {
    mockResolve.mockResolvedValue({
      kind: "resolved",
      application: {
        slug: "linked-app",
        allowRegister: true,
        demoMode: false,
        enabledSocialProviders: [],
      },
    });

    const res = await app.inject({
      method: "GET",
      url: "/login?client_id=some-linked-client",
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("linked-login");
  });

  it("keeps the client id template fallback when the link key is absent", async () => {
    mockResolve.mockResolvedValue({ kind: "unlinked" });

    const res = await app.inject({
      method: "GET",
      url: "/login?client_id=legacy",
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("legacy-login");
  });

  it("does not select another application's error template for a broken link", async () => {
    mockResolve.mockResolvedValue({ kind: "rejected" });

    const res = await app.inject({
      method: "GET",
      url: "/error?error=access_denied&client_id=broken-app",
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("default-error");
    expect(res.body).not.toContain("other-error");
  });

  it("uses the resolved application slug for the error template of a linked client", async () => {
    mockResolve.mockResolvedValue({
      kind: "resolved",
      application: { slug: "linked-app" },
    });

    const res = await app.inject({
      method: "GET",
      url: "/error?error=access_denied&client_id=some-linked-client",
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("linked-error");
  });

  it("keeps the client id fallback for the error template when the link key is absent", async () => {
    mockResolve.mockResolvedValue({ kind: "unlinked" });

    const res = await app.inject({
      method: "GET",
      url: "/error?error=access_denied&client_id=legacy",
    });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("legacy-error");
  });

  it("serves the SPA fallback when the error-page application lookup fails", async () => {
    mockResolve.mockRejectedValue(new Error("database unavailable"));

    const res = await app.inject({
      method: "GET",
      url: "/error?error=access_denied&client_id=some-client",
    });

    expect(mockResolve).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("SPA");
  });

  it("does not query the database in SPA mode", async () => {
    mutableConfig.templatesDir = null;
    mockResolve.mockRejectedValue(new Error("database unavailable"));

    const res = await app.inject({
      method: "GET",
      url: "/error?error=access_denied&client_id=some-client",
    });

    expect(mockResolve).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("SPA");
  });
});
