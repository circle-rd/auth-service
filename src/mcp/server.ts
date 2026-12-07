import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { McpCredential } from "./auth.js";
import { z } from "zod";
import { config } from "../config.js";
import { ApiError } from "../errors.js";
import { logger } from "../logger.js";
import { createApplication } from "../services/applications/create.js";
import { deleteApplication } from "../services/applications/delete.js";
import {
  DEVELOPER_APP_SCOPES,
  assertDeveloperRedirectUris,
} from "../services/applications/developer-policy.js";
import {
  assertCanManageApplication,
  findApplicationByClientId,
  isPlatformAdminActor,
  listAccessibleApplications,
  type ApplicationActor,
} from "../services/applications/ownership.js";
import {
  renameApplication,
  rotateApplicationClientSecret,
  updateApplicationRedirectUris,
} from "../services/applications/manage.js";
import {
  MCP_LANGUAGES,
  SDK_INTEGRATIONS,
  buildIntegration,
  type McpLanguage,
} from "./integration.js";

const createInput = {
  name: z.string().min(1).max(100).describe("Human-readable application name"),
  clientType: z
    .enum(["spa", "backend"])
    .default("spa")
    .describe(
      "spa for Bolt-style browser apps (public client, PKCE, no secret); backend for OpenCode-style servers (confidential client with a secret)",
    ),
  domain: z
    .string()
    .url()
    .optional()
    .describe("Public origin of the application, e.g. https://app.example.com"),
  redirectPath: z
    .string()
    .max(128)
    .default("/callback")
    .describe(
      "Callback path appended to the domain when redirectUris is omitted",
    ),
  redirectUris: z
    .array(z.string().url())
    .max(20)
    .optional()
    .describe("Explicit callback URLs; overrides domain + redirectPath"),
  language: z
    .enum(MCP_LANGUAGES)
    .default("typescript")
    .describe("Language of the project, used to select the SDK and config"),
  framework: z.string().max(64).optional(),
  slug: z
    .string()
    .regex(/^[a-z0-9-]{1,64}$/)
    .optional()
    .describe(
      "OAuth client id; derived from the name when omitted and immutable afterwards",
    ),
  description: z.string().max(500).optional(),
  scopes: z
    .array(z.string())
    .optional()
    .describe("Additional OIDC scopes; privileged scopes are refused"),
  options: z
    .object({
      allowRegister: z.boolean().optional(),
      teamsEnabled: z.boolean().optional(),
      resourceSharingEnabled: z.boolean().optional(),
    })
    .optional(),
};

const clientRefInput = { clientId: z.string().min(1).max(64) };

function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** Keep the callback on the application's own origin. */
function callbackUrl(domain: string, path: string): string {
  const base = new URL(domain);
  const callback = new URL(path.startsWith("/") ? path : `/${path}`, base);
  if (callback.origin !== base.origin) {
    throw new ApiError(400, "APP_001", "redirectPath must stay on the domain");
  }
  return callback.toString();
}

async function runTool(operation: () => Promise<unknown>): Promise<{
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}> {
  try {
    return { content: [{ type: "text", text: json(await operation()) }] };
  } catch (err) {
    if (err instanceof ApiError) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: json({ error: err.code, message: err.message }),
          },
        ],
      };
    }
    logger.error({ err }, "[mcp] tool failed");
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: json({ error: "SRV_001", message: "Tool failed" }),
        },
      ],
    };
  }
}

function integrationFor(
  app: Awaited<ReturnType<typeof findApplicationByClientId>>,
  language: McpLanguage,
  clientSecret: string | null,
) {
  return buildIntegration({
    language,
    clientType: app.isPublic ? "spa" : "backend",
    issuer: config.betterAuth.url.replace(/\/+$/, ""),
    clientId: app.slug,
    clientSecret,
    redirectUris: app.redirectUris,
    scopes: app.allowedScopes,
  });
}

function applicationSummary(
  app: Awaited<ReturnType<typeof findApplicationByClientId>>,
) {
  return {
    clientId: app.slug,
    name: app.name,
    description: app.description,
    url: app.url,
    redirectUris: app.redirectUris,
    scopes: app.allowedScopes,
    isPublic: app.isPublic,
    isActive: app.isActive,
    demoMode: app.demoMode,
    createdAt: app.createdAt,
  };
}

export function createMcpServer(actor: McpActorLike): McpServer {
  const server = new McpServer({ name: "auth-service", version: "1.0.0" });
  const applicationActor: ApplicationActor = {
    userId: actor.userId,
    role: actor.role,
  };

  server.registerTool(
    "create_application",
    {
      title: "Create an application",
      description:
        "Create an OAuth application and return only the credentials and configuration needed to wire the remote app. The application starts in demo mode.",
      inputSchema: createInput,
    },
    (args) =>
      runTool(async () => {
        const slug = args.slug ?? slugify(args.name);
        if (!slug)
          throw new ApiError(400, "APP_001", "A valid slug is required");

        const redirectUris =
          args.redirectUris ??
          (args.domain ? [callbackUrl(args.domain, args.redirectPath)] : []);
        if (redirectUris.length === 0) {
          throw new ApiError(
            400,
            "APP_001",
            "Provide domain or redirectUris to register a callback",
          );
        }
        if (!isPlatformAdminActor(applicationActor)) {
          assertDeveloperRedirectUris(redirectUris, "redirectUris");
        }
        const requested = args.scopes ?? [];
        const refused = requested.filter(
          (scope) => !DEVELOPER_APP_SCOPES.has(scope),
        );
        if (refused.length > 0) {
          throw new ApiError(
            400,
            "APP_001",
            `Scopes not allowed through MCP: ${refused.join(", ")}`,
          );
        }
        const scopes = [
          ...new Set(["openid", "profile", "email", ...requested]),
        ];
        const clientType = args.clientType;
        const created = await createApplication(
          {
            name: args.name,
            slug,
            description: args.description,
            isActive: true,
            isPublic: clientType === "spa",
            isSystem: false,
            isInternal: false,
            requirePKCE: true,
            skipConsent: false,
            isMfaRequired: false,
            allowRegister: args.options?.allowRegister ?? false,
            billingMode: "none",
            resourceSharingEnabled:
              args.options?.resourceSharingEnabled ?? false,
            teamsEnabled: args.options?.teamsEnabled ?? false,
            autoShareRelayModels: false,
            allowedScopes: scopes,
            redirectUris,
            enableEndSession: false,
            postLogoutRedirectUris: [],
            backchannelLogoutSessionRequired: false,
            url: args.domain,
            allowedResources: [],
            metadata: {},
          },
          {
            creatorId: actor.userId,
            ownerScoped: !isPlatformAdminActor(applicationActor),
          },
        );
        return {
          clientId: created.clientId,
          ...(created.clientSecret
            ? { clientSecret: created.clientSecret }
            : {}),
          issuer: config.betterAuth.url.replace(/\/+$/, ""),
          redirectUris,
          scopes: created.application.allowedScopes,
          integration: integrationFor(
            created.application,
            args.language,
            created.clientSecret,
          ),
        };
      }),
  );

  server.registerTool(
    "get_integration_config",
    {
      title: "Get the integration configuration",
      description:
        "Return the environment variables, SDK package and documentation for an application and language. Never returns the client secret.",
      inputSchema: { ...clientRefInput, language: z.enum(MCP_LANGUAGES) },
    },
    (args) =>
      runTool(async () => {
        const app = await findApplicationByClientId(args.clientId);
        await assertCanManageApplication(applicationActor, app);
        return integrationFor(app, args.language, null);
      }),
  );

  server.registerTool(
    "list_sdk_integrations",
    {
      title: "List SDK integrations",
      description:
        "List the official SDKs, install commands and documentation.",
      inputSchema: {},
    },
    () => runTool(async () => ({ integrations: SDK_INTEGRATIONS })),
  );

  server.registerTool(
    "list_my_applications",
    {
      title: "List my applications",
      description:
        "List applications the caller can manage: its own for a developer, every application for an administrator.",
      inputSchema: {},
    },
    () =>
      runTool(async () => {
        const apps = await listAccessibleApplications(applicationActor);
        return { applications: apps.map(applicationSummary) };
      }),
  );

  server.registerTool(
    "get_my_application",
    {
      title: "Get an application",
      description: "Return an application's non-secret metadata.",
      inputSchema: clientRefInput,
    },
    (args) =>
      runTool(async () => {
        const app = await findApplicationByClientId(args.clientId);
        await assertCanManageApplication(applicationActor, app);
        return { application: applicationSummary(app) };
      }),
  );

  server.registerTool(
    "rename_application",
    {
      title: "Rename an application",
      description:
        "Change the display name. The OAuth client id (slug) never changes.",
      inputSchema: {
        ...clientRefInput,
        name: z.string().min(1).max(100),
      },
    },
    (args) =>
      runTool(async () => {
        const app = await findApplicationByClientId(args.clientId);
        await assertCanManageApplication(applicationActor, app);
        const renamed = await renameApplication(app, args.name);
        return { clientId: renamed.slug, name: renamed.name };
      }),
  );

  server.registerTool(
    "update_redirect_uris",
    {
      title: "Update redirect URIs",
      description: "Replace the registered callback URLs of an application.",
      inputSchema: {
        ...clientRefInput,
        redirectUris: z.array(z.string().url()).min(1).max(20),
      },
    },
    (args) =>
      runTool(async () => {
        const app = await findApplicationByClientId(args.clientId);
        await assertCanManageApplication(applicationActor, app);
        if (!isPlatformAdminActor(applicationActor)) {
          assertDeveloperRedirectUris(args.redirectUris, "redirectUris");
        }
        const updated = await updateApplicationRedirectUris(
          app,
          args.redirectUris,
        );
        return { clientId: updated.slug, redirectUris: updated.redirectUris };
      }),
  );

  // Keys reach only the tools needed to build and configure an app: rotating a
  // client secret or deleting an application requires an OAuth session.
  if (actor.credential.kind === "oauth") {
    server.registerTool(
      "rotate_client_secret",
      {
        title: "Rotate the client secret",
        description:
          "Regenerate a confidential client's secret. The previous secret stops working immediately and the new one is shown once.",
        inputSchema: clientRefInput,
      },
      (args) =>
        runTool(async () => {
          const app = await findApplicationByClientId(args.clientId);
          await assertCanManageApplication(applicationActor, app);
          const clientSecret = await rotateApplicationClientSecret(app);
          return { clientId: app.slug, clientSecret };
        }),
    );

    server.registerTool(
      "delete_application",
      {
        title: "Delete an application",
        description:
          "Delete an application the caller owns. Requires confirm: true.",
        inputSchema: {
          ...clientRefInput,
          confirm: z.literal(true),
        },
      },
      (args) =>
        runTool(async () => {
          const app = await findApplicationByClientId(args.clientId);
          await assertCanManageApplication(applicationActor, app);
          await deleteApplication(app.id);
          return { clientId: app.slug, deleted: true };
        }),
    );
  }

  return server;
}

interface McpActorLike {
  userId: string;
  role: string | null;
  credential: McpCredential;
}
