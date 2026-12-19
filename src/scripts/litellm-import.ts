import "dotenv/config";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { loadScriptEnv } from "./litellm-lib.js";
import {
  formatGatewayImportPlan,
  gatewayConfigSchema,
  importGatewayConfig,
  planGatewayImport,
} from "./litellm-config-lib.js";
import { parseScriptArgs } from "./script-args.js";

const masterKeySchema = z.string().min(1);

/**
 * One-shot: applies a declarative JSON file of models and access groups. Upserts
 * by name, never deletes, and never touches teams (auth-service owns them) — so
 * it is safe to run after `litellm-provision` on every rebuild.
 */
async function main(): Promise<void> {
  const args = parseScriptArgs(process.argv.slice(2), {
    flags: ["dry-run"],
    maxPositionals: 1,
  });
  const dryRun = args.flags.has("dry-run");
  const inPath = args.positionals[0] ?? "litellm-gateway-config.json";
  const env = loadScriptEnv();
  const masterKey = masterKeySchema.parse(env.LITELLM_MASTER_KEY);
  const config = gatewayConfigSchema.parse(
    JSON.parse(readFileSync(inPath, "utf8")),
  );
  if (dryRun) {
    const plan = await planGatewayImport(
      { base: env.litellmUrl, masterKey },
      config,
    );
    process.stdout.write(formatGatewayImportPlan(plan));
    return;
  }
  const report = await importGatewayConfig(
    { base: env.litellmUrl, masterKey },
    config,
  );
  process.stdout.write(
    `✓ models: ${report.modelsCreated.length} created, ${report.modelsUpdated.length} updated; ` +
      `access groups: ${report.groupsCreated.length} created, ${report.groupsUpdated.length} updated\n`,
  );
}

main().catch((err: unknown) => {
  process.stderr.write(
    `✗ ${err instanceof Error ? err.message : String(err)}\n`,
  );
  process.exit(1);
});
