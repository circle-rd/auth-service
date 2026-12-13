import "dotenv/config";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { loadScriptEnv } from "./litellm-lib.js";
import {
  gatewayConfigSchema,
  importGatewayConfig,
  planGatewayImport,
} from "./litellm-config-lib.js";

const masterKeySchema = z.string().min(1);
const args = process.argv.slice(2);
const DRY_RUN = args.includes("--dry-run");
const IN_PATH =
  args.find((arg) => !arg.startsWith("--")) ?? "litellm-gateway-config.json";

/**
 * One-shot: applies a declarative JSON file of models and access groups. Upserts
 * by name, never deletes, and never touches teams (auth-service owns them) — so
 * it is safe to run after `litellm-provision` on every rebuild.
 */
async function main(): Promise<void> {
  const env = loadScriptEnv();
  const masterKey = masterKeySchema.parse(env.LITELLM_MASTER_KEY);
  const config = gatewayConfigSchema.parse(
    JSON.parse(readFileSync(IN_PATH, "utf8")),
  );
  if (DRY_RUN) {
    const plan = await planGatewayImport(
      { base: env.litellmUrl, masterKey },
      config,
    );
    const creates = plan
      .filter((a) => a.kind === "create")
      .map((a) => a.model.model_name);
    const updates = plan
      .filter((a) => a.kind === "update")
      .map((a) => a.model.model_name);
    process.stdout.write(
      `dry-run: ${creates.length} model(s) to create, ${updates.length} to update; no write performed\n` +
        creates.map((name) => `  + ${name}\n`).join("") +
        updates.map((name) => `  ~ ${name}\n`).join(""),
    );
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
