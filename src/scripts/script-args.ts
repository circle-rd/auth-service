import { parseArgs } from "node:util";

export interface ScriptArgSpec {
  readonly flags?: readonly string[];
  readonly valued?: readonly string[];
  readonly maxPositionals?: number;
}

export interface ScriptArgs {
  readonly flags: ReadonlySet<string>;
  readonly values: ReadonlyMap<string, readonly string[]>;
  readonly positionals: readonly string[];
}

export function parseScriptArgs(
  argv: readonly string[],
  spec: ScriptArgSpec,
): ScriptArgs {
  const options: Record<
    string,
    { type: "boolean" } | { type: "string"; multiple: true }
  > = {};
  for (const name of spec.flags ?? []) options[name] = { type: "boolean" };
  for (const name of spec.valued ?? []) {
    options[name] = { type: "string", multiple: true };
  }
  const { values, positionals } = parseArgs({
    args: [...argv],
    options,
    allowPositionals: true,
    strict: true,
  });
  const flags = new Set<string>();
  for (const name of spec.flags ?? []) {
    if (values[name] === true) flags.add(name);
  }
  const valued = new Map<string, readonly string[]>();
  for (const name of spec.valued ?? []) {
    const raw = values[name];
    if (!Array.isArray(raw)) continue;
    const entries = raw.filter(
      (value): value is string => typeof value === "string",
    );
    if (entries.some((value) => value.trim() === "")) {
      throw new Error(`Option '--${name}' requires a non-empty value`);
    }
    if (entries.length > 0) valued.set(name, entries);
  }
  if (
    spec.maxPositionals !== undefined &&
    positionals.length > spec.maxPositionals
  ) {
    throw new Error(
      `Unexpected argument(s): ${positionals.slice(spec.maxPositionals).join(", ")}`,
    );
  }
  return { flags, values: valued, positionals };
}
