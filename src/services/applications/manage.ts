import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { applications } from "../../db/schema.js";
import { oauthClient } from "../../db/auth-schema.js";
import { db } from "../../db/index.js";
import { ERR } from "../../errors.js";
import { logger } from "../../logger.js";
import { ADMIN_ROOM, publishEvent } from "../event-bus.js";
import { updateApplicationProducts } from "../billing/catalog.js";
import { hashClientSecret } from "./oauth-client.js";

type Application = typeof applications.$inferSelect;

export async function renameApplication(
  app: Application,
  name: string,
): Promise<Application> {
  await db.transaction(async (tx) => {
    await tx
      .update(applications)
      .set({ name })
      .where(eq(applications.id, app.id));
    await tx
      .update(oauthClient)
      .set({ name })
      .where(eq(oauthClient.clientId, app.slug));
  });
  try {
    await updateApplicationProducts({
      applicationId: app.id,
      appName: name,
      appIcon: app.icon,
      appUrl: app.url,
    });
  } catch (err) {
    // Branding is best-effort; the name itself is already committed.
    logger.warn({ err, applicationId: app.id }, "[mcp] branding update failed");
  }
  publishEvent("application.changed", [ADMIN_ROOM]);
  return { ...app, name };
}

export async function updateApplicationRedirectUris(
  app: Application,
  redirectUris: string[],
): Promise<Application> {
  await db.transaction(async (tx) => {
    await tx
      .update(applications)
      .set({ redirectUris })
      .where(eq(applications.id, app.id));
    await tx
      .update(oauthClient)
      .set({ redirectUris })
      .where(eq(oauthClient.clientId, app.slug));
  });
  publishEvent("application.changed", [ADMIN_ROOM]);
  return { ...app, redirectUris };
}

/** Regenerate a confidential client's secret. The plaintext is returned once. */
export async function rotateApplicationClientSecret(
  app: Application,
): Promise<string> {
  if (app.isPublic) {
    throw ERR.APP_001("A public client has no client secret");
  }
  const secret = randomBytes(32).toString("hex");
  await db
    .update(oauthClient)
    .set({ clientSecret: hashClientSecret(secret) })
    .where(eq(oauthClient.clientId, app.slug));
  publishEvent("application.changed", [ADMIN_ROOM]);
  return secret;
}
