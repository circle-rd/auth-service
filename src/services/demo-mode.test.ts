import { describe, expect, it } from "vitest";
import {
  DEMO_BANNER_HTML,
  withDemoBanner,
  withDemoBannerAfterSubtitle,
} from "./demo-mode.js";

describe("withDemoBanner", () => {
  it("places the banner right after the opening body tag", () => {
    const html = '<html><body class="page"><main>Hi</main></body></html>';
    expect(withDemoBanner(html)).toBe(
      `<html><body class="page">${DEMO_BANNER_HTML}<main>Hi</main></body></html>`,
    );
  });

  it("prepends the banner when the markup has no body", () => {
    expect(withDemoBanner("<p>Hi</p>")).toBe(`${DEMO_BANNER_HTML}<p>Hi</p>`);
  });

  it("keeps the warning text in the banner", () => {
    expect(DEMO_BANNER_HTML).toContain("DEMO MODE");
  });

  it("places the login banner after its subtitle", () => {
    const html =
      '<section><p class="subtitle">Welcome back</p><form></form></section>';
    const result = withDemoBannerAfterSubtitle(html);

    expect(result.indexOf("Welcome back")).toBeLessThan(
      result.indexOf("DEMO MODE"),
    );
    expect(result.indexOf("DEMO MODE")).toBeLessThan(result.indexOf("<form>"));
    expect(result).toContain("width:100%;box-sizing:border-box");
  });

  it("recognizes id-based hero subtitles", () => {
    const html =
      '<section><p id="hero-subtitle">Sign in</p><form></form></section>';
    const result = withDemoBannerAfterSubtitle(html);

    expect(result.indexOf("Sign in")).toBeLessThan(result.indexOf("DEMO MODE"));
    expect(result.indexOf("DEMO MODE")).toBeLessThan(result.indexOf("<form>"));
  });

  it("falls back to the body placement when the template has no subtitle", () => {
    const html = "<html><body><main>Sign in</main></body></html>";
    expect(withDemoBannerAfterSubtitle(html)).toBe(withDemoBanner(html));
  });
});
