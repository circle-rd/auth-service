import "dotenv/config";
import { readFileSync } from "node:fs";
import { gatewayConfigSchema } from "./litellm-config-lib.js";
import { parseScriptArgs } from "./script-args.js";
import { syncCatalogueResources } from "../services/resources/catalogue-sync.js";

const USAGE = `Usage: pnpm llm:catalogue <gateway-config.json> [--share <slug>]... [--apply] [--listed]

  Declares each gateway model as a catalogue resource, validates it against the
  gateway inventory and shares it with each --share application (default raiversed).
  Dry-run by default; --apply writes. --listed also marks the resources listed.
`;

/**
 * One-shot, idempotent: run after `llm:import` and once the gateway inventory
 * has mirrored the models. Existing resources are never deleted or re-granted
 * after a revocation.
 */
async function main(): Promise<void> {
  const args = parseScriptArgs(process.argv.slice(2), {
    flags: ["apply", "listed"],
    valued: ["share"],
    maxPositionals: 1,
  });
  const inPath = args.positionals[0];
  if (inPath === undefined) {
    process.stdout.write(USAGE);
    process.exit(2);
  }
  const shares = args.values.get("share") ?? [];
  const config = gatewayConfigSchema.parse(
    JSON.parse(readFileSync(inPath, "utf8")),
  );
  const models = config.models.map((model) => model.model_name);
  const report = await syncCatalogueResources(models, {
    apply: args.flags.has("apply"),
    listed: args.flags.has("listed"),
    shares: shares.length > 0 ? shares : ["raiversed"],
  });
  const verb = report.applied ? "applied" : "dry-run (no write)";
  process.stdout.write(
    `${verb}: ${report.declared.length} to declare, ${report.present.length} present, ` +
      `${report.unlinked.length} not in gateway inventory, ${report.invalid.length} invalid, ` +
      `${report.failed.length} failed, ${report.grantsAdded} grant(s) added\n` +
      `shares: ${report.shares.join(", ") || "(none)"}\n`,
  );
  for (const entry of report.failed)
    process.stdout.write(`  ✗ ${entry.model}: ${entry.reason}\n`);
  for (const entry of report.invalid)
    process.stdout.write(`  ✗ ${entry.model}: ${entry.reason}\n`);
  for (const model of report.unlinked)
    process.stdout.write(`  … ${model}: not yet in gateway inventory\n`);
  process.exit(report.failed.length > 0 || report.invalid.length > 0 ? 1 : 0);
}

main().catch((err: unknown) => {
  process.stderr.write(
    `✗ ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
