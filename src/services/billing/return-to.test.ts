import { describe, expect, it } from "vitest";
import { parseReturnTo, withQueryParam } from "./return-to.js";

const app = {
  url: "https://portal.example.com",
  redirectUris: ["https://app.example.com/auth/callback"],
};

describe("parseReturnTo", () => {
  it.each([
    "https://portal.example.com/welcome",
    "https://portal.example.com/welcome?step=card",
    "https://app.example.com/anywhere",
  ])("accepts %s", (raw) => {
    expect(parseReturnTo(raw, app)).toBe(new URL(raw).toString());
  });

  it.each([
    "https://evil.example.com/welcome",
    "https://portal.example.com.evil.example/welcome",
    "http://portal.example.com/welcome",
    "https://user:pw@portal.example.com/welcome",
    "https://portal.example.com/welcome#frag",
    "javascript:alert(1)",
    "//portal.example.com/welcome",
    "not a url",
  ])("refuses %s", (raw) => {
    expect(() => parseReturnTo(raw, app)).toThrow(
      expect.objectContaining({ code: "APP_001" }),
    );
  });

  it("refuses everything for an application with no registered origin", () => {
    expect(() =>
      parseReturnTo("https://portal.example.com/", {
        url: null,
        redirectUris: [],
      }),
    ).toThrow(expect.objectContaining({ code: "APP_001" }));
  });
});

describe("withQueryParam", () => {
  it("adds a parameter next to the existing ones", () => {
    expect(
      withQueryParam("https://a.example.com/p?x=1", "card", "success"),
    ).toBe("https://a.example.com/p?x=1&card=success");
  });

  it("replaces a parameter of the same name", () => {
    expect(
      withQueryParam("https://a.example.com/p?card=old", "card", "new"),
    ).toBe("https://a.example.com/p?card=new");
  });
});
