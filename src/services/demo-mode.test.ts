import { describe, expect, it } from "vitest";
import { DEMO_BANNER_HTML, withDemoBanner } from "./demo-mode.js";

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
});
