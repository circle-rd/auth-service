import "dotenv/config";
import { readFileSync } from "node:fs";
import { gatewayConfigSchema } from "./litellm-config-lib.js";
import { syncCatalogueResources } from "../services/resources/catalogue-sync.js";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const LISTED = args.includes("--listed");
const SHARES = args.flatMap((arg, index) =>
  arg === "--share" && args[index + 1] !== undefined
    ? [args[index + 1] as string]
    : [],
);
const IN_PATH = args.find(
  (arg, index) => !arg.startsWith("--") && args[index - 1] !== "--share",
);

const USAGE = `Usage: pnpm llm:catalogue <gateway-config.json> [--share <slug>]... [--apply] [--listed]

  Declares each gateway model as a catalogue resource, validates it against the
  gateway inventory and shares it (everyone + each --share application, default raiversed).
  Dry-run by default; --apply writes. --listed also marks the resources listed.
`;

/**
 * One-shot, idempotent: run after `llm:import` and once the gateway inventory
 * has mirrored the models. Existing resources are never deleted or re-granted
 * after a revocation.
 */
async function main(): Promise<void> {
  if (IN_PATH === undefined) {
    process.stdout.write(USAGE);
    process.exit(2);
  }
  const config = gatewayConfigSchema.parse(
    JSON.parse(readFileSync(IN_PATH, "utf8")),
  );
  const models = config.models.map((model) => model.model_name);
  const report = await syncCatalogueResources(models, {
    apply: APPLY,
    listed: LISTED,
    shares: SHARES.length > 0 ? SHARES : ["raiversed"],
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
