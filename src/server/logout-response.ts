import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "../config.js";
import { APP_SLUG_RE, renderAuthPage } from "../services/templates.js";
import {
  applicationBranding,
  type ApplicationBranding,
} from "../services/app-branding.js";

const LOGOUT_PATHS = new Set([
  "/api/auth/oauth2/end-session",
  "/api/auth/oauth2/end-session/confirm",
]);

const CONFIRMATION_MARKER = "data-oidc-logout-confirmation";
const SUCCESS_MARKER = 'data-oidc-logout-state="logged-out"';
const ERROR_MARKER = 'data-oidc-logout-state="error"';

export interface LogoutPageContext {
  appSlug: string;
  clientName: string;
  clientIconUrl: string;
}

interface Logger {
  warn: (obj: Record<string, unknown>, message: string) => void;
}

function isBrowserNavigation(req: FastifyRequest): boolean {
  const accept = String(req.headers.accept ?? "");
  const mode = String(req.headers["sec-fetch-mode"] ?? "");
  return (
    mode === "navigate" ||
    accept.includes("text/html") ||
    accept.includes("application/xhtml+xml")
  );
}

/** Whether this request is an HTML navigation to the RP-initiated logout endpoint. */
export function isLogoutPageRequest(req: FastifyRequest): boolean {
  if (req.method !== "GET" && req.method !== "POST") return false;
  const path = (req.url ?? "").split("?")[0] ?? "";
  return LOGOUT_PATHS.has(path) && isBrowserNavigation(req);
}

function queryOf(req: FastifyRequest): URLSearchParams {
  try {
    return new URL(req.url ?? "", "http://localhost").searchParams;
  } catch {
    return new URLSearchParams();
  }
}

/**
 * Read the audience of an `id_token_hint` without verifying it.
 *
 * The value is used only to choose which application's name and icon to show;
 * BetterAuth still verifies the hint before ending any session. The slug is
 * then looked up in the database, so an attacker-chosen string never reaches
 * the output directly.
 */
function unverifiedHintAudience(hint: string): string | null {
  const parts = hint.split(".");
  if (parts.length < 2) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(parts[1] ?? "", "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    const candidates = [
      payload.azp,
      ...(Array.isArray(payload.aud) ? payload.aud : [payload.aud]),
    ];
    return (
      candidates.find(
        (value): value is string =>
          typeof value === "string" &&
          APP_SLUG_RE.test(value) &&
          value.length <= 64,
      ) ?? null
    );
  } catch {
    return null;
  }
}

/** Resolve the relying-party identity for the logout page, if there is one. */
export async function resolveLogoutPageContext(
  req: FastifyRequest,
): Promise<LogoutPageContext | null> {
  if (!config.templatesDir) return null;

  const query = queryOf(req);
  const requestedClient = query.get("client_id");
  const hint = query.get("id_token_hint") ?? "";
  const slug =
    requestedClient && APP_SLUG_RE.test(requestedClient)
      ? requestedClient
      : unverifiedHintAudience(hint);

  let branding: ApplicationBranding | null = null;
  if (slug) {
    try {
      branding = await applicationBranding(slug);
    } catch {
      // Branding is presentation only. A database hiccup must not turn a
      // working logout into an error; fall back to the neutral page.
    }
  }
  return {
    appSlug: branding?.slug ?? "",
    clientName: branding?.name ?? "",
    clientIconUrl: branding?.iconUrl ?? "",
  };
}

function logoutCopy(
  state: "confirm" | "success" | "error",
  clientName: string,
): {
  heading: string;
  message: string;
} {
  switch (state) {
    case "confirm":
      return {
        heading: "Sign out?",
        message: clientName
          ? `You are signed in to ${clientName}. Signing out ends this session for every application that uses this service.`
          : "Signing out ends this session for every application that uses this service.",
      };
    case "success":
      return {
        heading: "Signed out",
        message: clientName
          ? `You have been signed out of ${clientName} and from every other application that uses this service.`
          : "You have been signed out of every application that uses this service.",
      };
    case "error":
      return {
        heading: "Logout failed",
        message:
          "We could not complete the logout request. Return to the application and try again.",
      };
  }
}

function pageState(body: string): "confirm" | "success" | "error" | null {
  if (body.includes(CONFIRMATION_MARKER)) return "confirm";
  if (body.includes(ERROR_MARKER)) return "error";
  if (body.includes(SUCCESS_MARKER)) return "success";
  return null;
}

function renderLogout(
  context: LogoutPageContext,
  state: "confirm" | "success" | "error",
  body: string,
): string {
  const copy = logoutCopy(state, context.clientName);
  const notice =
    state === "success" &&
    body.includes("The requested post-logout redirect was not registered.")
      ? "The application did not register this return address. You were signed out safely."
      : "";

  return renderAuthPage(
    "logout",
    {
      actionUrl: "",
      redirectTo: "",
      appSlug: context.appSlug,
      authUrl: config.betterAuth.url,
      appName: config.appName,
      logoUrl: config.appLogoUrl ?? "",
      logoDarkUrl: config.appLogoDarkUrl ?? "",
      clientSlug: context.appSlug,
      clientName: context.clientName,
      clientIconUrl: context.clientIconUrl,
      logoutState: state,
      logoutHeading: copy.heading,
      logoutMessage: copy.message,
      logoutNotice: notice,
      logoutConfirmUrl: "/api/auth/oauth2/end-session/confirm",
    },
    context.appSlug || null,
    config.templatesDir,
  );
}

function pageSecurityHeaders(): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
  ].join("; ");
}

/**
 * Replace BetterAuth's hardcoded logout HTML with the templated page.
 *
 * The plugin has no page option: it returns a complete `Response` before any
 * BetterAuth hook can run. The Node adapter writes that response through
 * `writeHead`/`write`/`end`; buffering those calls keeps the session semantics,
 * cookies, status code and redirects untouched while letting us swap only the
 * presentation layer.
 */
export function installLogoutResponseInterceptor(
  logger: Logger,
  reply: FastifyReply,
  context: LogoutPageContext,
): void {
  const raw = reply.raw;
  const originalWriteHead = raw.writeHead.bind(raw);
  const originalWrite = raw.write.bind(raw);
  const originalEnd = raw.end.bind(raw);
  const chunks: Buffer[] = [];

  const push = (chunk: unknown): void => {
    if (chunk === undefined || chunk === null) return;
    if (typeof chunk === "string") chunks.push(Buffer.from(chunk));
    else if (Buffer.isBuffer(chunk)) chunks.push(chunk);
    else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
  };

  // `light-my-request` (Fastify inject) overrides `write`/`end` to collect the
  // payload. Restore the captured originals before flushing or the injected
  // body is lost — the fake `end` delegates back to `this.write`, which would
  // still be our buffering shim.
  const restore = (): void => {
    raw.writeHead = originalWriteHead as typeof raw.writeHead;
    raw.write = originalWrite as typeof raw.write;
    raw.end = originalEnd as typeof raw.end;
  };

  raw.writeHead = ((statusCode: number) => {
    raw.statusCode = statusCode;
    return raw;
  }) as typeof raw.writeHead;

  raw.write = ((chunk: unknown) => {
    push(chunk);
    return true;
  }) as typeof raw.write;

  raw.end = ((chunk?: unknown) => {
    if (typeof chunk !== "function") push(chunk);
    const originalBody = Buffer.concat(chunks).toString("utf8");
    const state = pageState(originalBody);

    if (!state) {
      restore();
      originalWriteHead(raw.statusCode);
      originalEnd(Buffer.concat(chunks));
      return raw;
    }

    let html: string;
    try {
      html = renderLogout(context, state, originalBody);
    } catch (err) {
      logger.warn(
        {
          page: "logout",
          appSlug: context.appSlug,
          err: err instanceof Error ? err.message : String(err),
        },
        "[templates] logout template failed to render; serving the plugin page",
      );
      restore();
      originalWriteHead(raw.statusCode);
      originalEnd(Buffer.concat(chunks));
      return raw;
    }

    const headers = raw.getHeaders();
    delete headers["content-length"];
    headers["content-length"] = String(Buffer.byteLength(html));
    headers["content-type"] = "text/html; charset=utf-8";
    headers["content-security-policy"] = pageSecurityHeaders();
    headers["cache-control"] = "no-store";
    headers["pragma"] = "no-cache";
    headers["x-content-type-options"] = "nosniff";

    restore();
    originalWriteHead(raw.statusCode, headers);
    originalEnd(html);
    return raw;
  }) as typeof raw.end;
}
