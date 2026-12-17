/**
 * Production entry point.
 *
 * Sequence: migrations (prod) → bootstrap seeding → mail transport verify
 * → runtime-config seeding → buildServer() → listen.
 *
 * The Fastify application factory lives in `server.ts` so integration tests
 * can drive the app via `app.inject()` without binding a port.
 */
import { config } from "./config.js";
import { bootstrap } from "./bootstrap.js";
import { runMigrations } from "./migrate.js";
import { addCorsOrigin } from "./runtime-config.js";
import { getMailTransport } from "./services/mail/index.js";
import { db } from "./db/index.js";
import { applications } from "./db/schema.js";
import { isNotNull } from "drizzle-orm";
import { buildServer } from "./server.js";
import { logger } from "./logger.js";
import { startGatewayInventorySync } from "./services/gateway-inventory-sync.js";
import { ensureCatalogueApplication } from "./services/resources/catalogue-app.js";
import { ensureRouterResources } from "./services/resources/router-resources.js";
import { syncBuiltinSchemes } from "./services/resources/scheme-service.js";
import { ensureGpuSdkClient } from "./services/gpu-clients.js";
import { startResourceMonitoringRetention } from "./services/resources/usage.js";
import { startResourceWebhookWorker } from "./services/resources/webhooks.js";
import { closeRedisClient } from "./services/redis-client.js";
import { startBillingMeterRetry } from "./services/billing/usage.js";
import {
  startAutoTopupSweeper,
  startProviderSettlementSweeper,
} from "./services/wallet/index.js";
import { startAutoEnrollmentDomainMonitor } from "./services/organization-domains.js";
import { ensureSigningKey } from "./compat/signing-keys.js";
import { reconcileTokenAuthMethod } from "./compat/token-auth.js";

async function start(): Promise<void> {
  // Run migrations automatically in production; in dev use `pnpm db:push`
  // or `pnpm db:migrate` manually so schema changes are reviewed first.
  if (!config.isDev) {
    await runMigrations();
  }
  await bootstrap();
  if (config.features.resourceSharing) {
    await syncBuiltinSchemes();
    await ensureCatalogueApplication();
    await ensureRouterResources();
    if (config.resources.enabledSchemes.includes("gpu")) {
      await ensureGpuSdkClient();
    }
  }
  await ensureSigningKey();
  await reconcileTokenAuthMethod();
  if (config.compat.profile !== "default") {
    logger.info(
      { compat: config.compat },
      "[compat] identity provider compatibility profile active",
    );
  }

  const fastify = await buildServer();

  // ── Verify outbound mail transport ────────────────────────────────────
  // In production a failed SMTP check is fatal: every email-dependent flow
  // (verification, reset, magic link, OTP, org invites) would silently
  // break otherwise. In dev/test we log a warning and continue.
  const transport = getMailTransport();
  if (transport.verify) {
    try {
      await transport.verify();
      fastify.log.info(`mail transport=${transport.name} verified`);
    } catch (err) {
      if (config.isDev || config.nodeEnv === "test") {
        fastify.log.warn(
          { err: String(err) },
          `mail transport=${transport.name} verification failed (non-fatal in ${config.nodeEnv})`,
        );
      } else {
        fastify.log.error(
          { err: String(err) },
          `mail transport=${transport.name} verification failed`,
        );
        process.exit(1);
      }
    }
  }

  // ── Seed runtime-config from env vars (static seed) ─────────────────────
  for (const o of config.cors.origins) addCorsOrigin(o);

  // ── Seed runtime-config from DB — all app URLs ──────────────────────────
  const appRows = await db
    .select({ url: applications.url })
    .from(applications)
    .where(isNotNull(applications.url));
  for (const { url } of appRows) {
    addCorsOrigin(url);
  }

  await fastify.listen({ port: config.port, host: config.host });
  fastify.log.info(`auth-service listening on ${config.host}:${config.port}`);
  startGatewayInventorySync();
  startResourceMonitoringRetention();
  startResourceWebhookWorker();
  startBillingMeterRetry();
  startAutoTopupSweeper();
  startProviderSettlementSweeper();
  const stopDomainMonitor = startAutoEnrollmentDomainMonitor();

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.once(signal, () => {
      void (async () => {
        stopDomainMonitor();
        try {
          await fastify.close();
        } catch (err) {
          logger.error({ err }, "Failed to close the HTTP server");
          process.exitCode = 1;
        }
        try {
          await closeRedisClient();
        } catch (err) {
          logger.error({ err }, "Failed to close the Redis client");
          process.exitCode = 1;
        } finally {
          process.exit();
        }
      })();
    });
  }
}

start().catch((err) => {
  logger.error({ err }, "Failed to start auth-service");
  process.exit(1);
});
