import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ERR } from "../../errors.js";
import { getRequestSession } from "../../middleware.js";
import { USER_NAMESPACE_PREFIX } from "../../services/resources/uri.js";
import { backchannelLogoutUriSchema } from "../../services/backchannel-logout-uri.js";
import { resourceWebhookUrlSchema } from "../../services/resources/webhooks.js";
import { socialProviderSchema } from "./application-credentials.js";
import {
  allowedResourcesSchema,
  assertMaySetSystemFlag,
  metadataSchema,
  withResourceWebhookSecret,
} from "./application-fields.js";
import {
  fetchOauthClientView,
  mergeOauthView,
} from "./application-oauth-client.js";
import {
  createApplication,
  type CreateApplicationData,
} from "../../services/applications/create.js";
import { assertDeveloperAppSettings } from "../../services/applications/developer-policy.js";

export interface ApplicationCreateOptions {
  /** Developer surface: only the creator is attached, and privileged fields are refused. */
  ownerScoped?: boolean;
}

export const createAppSchema = z.object({
  name: z.string().min(1).max(100),
  slug: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9-]+$/, "slug must be lowercase alphanumeric with hyphens")
    .refine((slug) => !slug.startsWith(USER_NAMESPACE_PREFIX), {
      message: `slug must not start with ${USER_NAMESPACE_PREFIX}, which is reserved for user namespaces`,
    }),
  description: z.string().max(500).optional(),
  isActive: z.boolean().default(true),
  isPublic: z.boolean().default(false),
  isSystem: z.boolean().default(false),
  // First-party application: its gateway usage is grouped under the app in reports.
  // External clients and IDEs leave this off so their usage is direct traffic.
  isInternal: z.boolean().default(false),
  // Confidential clients may opt out of PKCE for legacy interoperability;
  // public clients always require it (enforced in the route).
  requirePKCE: z.boolean().default(true),
  // Confidential-client token endpoint authentication. Omitted = instance
  // default from TOKEN_ENDPOINT_AUTH_METHOD.
  tokenEndpointAuthMethod: z
    .enum(["client_secret_basic", "client_secret_post"])
    .optional(),
  skipConsent: z.boolean().default(false),
  isMfaRequired: z.boolean().default(false),
  allowRegister: z.boolean().default(false),
  billingMode: z.enum(["none", "delegated"]).default("none"),
  resourceSharingEnabled: z.boolean().default(false),
  teamsEnabled: z.boolean().default(false),
  autoShareRelayModels: z.boolean().default(false),
  // Optional callback auth-service POSTs signed resource-sharing events to.
  resourceWebhookUrl: resourceWebhookUrlSchema.nullable().optional(),
  allowedScopes: z.array(z.string()).default(["openid", "profile", "email"]),
  redirectUris: z.array(z.string().url()).default([]),
  // OIDC RP-Initiated Logout 1.0. When true, the client may call
  // /oauth2/end-session, which ends the SSO session for ALL apps (no per-app
  // variant) and puts `sid` in the client's ID tokens. Off by default: apps that
  // only log out locally leave it off.
  enableEndSession: z.boolean().default(false),
  // Whitelist of URLs that may be passed as `post_logout_redirect_uri` to
  // the end-session endpoint. Empty array = no post-logout redirect allowed.
  postLogoutRedirectUris: z.array(z.string().url()).default([]),
  // OIDC Back-Channel Logout 1.0. When set, ending a session POSTs a signed
  // logout token to this endpoint so the application can drop its local
  // session. null = the application does not support back-channel logout.
  backchannelLogoutUri: backchannelLogoutUriSchema.nullable().optional(),
  // Declares that the application requires `sid` in every logout token (the
  // provider always sends it) and ends only the session `sid` names (spec §2.8).
  backchannelLogoutSessionRequired: z.boolean().default(false),
  url: z
    .string()
    .url()
    .refine((value) => /^https?:\/\//i.test(value), {
      message: "Use an http(s) URL",
    })
    .optional()
    .nullable(),
  // Protected resources (other applications' URLs, e.g. the LiteLLM gateway)
  // this application may request access tokens for (RFC 8707 `resource`).
  allowedResources: allowedResourcesSchema.default([]),
  icon: z.string().optional().nullable(),
  enabledSocialProviders: z.array(socialProviderSchema).nullable().optional(),
  metadata: metadataSchema.optional().default({}),
});

export async function applicationCreateRoutes(
  fastify: FastifyInstance,
  opts: ApplicationCreateOptions = {},
): Promise<void> {
  // POST /api/admin/applications
  fastify.post("/", async (req, reply) => {
    const parsed = createAppSchema.safeParse(req.body);
    if (!parsed.success) {
      throw ERR.APP_001("Invalid application data", parsed.error.flatten());
    }
    const data: CreateApplicationData = parsed.data;
    if (opts.ownerScoped) {
      if (data.isSystem) {
        throw ERR.AUTH_011("Only superadmins can create system applications");
      }
      if (data.isInternal) {
        throw ERR.AUTH_011(
          "Internal application classification is an administrator setting",
        );
      }
      if (data.billingMode !== "none") {
        throw ERR.AUTH_011("Application billing is an administrator setting");
      }
      if (data.allowedResources.length > 0) {
        throw ERR.AUTH_011("Protected resources are an administrator setting");
      }
      if (data.resourceWebhookUrl) {
        throw ERR.AUTH_011("Resource webhooks are an administrator setting");
      }
      assertDeveloperAppSettings(data);
    }
    // The creator is resolved from its session, never from the request body.
    const creatorSession = await getRequestSession(req);
    if (!creatorSession) throw ERR.AUTH_001();
    if (data.isSystem) await assertMaySetSystemFlag(req);

    const created = await createApplication(data, {
      creatorId: creatorSession.user.id,
      ownerScoped: opts.ownerScoped === true,
    });
    const view = await fetchOauthClientView(created.application.slug);

    const response: Record<string, unknown> = {
      application: withResourceWebhookSecret(
        mergeOauthView(created.application, view),
      ),
      clientId: created.clientId,
    };
    if (created.clientSecret) response.clientSecret = created.clientSecret;

    await reply.status(201).send(response);
  });
}
