import { isIP } from "node:net";
import { z } from "zod";
import "dotenv/config";
import {
  ALIAS_SETS,
  COMPAT_PROFILES,
  SIGNING_ALGS,
  TOKEN_AUTH_METHODS,
  claimMappingsSchema,
  resolveCompat,
} from "./compat/profiles.js";

// Zod's `z.coerce.boolean()` uses `Boolean(value)`, so the string "false"
// becomes `true`. Env flags must be parsed strictly instead: `z.stringbool()`
// accepts true/false, 1/0, yes/no and on/off (case-insensitive), and rejects
// anything else so a typo fails the startup check rather than silently
// enabling a security-sensitive flow. An empty string is treated as unset.
const envBoolean = (defaultValue: boolean) =>
  z
    .union([z.stringbool(), z.literal("")])
    .optional()
    .transform((v) => (v === "" || v === undefined ? defaultValue : v));

// Same strict parsing, but unset stays `undefined` so a profile default applies.
const optionalEnvBoolean = z
  .union([z.stringbool(), z.literal("")])
  .optional()
  .transform((v) => (v === "" ? undefined : v));

const TRUST_PROXY_KEYWORDS = ["loopback", "linklocal", "uniquelocal"];

function isTrustedProxyEntry(entry: string): boolean {
  if (TRUST_PROXY_KEYWORDS.includes(entry)) return true;
  const [address = "", prefix, ...extra] = entry.split("/");
  const family = isIP(address);
  if (family === 0 || extra.length > 0) return false;
  if (prefix === undefined) return true;
  const prefixLength = Number(prefix);
  return (
    /^\d{1,3}$/.test(prefix) &&
    prefixLength >= 1 &&
    prefixLength <= (family === 4 ? 32 : 128)
  );
}

const envSchema = z
  .object({
    PORT: z.coerce.number().int().positive().default(3001),
    HOST: z.string().default("0.0.0.0"),
    NODE_ENV: z
      .enum(["development", "production", "test"])
      .default("development"),
    // Echo every Drizzle query to the console. A bench/diagnostic aid: verbose
    // and statements may carry row values, so production rejects it.
    LOG_SQL: envBoolean(false),
    // In-process TTL cache for the bearer-token audience list.
    // Resource changes propagate within the TTL; the unknown-kid retry picks
    // up a fresh key set within one request. 0 disables the cache and makes
    // every verification hit the database.
    RESOURCE_CACHE_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(0)
      .max(86_400)
      .default(30),

    BETTER_AUTH_SECRET: z.string().min(16),
    BETTER_AUTH_URL: z.string().url(),
    // BetterAuth's built-in per-IP rate limiter. The application also applies
    // its own auth/email buckets in server.ts; disable this only for
    // environments where a shared egress IP makes the default limit unusable
    // (for example, a conformance-suite deployment).
    BETTER_AUTH_RATE_LIMIT_ENABLED: optionalEnvBoolean,
    // Global per-IP request ceiling for every non-exempt route. The default
    // matches a conservative single instance; bigger deployments raise it
    // behind a reverse proxy or load balancer that spreads source IPs.
    RATE_LIMIT_GLOBAL_MAX: z.coerce.number().int().positive().default(600),

    // Per-IP ceiling for the strict sign-in/sign-up/password-reset bucket. The
    // default protects credential endpoints; automated suites raise it instead
    // of disabling the bucket.
    RATE_LIMIT_AUTH_MAX: z.coerce.number().int().positive().default(10),

    // Display name used as TOTP issuer in authenticator apps and as BetterAuth
    // appName. Falls back to a sensible default when unset.
    APP_NAME: z.string().min(1).default("CIRCLE Auth"),

    // Optional logo URL displayed in the UI (sidebar, login, consent). When unset,
    // the frontend falls back to the bundled CIRCLE mark.
    APP_LOGO_URL: z.string().url().optional(),

    // Optional logo for the dark theme. When set, APP_LOGO_URL is used on the
    // light theme and this one on the dark theme, without any automatic
    // adaptation of the colours.
    APP_LOGO_DARK_URL: z.string().url().optional(),

    // Serve a public showcase landing page at `/`. When off (default), `/` goes
    // straight to the sign-in. The administration sign-in lives at `/auth`
    // either way.
    SHOWCASE: envBoolean(false),

    DATABASE_URL: z.string().url(),

    ADMIN_EMAIL: z.string().email().optional(),
    // Bootstrap superadmin password. Minimum 12 characters (startup fails fast
    // with a clear message otherwise); the bootstrap also refuses known
    // default placeholders such as the one in .env.example.
    ADMIN_PASSWORD: z.string().min(12).optional(),

    CORS_ORIGINS: z.string().default("http://localhost:5173"),
    SESSION_DOMAIN: z.string().optional(),

    // Reverse proxies allowed to set `X-Forwarded-*`: comma-separated IPs, CIDR
    // ranges or the keywords loopback / linklocal / uniquelocal. Passed to
    // Fastify's `trustProxy` so `req.ip` is the client address the trusted proxy
    // saw, never a client-supplied one. Empty (secure default) ignores the
    // header; behind a proxy that leaves every client in one rate-limit bucket.
    TRUST_PROXY: z
      .string()
      .optional()
      .transform((value) =>
        value === undefined || value === ""
          ? []
          : value.split(",").map((e) => e.trim()),
      )
      .refine((entries) => entries.every(isTrustedProxyEntry), {
        message:
          "must be comma-separated IPs, CIDR ranges or loopback/linklocal/uniquelocal",
      }),
    // A hop count cannot tell a trusted proxy from a direct client, so Fastify
    // no longer accepts it; a leftover value must not silently stop applying.
    TRUST_PROXY_HOPS: z.string().optional(),

    SMTP_HOST: z.string().optional(),
    SMTP_PORT: z.coerce.number().int().positive().default(587),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    SMTP_FROM: z.string().default("auth-service <no-reply@localhost>"),
    // Optional default Reply-To header injected on every outbound email. When
    // unset, no Reply-To is added (recipients reply to SMTP_FROM).
    MAIL_REPLY_TO: z.string().optional(),

    // Email verification gating. When true (the default in production),
    // BetterAuth refuses to issue a session for an unverified account; the
    // user is sent a verification email and bounced to /verify-email.
    // Explicitly leaving the variable empty keeps the production default.
    REQUIRE_EMAIL_VERIFICATION: z
      .union([z.stringbool(), z.literal("")])
      .optional()
      .transform((v) => (v === "" || v === undefined ? undefined : v)),

    // Opt-in passwordless flows. Both default to false because they expand the
    // attack surface (anyone who knows a user's email can trigger a send).
    // Enable only after rate-limits and SMTP are in place.
    MAGIC_LINK_ENABLED: envBoolean(false),
    EMAIL_OTP_ENABLED: envBoolean(false),

    // ── Phase 5b optional features ─────────────────────────────────────────
    // Reject passwords found in the Have I Been Pwned corpus (k-anonymity: only
    // a 5-char SHA-1 prefix leaves the process). Opt-in because it makes an
    // outbound call on every password write.
    HAVEIBEENPWNED_ENABLED: envBoolean(false),
    // Cookie-based "last used sign-in method" hint. No database column needed.
    LAST_LOGIN_METHOD_ENABLED: envBoolean(true),
    // OAuth 2.0 Device Authorization Grant (RFC 8628). Adds the `deviceCode`
    // table and /device approval page; opt-in because it widens the schema.
    // This is the first-party variant (a device obtains a session).
    DEVICE_AUTHORIZATION_ENABLED: envBoolean(false),
    // RFC 8628 device grant through the OAuth provider: a public client polls
    // /oauth2/token and receives a JWT access token plus a rotating refresh
    // token. Mutually exclusive with DEVICE_AUTHORIZATION_ENABLED because both
    // variants install the same device-authorization plugin.
    OAUTH_DEVICE_GRANT_ENABLED: envBoolean(false),
    // Public client provisioned at startup for reverse-agent enrolment. The
    // resource is the relay's public URL (the token audience); both are required
    // when OAUTH_DEVICE_GRANT_ENABLED is on so a deployment cannot half-configure
    // the flow.
    REVERSE_AGENT_CLIENT_ID: z
      .string()
      .regex(
        /^[a-z0-9][a-z0-9_-]{1,62}$/,
        "must be 2-63 lowercase letters, digits, '_' or '-'",
      )
      .default("reverse-agent"),
    // The reverse agent sends the relay's origin as `resource`, so store the
    // same canonical form instead of whatever path the operator typed.
    REVERSE_AGENT_RESOURCE: z
      .string()
      .url()
      .transform((value) => new URL(value).origin)
      .optional(),
    REVERSE_AGENT_RESOURCE_NAME: z
      .string()
      .min(1)
      .max(100)
      .default("reverse-relay"),
    // Short access-token lifetime on the relay resource; the refresh token keeps
    // the agent enrolled and rotates on every use.
    REVERSE_AGENT_ACCESS_TOKEN_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .max(3600)
      .default(900),
    // One-shot reconciliation of `two_factor_enabled` for pre-existing MFA
    // factors. Off by default because it scans the historical user table.
    MFA_BACKFILL_ENABLED: envBoolean(false),
    // Cross-application resource sharing. Off by default: when unset the
    // gateway authorize/accessible routes are not mounted at all, so existing
    // azp→team behaviour is untouched.
    RESOURCE_SHARING_ENABLED: envBoolean(false),
    // Teams created by one user through the SDK. Counted per creator; the
    // quota is checked under a row lock, so concurrent requests cannot overshoot.
    TEAM_MAX_PER_USER: z.coerce.number().int().positive().default(10),
    // Demo applications one non-admin user may own. Unset: unlimited. A per-user
    // limit set through the machine API overrides it.
    DEVELOPER_MAX_DEMO_APPS: z.preprocess(
      (value) => (value === "" ? undefined : value),
      z.coerce.number().int().min(0).max(1000).optional(),
    ),
    // Comma-separated built-in resource schemes enabled on this deployment.
    // A scheme whose dedicated service/profile is absent stays disabled even
    // when applications enable it.
    RESOURCE_SCHEMES_ENABLED: z.string().default(""),
    // Comma-separated gateway router (meta-model) names advertised with the
    // model entitlements and provisioned as LiteLLM auto-router deployments.
    // Empty by default: a standard auth-service + LiteLLM deployment carries
    // no routing concept.
    GATEWAY_ROUTER_MODELS: z.string().default(""),
    // The application that owns the router resources
    // (`llm://<slug>/<router>`). Required when GATEWAY_ROUTER_MODELS is set.
    GATEWAY_ROUTER_APPLICATION_SLUG: z
      .string()
      .regex(
        /^[a-z0-9][a-z0-9_-]{1,62}$/,
        "must be 2-63 lowercase letters, digits, '_' or '-'",
      )
      .optional(),
    // GPU pools (scheme `gpu`): the relay public URL (the GPU SDK's token
    // audience) and the public device-flow client the GPU SDK authenticates
    // with. Both are required when `gpu` is enabled so a deployment cannot
    // half-configure sharing; there are no defaults.
    GPU_RELAY_URL: z
      .string()
      .url()
      .transform((value) => new URL(value).origin)
      .optional(),
    GPU_SDK_CLIENT_ID: z
      .string()
      .regex(
        /^[a-z0-9][a-z0-9_-]{1,62}$/,
        "must be 2-63 lowercase letters, digits, '_' or '-'",
      )
      .optional(),
    // The application the GPU SDK client acts for: its users are already
    // members of this application, which is the privacy and grant boundary.
    GPU_APPLICATION_SLUG: z
      .string()
      .regex(
        /^[a-z0-9][a-z0-9_-]{1,62}$/,
        "must be 2-63 lowercase letters, digits, '_' or '-'",
      )
      .optional(),
    // Monitoring retention. Startup defaults: 90 days of access events and
    // 400 days of usage records, purged in batches by the sweeper.
    RESOURCE_ACCESS_EVENT_RETENTION_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(3650)
      .default(90),
    RESOURCE_USAGE_RECORD_RETENTION_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(3650)
      .default(400),
    // Revoked or expired grants and spent invitations are deleted this long
    // after they stopped counting.
    RESOURCE_GRANT_RETENTION_DAYS: z.coerce
      .number()
      .int()
      .min(1)
      .max(3650)
      .default(90),
    RESOURCE_RETENTION_SWEEP_HOURS: z.coerce
      .number()
      .int()
      .min(1)
      .max(168)
      .default(24),
    // Lifetime of a signed gateway decision. The gateway caches a decision for
    // at most 30 seconds, so the default leaves a margin without delaying a
    // revocation.
    GATEWAY_DECISION_TTL_S: z.coerce
      .number()
      .int()
      .min(30)
      .max(300)
      .default(60),

    // Long-lived consumer credentials: issued by auth-service, resolved by the
    // LiteLLM hook on every request. The cap counts active keys only.
    PERSONAL_GATEWAY_KEYS_ENABLED: envBoolean(true),
    PERSONAL_GATEWAY_KEYS_MAX_PER_USER: z.coerce
      .number()
      .int()
      .positive()
      .default(20),

    // CAPTCHA on credential endpoints. Deliberately opt-in via CAPTCHA_ENABLED
    // (not merely by setting keys): enabling it rejects sign-in, sign-up and
    // password reset until every client submits `x-captcha-response`, so it must
    // be a conscious action after the widget ships. Requires provider + secret +
    // site key.
    CAPTCHA_ENABLED: envBoolean(false),
    CAPTCHA_PROVIDER: z
      .enum([
        "cloudflare-turnstile",
        "google-recaptcha",
        "hcaptcha",
        "captchafox",
      ])
      .optional(),
    CAPTCHA_SECRET_KEY: z.string().optional(),
    // Public site key. Not exposed to clients: no widget ships yet (see the roadmap).
    CAPTCHA_SITE_KEY: z.string().optional(),
    // Comma-separated override of the protected endpoint list (defaults to
    // sign-up, sign-in and password reset).
    CAPTCHA_ENDPOINTS: z.string().optional(),

    // Optional Redis URL for shared rate-limit state across instances. When
    // unset, the in-memory buckets are used (single-instance only).
    REDIS_URL: z.string().url().optional(),

    // Compatibility with the identity provider an instance replaces. The profile
    // supplies defaults; every variable below overrides it, and `custom` starts
    // from the plain defaults. See src/compat/profiles.ts.
    COMPAT_PROFILE: z.enum(COMPAT_PROFILES).default("default"),
    TOKEN_ENDPOINT_AUTH_METHOD: z.enum(TOKEN_AUTH_METHODS).optional(),
    JWT_PRIMARY_ALG: z.enum(SIGNING_ALGS).optional(),
    DEFAULT_AUDIENCE: optionalEnvBoolean,
    AUDIENCE_PARAM: optionalEnvBoolean,
    CLAIM_MAPPINGS: z
      .string()
      .optional()
      .transform((raw, ctx) => {
        if (raw === undefined) return undefined;
        try {
          const result = claimMappingsSchema.safeParse(JSON.parse(raw));
          if (result.success) return result.data;
          ctx.addIssue({
            code: "custom",
            message: `invalid claim mappings: ${result.error.message}`,
          });
        } catch {
          ctx.addIssue({ code: "custom", message: "must be valid JSON" });
        }
        return z.NEVER;
      }),
    COMPAT_ALIASES: z
      .string()
      .optional()
      .transform((raw, ctx) => {
        if (raw === undefined) return undefined;
        const names = raw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const valid = z.array(z.enum(ALIAS_SETS)).safeParse(names);
        if (valid.success) return valid.data;
        ctx.addIssue({
          code: "custom",
          message: `must be a comma-separated list of ${ALIAS_SETS.join(", ")}`,
        });
        return z.NEVER;
      }),

    // Templates directory — optional, allows overriding login/register/verify-email pages
    // per-application (mount a volume at this path in Docker)
    TEMPLATES_DIR: z.string().optional(),

    // Stripe (optional — billing integration)
    STRIPE_SECRET_KEY: z.string().optional(),
    STRIPE_WEBHOOK_SECRET: z.string().optional(),

    // Model Context Protocol server. Disabled by default: enabling it exposes
    // `/mcp` to OAuth bearer tokens carrying the MCP scopes.
    MCP_ENABLED: envBoolean(false),
    // Optional comma-separated OAuth client ids allowed to call `/mcp`. Empty
    // means any client whose token carries the MCP scopes.
    MCP_ALLOWED_CLIENT_IDS: z.string().optional(),

    // Bounds of an online wallet top-up, in whole euros. Currency conversion for
    // the customer is delegated to Stripe (Adaptive Pricing).
    WALLET_TOPUP_MIN_EUR: z.coerce.number().int().positive().default(5),
    WALLET_TOPUP_MAX_EUR: z.coerce.number().int().positive().default(500),

    // Terms the user accepts when saving a card for automatic top-ups; linked
    // from the Stripe Checkout consent text.
    WALLET_AUTO_TOPUP_TERMS_URL: z.string().url().optional(),

    // Pricing of LLM usage reported by the gateway in US dollars: the rate is
    // explicit on purpose (no silent default for money) and the margin is a
    // percentage added on top of the provider cost.
    WALLET_USD_TO_EUR_RATE: z
      .string()
      .regex(/^[0-9]{1,3}(\.[0-9]{1,8})?$/)
      .refine((v) => Number(v) > 0, "must be positive")
      .optional(),
    WALLET_MARGIN_PERCENT: z.coerce.number().int().min(0).max(1000).default(0),

    // LLM gateway (LiteLLM) inventory API. The key is a read-only virtual key
    // written by `litellm-provision` on a volume this service reads. It is used
    // only to mirror models, agents and MCP servers for entitlement resolution.
    LITELLM_URL: z.string().url().optional(),
    LITELLM_INVENTORY_KEY_FILE: z
      .string()
      .min(1)
      .default("/run/litellm-provisioner/inventory-key"),
    // SSH gateway contract. The envelope key encrypts resource identity keys;
    // it is only required when the ssh scheme is enabled and a resource is set
    // up. The public host/port build the validation command shown to owners.
    SSH_GATEWAY_ENVELOPE_KEY: z.string().min(1).optional(),
    SSH_GATEWAY_VALIDATION_HOST: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.string().min(1).max(255).optional(),
    ),
    SSH_GATEWAY_EGRESS_IP: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z
        .string()
        .refine(
          (v) => isTrustedProxyEntry(v) && !TRUST_PROXY_KEYWORDS.includes(v),
          "must be an IP or CIDR",
        )
        .optional(),
    ),
    SSH_GATEWAY_PORT: z.coerce.number().int().min(1).max(65535).default(2222),

    // OAuth social providers (optional — each requires CLIENT_ID + CLIENT_SECRET)
    GOOGLE_CLIENT_ID: z.string().optional(),
    GOOGLE_CLIENT_SECRET: z.string().optional(),
    GITHUB_CLIENT_ID: z.string().optional(),
    GITHUB_CLIENT_SECRET: z.string().optional(),
    LINKEDIN_CLIENT_ID: z.string().optional(),
    LINKEDIN_CLIENT_SECRET: z.string().optional(),
    MICROSOFT_CLIENT_ID: z.string().optional(),
    MICROSOFT_CLIENT_SECRET: z.string().optional(),
    APPLE_CLIENT_ID: z.string().optional(),
    APPLE_CLIENT_SECRET: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production" && data.LOG_SQL) {
      ctx.addIssue({
        code: "custom",
        path: ["LOG_SQL"],
        message:
          "must not be enabled in production (query parameters may contain credentials)",
      });
    }
    if (data.OAUTH_DEVICE_GRANT_ENABLED && data.DEVICE_AUTHORIZATION_ENABLED) {
      ctx.addIssue({
        code: "custom",
        path: ["OAUTH_DEVICE_GRANT_ENABLED"],
        message:
          "cannot be combined with DEVICE_AUTHORIZATION_ENABLED; both install the device-authorization plugin",
      });
    }
    if (data.OAUTH_DEVICE_GRANT_ENABLED && !data.REVERSE_AGENT_RESOURCE) {
      ctx.addIssue({
        code: "custom",
        path: ["REVERSE_AGENT_RESOURCE"],
        message: "is required when OAUTH_DEVICE_GRANT_ENABLED is on",
      });
    }
    const enabledSchemes = data.RESOURCE_SCHEMES_ENABLED.split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    const routerModels = data.GATEWAY_ROUTER_MODELS.split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (routerModels.length > 0 && !data.GATEWAY_ROUTER_APPLICATION_SLUG) {
      ctx.addIssue({
        code: "custom",
        path: ["GATEWAY_ROUTER_APPLICATION_SLUG"],
        message: "is required when GATEWAY_ROUTER_MODELS is set",
      });
    }
    if (routerModels.length > 0 && data.GATEWAY_ROUTER_APPLICATION_SLUG) {
      const prefix = `${data.GATEWAY_ROUTER_APPLICATION_SLUG}/`;
      if (!routerModels.every((model) => model.startsWith(prefix))) {
        ctx.addIssue({
          code: "custom",
          path: ["GATEWAY_ROUTER_MODELS"],
          message: `every router model must start with '${prefix}' (the owning application namespace)`,
        });
      }
    }
    if (routerModels.length > 0 && !data.RESOURCE_SHARING_ENABLED) {
      ctx.addIssue({
        code: "custom",
        path: ["GATEWAY_ROUTER_MODELS"],
        message: "requires RESOURCE_SHARING_ENABLED",
      });
    }
    if (routerModels.length > 0 && !enabledSchemes.includes("llm")) {
      ctx.addIssue({
        code: "custom",
        path: ["RESOURCE_SCHEMES_ENABLED"],
        message: "the llm scheme is required when GATEWAY_ROUTER_MODELS is set",
      });
    }
    if (enabledSchemes.includes("gpu") && !data.RESOURCE_SHARING_ENABLED) {
      ctx.addIssue({
        code: "custom",
        path: ["RESOURCE_SCHEMES_ENABLED"],
        message: "the gpu scheme requires RESOURCE_SHARING_ENABLED",
      });
    }
    if (enabledSchemes.includes("gpu") && !data.GPU_RELAY_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["GPU_RELAY_URL"],
        message: "is required when the gpu scheme is enabled",
      });
    }
    if (enabledSchemes.includes("gpu") && !data.GPU_SDK_CLIENT_ID) {
      ctx.addIssue({
        code: "custom",
        path: ["GPU_SDK_CLIENT_ID"],
        message: "is required when the gpu scheme is enabled",
      });
    }
    if (enabledSchemes.includes("gpu") && !data.GPU_APPLICATION_SLUG) {
      ctx.addIssue({
        code: "custom",
        path: ["GPU_APPLICATION_SLUG"],
        message: "is required when the gpu scheme is enabled",
      });
    }
    if (enabledSchemes.includes("gpu") && !data.OAUTH_DEVICE_GRANT_ENABLED) {
      ctx.addIssue({
        code: "custom",
        path: ["OAUTH_DEVICE_GRANT_ENABLED"],
        message:
          "the gpu scheme requires OAUTH_DEVICE_GRANT_ENABLED so the SDK can sign in",
      });
    }
    if (data.TRUST_PROXY_HOPS !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["TRUST_PROXY_HOPS"],
        message:
          "was replaced by TRUST_PROXY (trusted proxy addresses or CIDRs)",
      });
    }
    if (data.WALLET_TOPUP_MIN_EUR > data.WALLET_TOPUP_MAX_EUR) {
      ctx.addIssue({
        code: "custom",
        path: ["WALLET_TOPUP_MIN_EUR"],
        message: "must not exceed WALLET_TOPUP_MAX_EUR",
      });
    }
    if (data.APP_LOGO_DARK_URL && !data.APP_LOGO_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["APP_LOGO_DARK_URL"],
        message: "requires APP_LOGO_URL (the light-theme logo)",
      });
    }
    // A half-configured CAPTCHA would otherwise silently stay disabled (all
    // three fields are required by `captcha.enabled`), or — if it did activate
    // without a site key — lock every credential flow out. Fail fast instead.
    if (
      data.CAPTCHA_ENABLED &&
      (!data.CAPTCHA_PROVIDER ||
        !data.CAPTCHA_SECRET_KEY ||
        !data.CAPTCHA_SITE_KEY)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["CAPTCHA_ENABLED"],
        message:
          "requires CAPTCHA_PROVIDER, CAPTCHA_SECRET_KEY and CAPTCHA_SITE_KEY",
      });
    }
  });

// Docker Compose passes unset variables as empty strings. Treat those as
// absent so `.default()` / `.optional()` apply instead of failing validation
// (e.g. an empty ADMIN_EMAIL must not be rejected as an invalid email).
const rawEnv = Object.fromEntries(
  Object.entries(process.env).filter(([, value]) => value !== ""),
);
const parsed = envSchema.safeParse(rawEnv);

if (!parsed.success) {
  process.stderr.write("Invalid environment variables:\n");
  for (const issue of parsed.error.issues) {
    process.stderr.write(`  ${issue.path.join(".")}: ${issue.message}\n`);
  }
  process.exit(1);
}

// Email-flow gating: in production, any active email-sending feature requires
// a real SMTP host. The historical `requireEmailVerification` default was
// `false`; we keep that fallback in dev/test but flip it to `true` in prod.
const isProduction = parsed.data.NODE_ENV === "production";
const requireEmailVerification =
  parsed.data.REQUIRE_EMAIL_VERIFICATION ?? isProduction;
const anyEmailFlowEnabled =
  requireEmailVerification ||
  parsed.data.MAGIC_LINK_ENABLED ||
  parsed.data.EMAIL_OTP_ENABLED;

if (isProduction && anyEmailFlowEnabled && !parsed.data.SMTP_HOST) {
  process.stderr.write(
    "Invalid environment configuration:\n" +
      "  SMTP_HOST is required in production when REQUIRE_EMAIL_VERIFICATION, " +
      "MAGIC_LINK_ENABLED, or EMAIL_OTP_ENABLED is on.\n" +
      "  Either set SMTP_HOST, or disable the email-dependent flows.\n",
  );
  process.exit(1);
}

export const config = {
  port: parsed.data.PORT,
  host: parsed.data.HOST,
  nodeEnv: parsed.data.NODE_ENV,
  logSql: parsed.data.LOG_SQL,
  betterAuth: {
    secret: parsed.data.BETTER_AUTH_SECRET,
    url: parsed.data.BETTER_AUTH_URL,
    rateLimitEnabled: parsed.data.BETTER_AUTH_RATE_LIMIT_ENABLED,
  },
  rateLimit: {
    globalMax: parsed.data.RATE_LIMIT_GLOBAL_MAX,
    authMax: parsed.data.RATE_LIMIT_AUTH_MAX,
  },
  verificationCache: {
    resourcesTtlSeconds: parsed.data.RESOURCE_CACHE_TTL_SECONDS,
  },
  isDev: parsed.data.NODE_ENV === "development",
  appName: parsed.data.APP_NAME,
  appLogoUrl: parsed.data.APP_LOGO_URL,
  appLogoDarkUrl: parsed.data.APP_LOGO_DARK_URL,
  showcase: parsed.data.SHOWCASE,
  db: {
    url: parsed.data.DATABASE_URL,
  },
  bootstrap: {
    adminEmail: parsed.data.ADMIN_EMAIL,
    adminPassword: parsed.data.ADMIN_PASSWORD,
  },
  cors: {
    origins: parsed.data.CORS_ORIGINS.split(",").map((o) => o.trim()),
  },
  session: {
    domain: parsed.data.SESSION_DOMAIN,
  },
  trustProxy: parsed.data.TRUST_PROXY,
  smtp: {
    host: parsed.data.SMTP_HOST,
    port: parsed.data.SMTP_PORT,
    user: parsed.data.SMTP_USER,
    pass: parsed.data.SMTP_PASS,
    from: parsed.data.SMTP_FROM,
    replyTo: parsed.data.MAIL_REPLY_TO,
  },
  email: {
    requireVerification: requireEmailVerification,
    magicLinkEnabled: parsed.data.MAGIC_LINK_ENABLED,
    otpEnabled: parsed.data.EMAIL_OTP_ENABLED,
  },
  features: {
    haveIBeenPwned: parsed.data.HAVEIBEENPWNED_ENABLED,
    lastLoginMethod: parsed.data.LAST_LOGIN_METHOD_ENABLED,
    deviceAuthorization: parsed.data.DEVICE_AUTHORIZATION_ENABLED,
    oauthDeviceGrant: parsed.data.OAUTH_DEVICE_GRANT_ENABLED,
    mfaBackfill: parsed.data.MFA_BACKFILL_ENABLED,
    resourceSharing: parsed.data.RESOURCE_SHARING_ENABLED,
  },
  teams: {
    maxPerUser: parsed.data.TEAM_MAX_PER_USER,
  },
  developer: {
    maxDemoApps: parsed.data.DEVELOPER_MAX_DEMO_APPS ?? null,
  },
  reverseAgent: {
    clientId: parsed.data.REVERSE_AGENT_CLIENT_ID,
    resource: parsed.data.REVERSE_AGENT_RESOURCE,
    resourceName: parsed.data.REVERSE_AGENT_RESOURCE_NAME,
    accessTokenTtlSeconds: parsed.data.REVERSE_AGENT_ACCESS_TOKEN_TTL_SECONDS,
  },
  resources: {
    enabledSchemes: parsed.data.RESOURCE_SCHEMES_ENABLED.split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
    routerModels: [
      ...new Set(
        parsed.data.GATEWAY_ROUTER_MODELS.split(",")
          .map((entry) => entry.trim())
          .filter(Boolean),
      ),
    ],
    routerApplicationSlug: parsed.data.GATEWAY_ROUTER_APPLICATION_SLUG ?? null,
    accessEventRetentionDays: parsed.data.RESOURCE_ACCESS_EVENT_RETENTION_DAYS,
    usageRecordRetentionDays: parsed.data.RESOURCE_USAGE_RECORD_RETENTION_DAYS,
    grantRetentionDays: parsed.data.RESOURCE_GRANT_RETENTION_DAYS,
    retentionSweepHours: parsed.data.RESOURCE_RETENTION_SWEEP_HOURS,
    decisionTtlSeconds: parsed.data.GATEWAY_DECISION_TTL_S,
  },
  gpu: {
    relayUrl: parsed.data.GPU_RELAY_URL,
    sdkClientId: parsed.data.GPU_SDK_CLIENT_ID,
    applicationSlug: parsed.data.GPU_APPLICATION_SLUG,
  },
  personalGatewayKeys: {
    enabled: parsed.data.PERSONAL_GATEWAY_KEYS_ENABLED,
    maxPerUser: parsed.data.PERSONAL_GATEWAY_KEYS_MAX_PER_USER,
  },
  captcha: {
    enabled: !!(
      parsed.data.CAPTCHA_ENABLED &&
      parsed.data.CAPTCHA_PROVIDER &&
      parsed.data.CAPTCHA_SECRET_KEY &&
      parsed.data.CAPTCHA_SITE_KEY
    ),
    provider: parsed.data.CAPTCHA_PROVIDER,
    secretKey: parsed.data.CAPTCHA_SECRET_KEY,
    siteKey: parsed.data.CAPTCHA_SITE_KEY,
    endpoints: parsed.data.CAPTCHA_ENDPOINTS
      ? parsed.data.CAPTCHA_ENDPOINTS.split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined,
  },
  redis: {
    url: parsed.data.REDIS_URL,
  },
  compat: resolveCompat({
    profile: parsed.data.COMPAT_PROFILE,
    tokenAuthMethod: parsed.data.TOKEN_ENDPOINT_AUTH_METHOD,
    signingAlg: parsed.data.JWT_PRIMARY_ALG,
    defaultAudience: parsed.data.DEFAULT_AUDIENCE,
    audienceParam: parsed.data.AUDIENCE_PARAM,
    claimMappings: parsed.data.CLAIM_MAPPINGS,
    aliases: parsed.data.COMPAT_ALIASES,
  }),
  stripe: {
    secretKey: parsed.data.STRIPE_SECRET_KEY,
    webhookSecret: parsed.data.STRIPE_WEBHOOK_SECRET,
  },
  mcp: {
    enabled: parsed.data.MCP_ENABLED,
    allowedClientIds: (parsed.data.MCP_ALLOWED_CLIENT_IDS ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean),
    resourceUrl: `${parsed.data.BETTER_AUTH_URL.replace(/\/+$/, "")}/mcp`,
  },
  wallet: {
    minTopupCents: parsed.data.WALLET_TOPUP_MIN_EUR * 100,
    maxTopupCents: parsed.data.WALLET_TOPUP_MAX_EUR * 100,
    autoTopupTermsUrl: parsed.data.WALLET_AUTO_TOPUP_TERMS_URL,
    usdToEurRate: parsed.data.WALLET_USD_TO_EUR_RATE,
    marginPercent: parsed.data.WALLET_MARGIN_PERCENT,
  },
  litellm: {
    url: parsed.data.LITELLM_URL?.replace(/\/+$/, ""),
    inventoryKeyFile: parsed.data.LITELLM_INVENTORY_KEY_FILE,
  },
  sshGateway: {
    envelopeKey: parsed.data.SSH_GATEWAY_ENVELOPE_KEY,
    validationHost: parsed.data.SSH_GATEWAY_VALIDATION_HOST,
    egressIp: parsed.data.SSH_GATEWAY_EGRESS_IP,
    port: parsed.data.SSH_GATEWAY_PORT,
  },
  templatesDir: parsed.data.TEMPLATES_DIR || null,
  providers: {
    google: {
      enabled: !!(
        parsed.data.GOOGLE_CLIENT_ID && parsed.data.GOOGLE_CLIENT_SECRET
      ),
      clientId: parsed.data.GOOGLE_CLIENT_ID,
      clientSecret: parsed.data.GOOGLE_CLIENT_SECRET,
    },
    github: {
      enabled: !!(
        parsed.data.GITHUB_CLIENT_ID && parsed.data.GITHUB_CLIENT_SECRET
      ),
      clientId: parsed.data.GITHUB_CLIENT_ID,
      clientSecret: parsed.data.GITHUB_CLIENT_SECRET,
    },
    linkedin: {
      enabled: !!(
        parsed.data.LINKEDIN_CLIENT_ID && parsed.data.LINKEDIN_CLIENT_SECRET
      ),
      clientId: parsed.data.LINKEDIN_CLIENT_ID,
      clientSecret: parsed.data.LINKEDIN_CLIENT_SECRET,
    },
    microsoft: {
      enabled: !!(
        parsed.data.MICROSOFT_CLIENT_ID && parsed.data.MICROSOFT_CLIENT_SECRET
      ),
      clientId: parsed.data.MICROSOFT_CLIENT_ID,
      clientSecret: parsed.data.MICROSOFT_CLIENT_SECRET,
    },
    apple: {
      enabled: !!(
        parsed.data.APPLE_CLIENT_ID && parsed.data.APPLE_CLIENT_SECRET
      ),
      clientId: parsed.data.APPLE_CLIENT_ID,
      clientSecret: parsed.data.APPLE_CLIENT_SECRET,
    },
  },
} as const;
