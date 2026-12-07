import { type FastifyInstance } from "fastify";
import { existsSync } from "node:fs";
import { config } from "../config.js";
import { renderAuthPage } from "../services/templates.js";
import { applicationBranding } from "../services/app-branding.js";
import { rawQueryString, safeRelativePath } from "../services/safe-url.js";
import type { SpaFallback } from "./spa.js";

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function loginUrlFor(oauthQuery: string, redirectTo: string): string {
  if (oauthQuery) return `/login?${oauthQuery}`;
  return `/login?redirectTo=${encodeURIComponent(redirectTo)}`;
}

export function registerPasswordPages(
  fastify: FastifyInstance,
  {
    frontendDist,
    sendSpaFallback,
  }: { frontendDist: string; sendSpaFallback: SpaFallback },
): void {
  fastify.get("/forgot-password", async (req, reply) => {
    if (!config.templatesDir) {
      if (existsSync(frontendDist)) {
        return reply.sendFile("index.html", frontendDist);
      }
      return reply.callNotFound();
    }

    const query = req.query as Record<string, unknown>;
    const clientId = text(query.client_id);
    const signed = clientId !== "" && text(query.sig) !== "";
    const oauthQuery = signed ? rawQueryString(req.raw.url) : "";
    const redirectTo = safeRelativePath(query.redirectTo ?? query.next, "/");
    const branding = clientId ? await applicationBranding(clientId) : null;

    try {
      const html = renderAuthPage(
        "forgot-password",
        {
          actionUrl: "/api/auth/request-password-reset",
          redirectTo,
          appSlug: branding?.slug ?? clientId,
          authUrl: config.betterAuth.url,
          oauthQuery,
          appName: config.appName,
          logoUrl: config.appLogoUrl ?? "",
          logoDarkUrl: config.appLogoDarkUrl ?? "",
          clientSlug: branding?.slug ?? clientId,
          clientName: branding?.name ?? "",
          clientIconUrl: branding?.iconUrl ?? "",
          loginUrl: loginUrlFor(oauthQuery, redirectTo),
        },
        (branding?.slug ?? clientId) || null,
        config.templatesDir,
      );
      return reply
        .status(200)
        .header("content-type", "text/html; charset=utf-8")
        .send(html);
    } catch (err) {
      return sendSpaFallback(
        reply,
        "forgot-password",
        (branding?.slug ?? clientId) || null,
        err,
      );
    }
  });

  fastify.get("/reset-password/:token?", async (req, reply) => {
    if (!config.templatesDir) {
      if (existsSync(frontendDist)) {
        return reply.sendFile("index.html", frontendDist);
      }
      return reply.callNotFound();
    }

    const query = req.query as Record<string, unknown>;
    const params = req.params as { token?: string };
    const clientId = text(query.client_id);
    const signed = clientId !== "" && text(query.sig) !== "";
    const oauthQuery = signed ? rawQueryString(req.raw.url) : "";
    const redirectTo = safeRelativePath(query.redirectTo ?? query.next, "/");
    const branding = clientId ? await applicationBranding(clientId) : null;
    const token = params.token ?? text(query.token);
    const resetError = text(query.error);

    try {
      const html = renderAuthPage(
        "reset-password",
        {
          actionUrl: "/api/auth/reset-password",
          redirectTo,
          appSlug: branding?.slug ?? clientId,
          authUrl: config.betterAuth.url,
          oauthQuery,
          appName: config.appName,
          logoUrl: config.appLogoUrl ?? "",
          logoDarkUrl: config.appLogoDarkUrl ?? "",
          clientSlug: branding?.slug ?? clientId,
          clientName: branding?.name ?? "",
          clientIconUrl: branding?.iconUrl ?? "",
          loginUrl: loginUrlFor(oauthQuery, redirectTo),
          resetToken: token,
          resetError,
        },
        (branding?.slug ?? clientId) || null,
        config.templatesDir,
      );
      return reply
        .status(200)
        .header("content-type", "text/html; charset=utf-8")
        .send(html);
    } catch (err) {
      return sendSpaFallback(
        reply,
        "reset-password",
        (branding?.slug ?? clientId) || null,
        err,
      );
    }
  });
}
