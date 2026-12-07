import { type FastifyInstance } from "fastify";
import { existsSync } from "node:fs";
import { config } from "../config.js";
import { renderAuthPage } from "../services/templates.js";
import { applicationBranding } from "../services/app-branding.js";
import { rawQueryString } from "../services/safe-url.js";
import type { SpaFallback } from "./spa.js";

/**
 * Human-readable labels for the scopes the consent screen can show. The server
 * templates are English-only, like the other built-in auth pages; an unknown
 * scope falls back to its identifier, escaped by Eta.
 */
const SCOPE_LABELS: Record<string, string> = {
  openid: "Verify your identity",
  profile: "Read your profile (name, avatar)",
  email: "Read your email address",
  phone: "Read your phone number",
  org: "Know which organization you act in",
  offline_access: "Stay signed in (issue a refresh token)",
  role: "Read your role",
  company: "Read your organization memberships",
  roles: "Read your roles",
  permissions: "Read your permissions",
  features: "Read your enabled features",
  "wallet:self:read": "Read your own wallet through the API",
  "resources:self:manage":
    "Manage and share your own resources through the API",
};

function optionalQueryString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function registerConsentPage(
  fastify: FastifyInstance,
  {
    frontendDist,
    sendSpaFallback,
  }: { frontendDist: string; sendSpaFallback: SpaFallback },
): void {
  fastify.get("/oauth2/consent", async (req, reply) => {
    if (!config.templatesDir) {
      if (existsSync(frontendDist)) {
        return reply.sendFile("index.html", frontendDist);
      }
      return reply.callNotFound();
    }

    const query = req.query as Record<string, unknown>;
    const clientId = optionalQueryString(query.client_id);
    const raw = rawQueryString(req.raw.url);
    const hasSignature = optionalQueryString(query.sig) !== "";
    const scopeParam = optionalQueryString(query.scope);

    const branding = clientId ? await applicationBranding(clientId) : null;
    const scopes = scopeParam
      .split(" ")
      .filter(Boolean)
      .map((id) => ({ id, label: SCOPE_LABELS[id] ?? id }));

    const invalid = !clientId || !hasSignature || !branding;

    try {
      const html = renderAuthPage(
        "consent",
        {
          actionUrl: "",
          redirectTo: "/",
          appSlug: branding?.slug ?? clientId,
          authUrl: config.betterAuth.url,
          oauthQuery: hasSignature ? raw : "",
          appName: config.appName,
          logoUrl: config.appLogoUrl ?? "",
          logoDarkUrl: config.appLogoDarkUrl ?? "",
          clientSlug: branding?.slug ?? clientId,
          clientName: branding?.name ?? "",
          clientIconUrl: branding?.iconUrl ?? "",
          pageData: {
            CONSENT_INVALID: invalid,
            SCOPES: scopes,
          },
        },
        branding?.slug ?? clientId ?? null,
        config.templatesDir,
      );
      return reply
        .status(200)
        .header("content-type", "text/html; charset=utf-8")
        .send(html);
    } catch (err) {
      return sendSpaFallback(reply, "consent", branding?.slug ?? null, err);
    }
  });
}
