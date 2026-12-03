import { generateId } from "better-auth";
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  applications,
  appRoles,
  subscriptionPlans,
  userApplications,
  userAppRoles,
  userSubscriptions,
} from "../../db/schema.js";
import { oauthClient, user as userTable } from "../../db/auth-schema.js";
import {
  withResourceSharingScope,
  withTeamsScope,
} from "../../compat/scopes.js";
import { ERR } from "../../errors.js";
import { addCorsOrigin } from "../../runtime-config.js";
import { assertDemoCapacity } from "../user-limits.js";
import {
  assertAllowedResources,
  replaceClientResource,
} from "../oauth-resources.js";
import {
  assertReachableBackchannelLogoutUri,
  type backchannelLogoutUriSchema,
} from "../backchannel-logout-uri.js";
import {
  assertReachableResourceWebhookUrl,
  encryptResourceWebhookSecret,
  generateResourceWebhookSecret,
} from "../resources/webhooks.js";
import { GUEST_ROLE } from "../resources/authority.js";
import { USER_NAMESPACE_PREFIX } from "../resources/uri.js";
import { provisionPlanProductBestEffort } from "../billing/catalog.js";
import { ADMIN_ROOM, publishEvent } from "../event-bus.js";
import { DEFAULT_MACHINE_SCOPES } from "../machine-scopes.js";
import type { z } from "zod";
import {
  assertOauthClientSettings,
  backchannelLogoutValues,
  effectivePostLogoutRedirectUris,
  effectiveRequirePKCE,
  effectiveTokenEndpointAuthMethod,
  hashClientSecret,
} from "./oauth-client.js";

const DEFAULT_PLAN_NAME = "free";

/** Structural copy of the parsed `createAppSchema` payload. */
export interface CreateApplicationData {
  name: string;
  slug: string;
  description?: string;
  isActive: boolean;
  isPublic: boolean;
  isSystem: boolean;
  isInternal: boolean;
  requirePKCE: boolean;
  tokenEndpointAuthMethod?: "client_secret_basic" | "client_secret_post";
  skipConsent: boolean;
  isMfaRequired: boolean;
  allowRegister: boolean;
  billingMode: "none" | "delegated";
  resourceSharingEnabled: boolean;
  teamsEnabled: boolean;
  autoShareRelayModels: boolean;
  resourceWebhookUrl?: string | null;
  allowedScopes: string[];
  redirectUris: string[];
  enableEndSession: boolean;
  postLogoutRedirectUris: string[];
  backchannelLogoutUri?: z.infer<typeof backchannelLogoutUriSchema> | null;
  backchannelLogoutSessionRequired: boolean;
  url?: string | null;
  allowedResources: string[];
  icon?: string | null;
  enabledSocialProviders?: string[] | null;
  metadata: Record<string, string>;
}

export interface CreatedApplication {
  application: typeof applications.$inferSelect;
  clientId: string;
  /** Plaintext secret, returned once. Null for public clients. */
  clientSecret: string | null;
}

/**
 * Create an application, its OAuth client, its default roles/plan and the
 * creator's membership. Shared by the admin, developer and MCP surfaces.
 * Callers resolve the creator and enforce the privileged fields themselves.
 */
export async function createApplication(
  data: CreateApplicationData,
  opts: { creatorId: string; ownerScoped: boolean },
): Promise<CreatedApplication> {
  if (data.autoShareRelayModels && !data.resourceSharingEnabled) {
    throw ERR.APP_001("Sharing relay models requires resource sharing");
  }
  if (data.slug.startsWith(USER_NAMESPACE_PREFIX)) {
    throw ERR.APP_001(
      `slug must not start with ${USER_NAMESPACE_PREFIX}, which is reserved for user namespaces`,
    );
  }
  assertOauthClientSettings(data);

  const [existing] = await db
    .select({ id: applications.id })
    .from(applications)
    .where(eq(applications.slug, data.slug))
    .limit(1);
  if (existing) throw ERR.APP_003();

  await assertAllowedResources(data.allowedResources, data.url ?? null);
  if (data.backchannelLogoutUri) {
    await assertReachableBackchannelLogoutUri(data.backchannelLogoutUri);
  }
  if (data.resourceWebhookUrl) {
    await assertReachableResourceWebhookUrl(data.resourceWebhookUrl);
  }
  const resourceWebhookSecret = data.resourceWebhookUrl
    ? generateResourceWebhookSecret()
    : null;
  const rawSecret = data.isPublic ? null : randomBytes(32).toString("hex");
  const hashedSecret = rawSecret ? hashClientSecret(rawSecret) : null;
  const grantedScopes = withTeamsScope(
    withResourceSharingScope(data.allowedScopes, data.resourceSharingEnabled),
    data.teamsEnabled,
  );

  const [app] = await db.transaction(async (tx) => {
    if (opts.ownerScoped) await assertDemoCapacity(tx, opts.creatorId);
    const rows = await tx
      .insert(applications)
      .values({
        name: data.name,
        slug: data.slug,
        description: data.description,
        isActive: data.isActive,
        isPublic: data.isPublic,
        isSystem: data.isSystem,
        isInternal: data.isInternal,
        demoMode: true,
        createdBy: opts.creatorId,
        skipConsent: data.skipConsent,
        isMfaRequired: data.isMfaRequired,
        allowRegister: data.allowRegister,
        billingMode: data.billingMode,
        resourceSharingEnabled: data.resourceSharingEnabled,
        teamsEnabled: data.teamsEnabled,
        autoShareRelayModels: data.autoShareRelayModels,
        resourceWebhookUrl: data.resourceWebhookUrl ?? null,
        resourceWebhookSecret: resourceWebhookSecret
          ? encryptResourceWebhookSecret(resourceWebhookSecret)
          : null,
        allowedScopes: grantedScopes,
        redirectUris: data.redirectUris,
        url: data.url,
        allowedResources: data.allowedResources,
        icon: data.icon,
        enabledSocialProviders: data.enabledSocialProviders ?? null,
        metadata: data.metadata ?? {},
      })
      .returning();

    const created = rows[0]!;

    await tx.insert(oauthClient).values({
      id: generateId(),
      clientId: data.slug,
      clientSecret: hashedSecret,
      name: data.name,
      skipConsent: data.skipConsent,
      scopes: grantedScopes,
      redirectUris: data.redirectUris,
      enableEndSession: data.enableEndSession,
      disabled: !data.isActive,
      postLogoutRedirectUris: effectivePostLogoutRedirectUris(
        data.postLogoutRedirectUris,
        data.url,
      ),
      ...backchannelLogoutValues(data),
      applicationType: "web",
      tokenEndpointAuthMethod: effectiveTokenEndpointAuthMethod(data),
      grantTypes: data.isPublic
        ? ["authorization_code", "refresh_token"]
        : ["authorization_code", "refresh_token", "client_credentials"],
      responseTypes: ["code"],
      requirePKCE: effectiveRequirePKCE(data),
      clientCredentialsScopes: data.isPublic ? [] : [...DEFAULT_MACHINE_SCOPES],
      metadata: {
        clientId: data.slug,
        applicationId: created.id,
        ...(data.tokenEndpointAuthMethod
          ? { tokenEndpointAuthMethodExplicit: "true" }
          : {}),
      },
    });

    return rows;
  });

  const [userRole, adminRole] = await db.transaction(async (tx) => {
    const inserted = await tx
      .insert(appRoles)
      .values([
        { applicationId: app!.id, name: "user", isDefault: true },
        { applicationId: app!.id, name: "admin", isDefault: false },
        { applicationId: app!.id, name: GUEST_ROLE, isDefault: false },
      ])
      .returning();
    return inserted;
  });
  void userRole;

  const [freePlan] = await db
    .insert(subscriptionPlans)
    .values({
      applicationId: app!.id,
      name: DEFAULT_PLAN_NAME,
      isDefault: true,
      features: {},
    })
    .returning();

  if (freePlan) {
    await provisionPlanProductBestEffort({
      planId: freePlan.id,
      applicationId: app!.id,
      appName: app!.name,
      planName: freePlan.name,
      description: freePlan.description,
      appIcon: app!.icon,
      appUrl: app!.url,
    });
  }

  if (adminRole && freePlan) {
    const recipients = new Set<string>([opts.creatorId]);
    if (!opts.ownerScoped) {
      const superadmins = await db
        .select({ id: userTable.id })
        .from(userTable)
        .where(eq(userTable.role, "superadmin"));
      for (const superadmin of superadmins) recipients.add(superadmin.id);
    }

    for (const userId of recipients) {
      await db
        .insert(userApplications)
        .values({
          userId,
          applicationId: app!.id,
          isActive: true,
          subscriptionPlanId: freePlan.id,
        })
        .onConflictDoUpdate({
          target: [userApplications.userId, userApplications.applicationId],
          set: { isActive: true, subscriptionPlanId: freePlan.id },
        });

      await db
        .insert(userAppRoles)
        .values({
          userId,
          applicationId: app!.id,
          roleId: adminRole.id,
        })
        .onConflictDoNothing();

      await db
        .insert(userSubscriptions)
        .values({
          userId,
          applicationId: app!.id,
          planId: freePlan.id,
          isActive: true,
        })
        .onConflictDoNothing();
    }
  }

  if (data.url) addCorsOrigin(data.url);
  await replaceClientResource({
    clientId: data.slug,
    identifier: data.url ?? null,
    name: data.name,
    allowedResources: data.allowedResources,
  });

  publishEvent("application.changed", [ADMIN_ROOM]);

  return { application: app!, clientId: data.slug, clientSecret: rawSecret };
}
