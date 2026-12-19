import { describe, expect, it } from "vitest";
import { parseScriptArgs } from "./script-args.js";

describe("parseScriptArgs", () => {
  it("parses flags, repeated valued options and a positional", () => {
    const args = parseScriptArgs(
      ["config.json", "--apply", "--share", "raiversed", "--share=other"],
      { flags: ["apply", "listed"], valued: ["share"], maxPositionals: 1 },
    );
    expect([...args.flags]).toEqual(["apply"]);
    expect(args.values.get("share")).toEqual(["raiversed", "other"]);
    expect(args.positionals).toEqual(["config.json"]);
  });

  it("rejects unknown flags", () => {
    expect(() => parseScriptArgs(["--aply"], { flags: ["apply"] })).toThrow(
      /Unknown option '--aply'/,
    );
  });

  it("rejects a valued flag without a value", () => {
    expect(() =>
      parseScriptArgs(["config.json", "--share"], { valued: ["share"] }),
    ).toThrow(/argument missing/);
    expect(() =>
      parseScriptArgs(["--share", "--apply"], {
        flags: ["apply"],
        valued: ["share"],
      }),
    ).toThrow(/ambiguous/);
  });

  it("rejects an empty option value", () => {
    expect(() => parseScriptArgs(["--share="], { valued: ["share"] })).toThrow(
      /non-empty value/,
    );
  });

  it("rejects extra positionals when limited", () => {
    expect(() =>
      parseScriptArgs(["a.json", "b.json"], { maxPositionals: 1 }),
    ).toThrow(/Unexpected argument/);
  });
});
