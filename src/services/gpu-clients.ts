import { generateId } from "better-auth";
import { eq, sql } from "drizzle-orm";
import { config } from "../config.js";
import { db } from "../db/index.js";
import {
  oauthClient,
  oauthClientResource,
  oauthResource,
} from "../db/auth-schema.js";
import { applications } from "../db/schema.js";
import { logger } from "../logger.js";
import { invalidateAudiencesCache } from "./oauth-tokens.js";
import { enableSchemeForApplication } from "./resources/scheme-service.js";

export const GPU_SDK_SCOPES = [
  "openid",
  "profile",
  "offline_access",
  "gpu:execute",
] as const;

const GPU_SDK_NAME = "raiversed SDK";
const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

/**
 * Provision the public device-flow client the raiversed SDK signs in with. The
 * client acts for the raiversed application (`GPU_APPLICATION_SLUG`): its users
 * are already members of that application, which scopes the resources they can
 * reach. Idempotent: every start converges the rows without touching unrelated
 * clients.
 */
export async function ensureGpuSdkClient(): Promise<void> {
  const relayUrl = config.gpu.relayUrl;
  if (!relayUrl) return;
  const clientId = config.gpu.sdkClientId;

  const [app] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(eq(applications.slug, config.gpu.applicationSlug))
    .limit(1);
  if (!app) {
    throw new Error(
      `[bootstrap] GPU_APPLICATION_SLUG "${config.gpu.applicationSlug}" is not a registered application`,
    );
  }

  await db
    .insert(oauthClient)
    .values({
      id: generateId(),
      clientId,
      clientSecret: null,
      disabled: false,
      skipConsent: true,
      scopes: [...GPU_SDK_SCOPES],
      clientCredentialsScopes: [],
      name: GPU_SDK_NAME,
      redirectUris: [],
      postLogoutRedirectUris: [],
      tokenEndpointAuthMethod: "none",
      applicationType: "native",
      grantTypes: [DEVICE_GRANT_TYPE, "refresh_token"],
      responseTypes: [],
      requirePKCE: false,
      metadata: { clientId, applicationId: app.id },
    })
    .onConflictDoUpdate({
      target: oauthClient.clientId,
      set: {
        clientSecret: null,
        disabled: false,
        skipConsent: true,
        scopes: [...GPU_SDK_SCOPES],
        tokenEndpointAuthMethod: "none",
        applicationType: "native",
        grantTypes: [DEVICE_GRANT_TYPE, "refresh_token"],
        responseTypes: [],
        requirePKCE: false,
        metadata: sql`${oauthClient.metadata} || ${JSON.stringify({
          clientId,
          applicationId: app.id,
        })}::jsonb`,
        updatedAt: new Date(),
      },
    });

  await db
    .insert(oauthResource)
    .values({
      id: generateId(),
      identifier: relayUrl,
      name: "raiversed-gpu-relay",
      accessTokenTtl: config.reverseAgent.accessTokenTtlSeconds,
    })
    .onConflictDoNothing();

  await db
    .insert(oauthClientResource)
    .values({ id: generateId(), clientId, resourceId: relayUrl })
    .onConflictDoNothing();

  await enableSchemeForApplication(app.id, "gpu");

  invalidateAudiencesCache();
  logger.info(
    { clientId, application: config.gpu.applicationSlug, relayUrl },
    "[bootstrap] raiversed SDK device client ensured",
  );
}
