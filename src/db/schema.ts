import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  boolean,
  timestamp,
  jsonb,
  numeric,
  bigint,
  integer,
  uniqueIndex,
  index,
  primaryKey,
  check,
} from "drizzle-orm/pg-core";
import { organization, user } from "./auth-schema.js";

// ── Applications ──────────────────────────────────────────────────────────────
export const applications = pgTable(
  "applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description"),
    isActive: boolean("is_active").notNull().default(true),
    skipConsent: boolean("skip_consent").notNull().default(false),
    isMfaRequired: boolean("is_mfa_required").notNull().default(false),
    // Self-registration is opt-in per application: default false so a
    // misconfigured app cannot silently open public sign-up.
    allowRegister: boolean("allow_register").notNull().default(false),
    // How the application presents billing. `none`: no billing pages (the
    // default). `delegated`: the service serves the subscribe, invoices and
    // billing-usage pages for it. The application keeps its own UI otherwise.
    billingMode: text("billing_mode").notNull().default("none"),
    resourceSharingEnabled: boolean("resource_sharing_enabled")
      .notNull()
      .default(false),
    // Lets the application's users create and join teams through the SDK.
    teamsEnabled: boolean("teams_enabled").notNull().default(false),
    // Receives a `read` grant on every relay model when it is declared, so the
    // owner can use it there at once. The owner can revoke the grant.
    autoShareRelayModels: boolean("auto_share_relay_models")
      .notNull()
      .default(false),
    // Public endpoint auth-service POSTs signed resource-sharing events to.
    resourceWebhookUrl: text("resource_webhook_url"),
    // AES-256-GCM ciphertext of the HMAC secret; never logged or returned
    // outside the admin application view.
    resourceWebhookSecret: text("resource_webhook_secret"),
    allowedScopes: text("allowed_scopes")
      .array()
      .notNull()
      .default(["openid", "profile", "email"]),
    redirectUris: text("redirect_uris").array().notNull().default([]),
    isPublic: boolean("is_public").notNull().default(false),
    // Infrastructure applications (the gateway, its machine client, its admin
    // sign-in) provisioned by scripts: hidden from the admin list by default and
    // not deletable.
    isSystem: boolean("is_system").notNull().default(false),
    // First-party applications count their gateway traffic as application usage.
    // External IDEs and third-party clients are not internal: their usage is
    // reported as direct calls. Existing rows are migrated to true manually.
    isInternal: boolean("is_internal").notNull().default(false),
    // Demo applications are flagged as such on their sign-in pages and e-mails.
    // Every application starts in demo; only an administrator switches it to
    // production.
    demoMode: boolean("demo_mode").notNull().default(true),
    // Platform roles this application's machine client may grant or revoke
    // (`users:roles:grant`). Superadmin-set; capped by `GRANTABLE_ROLES`.
    grantableRoles: text("grantable_roles").array().notNull().default([]),
    // Set while the platform keeps the application suspended: the owner cannot
    // re-enable it, only the platform lifts the suspension.
    suspendedAt: timestamp("suspended_at", { withTimezone: true }),
    // Account that created the application, as organizations record theirs.
    // Nullable: applications provisioned by scripts have no creator.
    createdBy: text("created_by").references(() => user.id, {
      onDelete: "set null",
    }),
    url: text("url"),
    // RFC 8707 resource identifiers (other applications' URLs, e.g. LiteLLM)
    // this application may request access tokens for.
    allowedResources: text("allowed_resources").array().notNull().default([]),
    icon: text("icon"),
    enabledSocialProviders: text("enabled_social_providers").array(),
    // Free-form per-application metadata. Stored as a flat string→string map
    // and surfaced inside the JWT under the `client_attrs` field (per EMQX 5
    // / RFC-style client attribute convention). Resource servers reference
    // entries via placeholders such as ${client_attrs.agent_owner}. Reserved
    // OIDC/OAuth claim names are filtered out at injection time.
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("applications_slug_idx").on(t.slug),
    index("applications_created_by_idx").on(t.createdBy),
    // `u-` is the namespace of user-owned resources, so no slug may use it.
    check("applications_slug_namespace_check", sql`${t.slug} !~ '^u-'`),
    check(
      "applications_billing_mode_check",
      sql`${t.billingMode} IN ('none', 'delegated')`,
    ),
  ],
);

// Per-user limits an operator or a trusted machine client adjusts. A missing
// row means the instance default applies.
export const userLimits = pgTable(
  "user_limits",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: integer("value").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.key] }),
    check("user_limits_key_check", sql`${t.key} IN ('max_demo_apps')`),
    check("user_limits_value_check", sql`${t.value} >= 0`),
  ],
);

// Audit of the privileged changes a machine client makes (roles, limits,
// application state). The caller is the client id at the time of the call.
export const machineActionEvents = pgTable(
  "machine_action_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    clientId: text("client_id").notNull(),
    action: text("action").notNull(),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    detail: jsonb("detail").notNull().default({}),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("machine_action_events_subject_idx").on(
      t.subjectType,
      t.subjectId,
      t.createdAt,
    ),
    check(
      "machine_action_events_subject_type_check",
      sql`${t.subjectType} IN ('user', 'application')`,
    ),
  ],
);

// ── User Applications ─────────────────────────────────────────────────────────
export const userApplications = pgTable(
  "user_applications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    isActive: boolean("is_active").notNull().default(true),
    subscriptionPlanId: uuid("subscription_plan_id").references(
      () => subscriptionPlans.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("user_applications_user_app_idx").on(t.userId, t.applicationId),
  ],
);

// ── App Roles ─────────────────────────────────────────────────────────────────
export const appRoles = pgTable(
  "app_roles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [uniqueIndex("app_roles_app_name_idx").on(t.applicationId, t.name)],
);

// ── App Permissions ───────────────────────────────────────────────────────────
export const appPermissions = pgTable(
  "app_permissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    resource: text("resource").notNull(),
    action: text("action").notNull().default("read"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("app_permissions_app_resource_action_idx").on(
      t.applicationId,
      t.resource,
      t.action,
    ),
  ],
);

// ── App Role Permissions (join) ───────────────────────────────────────────────
export const appRolePermissions = pgTable(
  "app_role_permissions",
  {
    roleId: uuid("role_id")
      .notNull()
      .references(() => appRoles.id, { onDelete: "cascade" }),
    permissionId: uuid("permission_id")
      .notNull()
      .references(() => appPermissions.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionId] })],
);

// ── User App Roles ────────────────────────────────────────────────────────────
export const userAppRoles = pgTable(
  "user_app_roles",
  {
    userId: text("user_id").notNull(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    roleId: uuid("role_id")
      .notNull()
      .references(() => appRoles.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.applicationId, t.roleId] })],
);

// ── App Delegations ───────────────────────────────────────────────────────────
// Explicit, least-privilege owner administration for users who are not members
// of the application's built-in `admin` role. An `admin` role membership is the
// application's initial owner representation and implies every permission; a
// delegation row grants exactly one owner permission.
export const appDelegations = pgTable(
  "app_delegation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    permission: text("permission").notNull(),
    status: text("status").notNull().default("active"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("app_delegation_user_app_permission_idx").on(
      t.userId,
      t.applicationId,
      t.permission,
    ),
    index("app_delegation_lookup_idx").on(t.userId, t.applicationId, t.status),
    check(
      "app_delegation_permission_check",
      sql`${t.permission} IN ('resources:read', 'resources:manage', 'grants:manage')`,
    ),
    check(
      "app_delegation_status_check",
      sql`${t.status} IN ('active', 'revoked')`,
    ),
  ],
);

// ── Subscription Plans ────────────────────────────────────────────────────────
export const subscriptionPlans = pgTable(
  "subscription_plans",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    description: text("description"),
    stripeProductId: text("stripe_product_id"),
    features: jsonb("features").notNull().default({}),
    isDefault: boolean("is_default").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("subscription_plans_app_name_idx").on(t.applicationId, t.name),
  ],
);

// ── Subscription Plan Prices ──────────────────────────────────────────────────
// One billable line of a plan. A `fixed` row is a recurring or one-off price; a
// `metered` row is a usage-based price backed by a Stripe meter, with its own
// hard cap. `amount` is the total (fixed) or the price per unit (metered), in
// the smallest currency unit. See the Stripe billing programme plan.
export const subscriptionPlanPrices = pgTable(
  "subscription_plan_prices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    planId: uuid("plan_id")
      .notNull()
      .references(() => subscriptionPlans.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    amount: numeric("amount").notNull(), // smallest currency unit (e.g. cents)
    currency: text("currency").notNull().default("usd"),
    interval: text("interval").notNull().default("month"), // "month" | "year" | "one_time"
    billingType: text("billing_type").notNull().default("fixed"), // "fixed" | "metered"
    featureKey: text("feature_key"), // metered: usage key the apps report
    unit: text("unit"), // metered: label of the billed unit
    usageLimit: integer("usage_limit"), // metered: hard cap per period, -1 = unlimited
    stripePriceId: text("stripe_price_id"),
    stripeMeterId: text("stripe_meter_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("subscription_plan_prices_plan_feature_idx").on(
      t.planId,
      t.featureKey,
    ),
    check(
      "subscription_plan_prices_billing_type_check",
      sql`${t.billingType} IN ('fixed', 'metered')`,
    ),
    check(
      "subscription_plan_prices_metered_check",
      sql`${t.billingType} <> 'metered' OR (${t.featureKey} IS NOT NULL AND ${t.unit} IS NOT NULL AND ${t.usageLimit} IS NOT NULL AND ${t.interval} <> 'one_time')`,
    ),
    check(
      "subscription_plan_prices_fixed_check",
      sql`${t.billingType} <> 'fixed' OR (${t.featureKey} IS NULL AND ${t.unit} IS NULL AND ${t.usageLimit} IS NULL AND ${t.stripeMeterId} IS NULL)`,
    ),
    check(
      "subscription_plan_prices_usage_limit_check",
      sql`${t.usageLimit} IS NULL OR ${t.usageLimit} = -1 OR ${t.usageLimit} > 0`,
    ),
  ],
);

// ── User Subscriptions ────────────────────────────────────────────────────────
export const userSubscriptions = pgTable(
  "user_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    planId: uuid("plan_id")
      .notNull()
      .references(() => subscriptionPlans.id, { onDelete: "restrict" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    isActive: boolean("is_active").notNull().default(true),
    // Stripe linkage (null for plan assignments made by an admin or the
    // default-plan rule). `stripe_subscription_id` is the key used to reconcile
    // webhook events back to the row when the metadata is missing.
    stripeSubscriptionId: text("stripe_subscription_id"),
    stripeStatus: text("stripe_status"),
    currentPeriodStart: timestamp("current_period_start", {
      withTimezone: true,
    }),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    canceledAt: timestamp("canceled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("user_subscriptions_user_app_idx").on(
      t.userId,
      t.applicationId,
    ),
    uniqueIndex("user_subscriptions_stripe_idx").on(t.stripeSubscriptionId),
  ],
);

// ── User Subscription Events ──────────────────────────────────────────────────
// Audit trail of plan changes that move no money and therefore cannot live in
// the wallet ledger. One row per effective change: a re-assignment to the same
// plan is a no-op and is never recorded. `source` distinguishes the actor path
// (an administrator, the user themselves, the default-plan rule, or a Stripe
// webhook) so an operator can tell an automatic assignment from a manual one.
export const userSubscriptionEvents = pgTable(
  "user_subscription_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    // Null for automatic paths (`default`, `stripe`).
    actorUserId: text("actor_user_id"),
    source: text("source").notNull(),
    action: text("action").notNull(),
    fromPlanId: uuid("from_plan_id").references(() => subscriptionPlans.id, {
      onDelete: "set null",
    }),
    toPlanId: uuid("to_plan_id").references(() => subscriptionPlans.id, {
      onDelete: "set null",
    }),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("user_subscription_events_user_app_created_idx").on(
      t.userId,
      t.applicationId,
      t.createdAt,
    ),
    index("user_subscription_events_app_created_idx").on(
      t.applicationId,
      t.createdAt,
    ),
    check(
      "user_subscription_events_source_check",
      sql`${t.source} IN ('admin', 'self', 'default', 'stripe')`,
    ),
    check(
      "user_subscription_events_action_check",
      sql`${t.action} IN ('assigned', 'changed', 'removed')`,
    ),
  ],
);

// ── Consumption Entries ───────────────────────────────────────────────────────
export const consumptionEntries = pgTable(
  "consumption_entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: numeric("value").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("consumption_entries_user_app_key_idx").on(
      t.userId,
      t.applicationId,
      t.key,
    ),
  ],
);

// ── Consumption Aggregates ────────────────────────────────────────────────────
export const consumptionAggregates = pgTable(
  "consumption_aggregates",
  {
    userId: text("user_id").notNull(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    total: numeric("total").notNull().default("0"),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.applicationId, t.key] })],
);

// ── Login History ─────────────────────────────────────────────────────────────
// Append-only log of successful login events. One row per OAuth token
// issuance to an application (applicationId set) and one row per direct
// sign-in to the auth-service admin dashboard (applicationId null).
// Powers session→app attribution, last-login columns, per-app history modal,
// and dashboard/app-card activity charts.
export const loginHistory = pgTable(
  "login_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    sessionId: text("session_id"),
    loggedAt: timestamp("logged_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
  },
  (t) => [
    index("login_history_user_logged_idx").on(t.userId, t.loggedAt),
    index("login_history_app_logged_idx").on(t.applicationId, t.loggedAt),
  ],
);

// ── Registration Invitations ──────────────────────────────────────────────────
// An administrator grants one person the right to create an account for one
// application even though self-registration is closed. The token is emailed as
// a link, stored only as a hash, single-use (`consumedAt`) and time-limited
// (`expiresAt`). Redemption creates the account with a verified address, then
// grants application access — the admin has vouched for the person.
export const registrationInvitations = pgTable(
  "registration_invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    // SHA-256 (base64url) of the emailed token; the plaintext is never stored.
    tokenHash: text("token_hash").notNull(),
    invitedByUserId: text("invited_by_user_id").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("registration_invitations_token_hash_idx").on(t.tokenHash),
    index("registration_invitations_email_idx").on(t.email),
    index("registration_invitations_app_idx").on(t.applicationId),
  ],
);

// ── Team invitation tokens ────────────────────────────────────────────────────
// A team owner issues a shareable token; redeeming it adds the caller to the
// team as a `member`. Only the SHA-256 (base64url) of the token is stored, and
// at most one token per team is active: issuing a new one revokes the previous.
export const teamInvitationTokens = pgTable(
  "team_invitation_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    createdBy: text("created_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("team_invitation_tokens_token_hash_idx").on(t.tokenHash),
    uniqueIndex("team_invitation_tokens_active_idx")
      .on(t.organizationId)
      .where(sql`${t.revokedAt} is null`),
  ],
);

// ── Team member bans ──────────────────────────────────────────────────────────
// A banned member loses the membership and cannot rejoin the team (invitation
// token or public join) until the row is removed. The user id is kept so the
// ban binds to the account, not to an e-mail address.
export const teamMemberBans = pgTable(
  "team_member_bans",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    bannedBy: text("banned_by")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.organizationId, t.userId] }),
    index("team_member_bans_user_idx").on(t.userId),
  ],
);

// ── Stripe Events ─────────────────────────────────────────────────────────────
// Idempotency ledger keyed by the Stripe event id. A webhook event is recorded
// before it is handled; Stripe's at-least-once retries are then deduplicated
// instead of double-applying subscription state.
export const stripeEvents = pgTable("stripe_events", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  processedAt: timestamp("processed_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// ── Billing Customers ─────────────────────────────────────────────────────────
// Maps an owner (a user today, an organization later) to its Stripe Customer.
// Created lazily the first time the owner starts a paid flow, so the Stripe
// account needs no manual setup. `owner_id` carries no FK on purpose, exactly
// like `wallet_accounts`: the column is polymorphic.
export const billingCustomers = pgTable(
  "billing_customers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerType: text("owner_type").notNull(),
    ownerId: text("owner_id").notNull(),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("billing_customers_owner_idx").on(t.ownerType, t.ownerId),
    uniqueIndex("billing_customers_stripe_idx").on(t.stripeCustomerId),
    check(
      "billing_customers_owner_type_check",
      sql`${t.ownerType} IN ('user', 'org')`,
    ),
  ],
);

// ── Billing payment methods (read cache) ─────────────────────────────────────
// The single card an owner has saved with Stripe, kept as display data only
// (brand, last four digits, expiry). Stripe holds the card itself; the owner is
// polymorphic and carries no FK, like `billing_customers`.
export const billingPaymentMethods = pgTable(
  "billing_payment_methods",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerType: text("owner_type").notNull(),
    ownerId: text("owner_id").notNull(),
    stripePaymentMethodId: text("stripe_payment_method_id").notNull(),
    brand: text("brand").notNull(),
    last4: text("last4").notNull(),
    expMonth: integer("exp_month").notNull(),
    expYear: integer("exp_year").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("billing_payment_methods_owner_idx").on(t.ownerType, t.ownerId),
    uniqueIndex("billing_payment_methods_stripe_idx").on(
      t.stripePaymentMethodId,
    ),
    check(
      "billing_payment_methods_owner_type_check",
      sql`${t.ownerType} IN ('user', 'org')`,
    ),
    check(
      "billing_payment_methods_last4_check",
      sql`${t.last4} ~ '^[0-9]{4}$'`,
    ),
  ],
);

// ── Billing usage (metered features) ─────────────────────────────────────────
// Raw metered reports (append-only, idempotent per application) and the
// per-period aggregate that enforces the hard cap. The aggregate is
// authoritative for the cap; Stripe's meter is only billed at period end.
export const billingUsageEvents = pgTable(
  "billing_usage_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    featureKey: text("feature_key").notNull(),
    quantity: numeric("quantity").notNull(),
    billingPeriodStart: timestamp("billing_period_start", {
      withTimezone: true,
    }).notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    // Null until the Stripe meter event is accepted; the retry job pushes the
    // pending ones (Stripe outage, missing subscription, …).
    stripeMeterEventIdentifier: text("stripe_meter_event_identifier"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("billing_usage_events_idem_idx").on(
      t.applicationId,
      t.idempotencyKey,
    ),
    index("billing_usage_events_pending_idx").on(t.stripeMeterEventIdentifier),
  ],
);

export const billingUsagePeriods = pgTable(
  "billing_usage_periods",
  {
    userId: text("user_id").notNull(),
    applicationId: uuid("application_id")
      .notNull()
      .references(() => applications.id, { onDelete: "cascade" }),
    featureKey: text("feature_key").notNull(),
    billingPeriodStart: timestamp("billing_period_start", {
      withTimezone: true,
    }).notNull(),
    quantity: numeric("quantity").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    primaryKey({
      name: "billing_usage_periods_pk",
      columns: [t.userId, t.applicationId, t.featureKey, t.billingPeriodStart],
    }),
  ],
);

// ── Stripe invoices (read cache) ──────────────────────────────────────────────
// Filled by the invoice webhooks so the profile and the application read API
// never call Stripe. A subscription invoice belongs to the application of its
// subscription; a wallet top-up invoice has no application. The row keeps the
// time of the last event applied: Stripe may deliver events out of order, and a
// stale event must not overwrite a newer state.
export const stripeInvoices = pgTable(
  "stripe_invoices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    stripeInvoiceId: text("stripe_invoice_id").notNull(),
    userId: text("user_id").notNull(),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    stripeSubscriptionId: text("stripe_subscription_id"),
    status: text("status").notNull(),
    billingReason: text("billing_reason"),
    currency: text("currency").notNull(),
    amountDue: bigint("amount_due", { mode: "number" }).notNull(),
    amountPaid: bigint("amount_paid", { mode: "number" }).notNull(),
    amountRemaining: bigint("amount_remaining", { mode: "number" }).notNull(),
    periodStart: timestamp("period_start", { withTimezone: true }),
    periodEnd: timestamp("period_end", { withTimezone: true }),
    hostedInvoiceUrl: text("hosted_invoice_url"),
    invoicePdf: text("invoice_pdf"),
    stripeCreatedAt: timestamp("stripe_created_at", {
      withTimezone: true,
    }).notNull(),
    // Stripe's `status_transitions.paid_at`, when the invoice was collected.
    // Revenue windows use it in preference to the creation time.
    paidAt: timestamp("paid_at", { withTimezone: true }),
    lastEventAt: timestamp("last_event_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("stripe_invoices_stripe_idx").on(t.stripeInvoiceId),
    index("stripe_invoices_owner_idx").on(
      t.userId,
      t.applicationId,
      t.stripeCreatedAt,
    ),
    check(
      "stripe_invoices_status_check",
      sql`${t.status} IN ('draft', 'open', 'paid', 'uncollectible', 'void')`,
    ),
  ],
);

// ── Wallet Accounts ───────────────────────────────────────────────────────────
// Prepaid credit shared by every application. Amounts are integer micro-euros
// (1 EUR = 1_000_000): tokens and tool calls are priced into the same balance
// and sub-cent costs stay exact. The balance goes negative only when an
// operation that already happened is recorded (usage, payment reversal): the
// debt is repaid by the next top-up and meanwhile blocks new spending.
// `owner_id` has no FK on purpose: it points at a user or an organization.
export const walletAccounts = pgTable(
  "wallet_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerType: text("owner_type").notNull(),
    ownerId: text("owner_id").notNull(),
    balance: bigint("balance", { mode: "bigint" })
      .notNull()
      .default(sql`0`),
    // Explicit unlimited-access flag: usage is still recorded in the ledger but
    // the balance is left untouched. Never a magic balance value.
    isUnlimited: boolean("is_unlimited").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("wallet_accounts_owner_idx").on(t.ownerType, t.ownerId),
    check(
      "wallet_accounts_owner_type_check",
      sql`${t.ownerType} IN ('user', 'org')`,
    ),
  ],
);

// ── Wallet Transactions ───────────────────────────────────────────────────────
// Append-only ledger. `amount` is the signed value of the operation; `delta` is
// its effect on the balance (equal to `amount`, or 0 for usage on an unlimited
// account), so the account balance always equals the sum of `delta`.
// `idempotency_key` makes retried operations (webhooks, LiteLLM callbacks)
// replay-safe. `metadata` carries raw quantities (model, tokens, tool) for
// re-pricing and audit and must never hold secrets.
export const walletTransactions = pgTable(
  "wallet_transactions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => walletAccounts.id, { onDelete: "restrict" }),
    type: text("type").notNull(),
    amount: bigint("amount", { mode: "bigint" }).notNull(),
    delta: bigint("delta", { mode: "bigint" }).notNull(),
    balanceAfter: bigint("balance_after", { mode: "bigint" }).notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    applicationId: uuid("application_id").references(() => applications.id, {
      onDelete: "set null",
    }),
    metadata: jsonb("metadata").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("wallet_transactions_account_key_idx").on(
      t.accountId,
      t.idempotencyKey,
    ),
    index("wallet_transactions_account_created_idx").on(
      t.accountId,
      t.createdAt,
    ),
    index("wallet_transactions_app_created_idx").on(
      t.applicationId,
      t.createdAt,
    ),
    check(
      "wallet_transactions_type_check",
      sql`${t.type} IN ('topup', 'grant', 'refund', 'usage', 'adjust', 'reversal')`,
    ),
    check("wallet_transactions_amount_check", sql`${t.amount} <> 0`),
    check(
      "wallet_transactions_sign_check",
      sql`(${t.type} IN ('topup', 'grant', 'refund') AND ${t.amount} > 0) OR (${t.type} IN ('usage', 'reversal') AND ${t.amount} < 0) OR ${t.type} = 'adjust'`,
    ),
    check(
      "wallet_transactions_delta_check",
      sql`${t.delta} = ${t.amount} OR (${t.delta} = 0 AND ${t.type} = 'usage')`,
    ),
    // A manual debit never takes the balance below zero; usage and reversals
    // record events that already happened and may.
    check(
      "wallet_transactions_adjust_check",
      sql`${t.type} <> 'adjust' OR ${t.amount} > 0 OR ${t.balanceAfter} >= 0`,
    ),
  ],
);

// ── Wallet Account Events ─────────────────────────────────────────────────────
// Audit trail of administrative changes that do not move money and therefore
// cannot live in the ledger (a ledger row must have a non-zero amount).
export const walletAccountEvents = pgTable(
  "wallet_account_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => walletAccounts.id, { onDelete: "restrict" }),
    actorUserId: text("actor_user_id").notNull(),
    action: text("action").notNull(),
    details: jsonb("details").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("wallet_account_events_account_created_idx").on(
      t.accountId,
      t.createdAt,
    ),
    check(
      "wallet_account_events_action_check",
      sql`${t.action} IN ('unlimited_enabled', 'unlimited_disabled')`,
    ),
  ],
);

// ── Wallet Auto Top-up ────────────────────────────────────────────────────────
// Opt-in automatic purchase of credit when the balance runs low. One row per
// account. The payment method reference is dropped whenever the option is
// turned off: re-enabling is a fresh consent. `last_attempt_at` doubles as the
// claim that keeps two concurrent triggers from charging twice.
export const walletAutoTopups = pgTable(
  "wallet_auto_topups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: uuid("account_id")
      .notNull()
      .references(() => walletAccounts.id, { onDelete: "restrict" }),
    enabled: boolean("enabled").notNull().default(false),
    amountCents: integer("amount_cents").notNull(),
    stripePaymentMethodId: text("stripe_payment_method_id"),
    // Why the option was turned off by the system; null when it never was or
    // when the user turned it off.
    disabledReason: text("disabled_reason"),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    // True from the claim of a charge until its credit lands (or it fails): a
    // charge whose webhook is late must not be repeated.
    chargePending: boolean("charge_pending").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    uniqueIndex("wallet_auto_topups_account_idx").on(t.accountId),
    index("wallet_auto_topups_payment_method_idx").on(t.stripePaymentMethodId),
    check("wallet_auto_topups_amount_check", sql`${t.amountCents} > 0`),
    check(
      "wallet_auto_topups_reason_check",
      sql`${t.disabledReason} IS NULL OR ${t.disabledReason} IN ('payment_failed', 'authentication_required', 'payment_method_removed')`,
    ),
    check(
      "wallet_auto_topups_enabled_check",
      sql`NOT ${t.enabled} OR ${t.stripePaymentMethodId} IS NOT NULL`,
    ),
  ],
);

// ── Wallet Pricing Settings ───────────────────────────────────────────────────
// Append-only: the current pricing is the newest row, so every change keeps its
// author and reason, and the ledger metadata of past charges stays explainable.
export const walletPricingSettings = pgTable(
  "wallet_pricing_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    // Euros per US dollar, plain decimal ("0.92").
    usdToEurRate: text("usd_to_eur_rate").notNull(),
    marginPercent: integer("margin_percent").notNull(),
    actorUserId: text("actor_user_id").notNull(),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("wallet_pricing_settings_created_idx").on(t.createdAt),
    check(
      "wallet_pricing_settings_rate_check",
      sql`${t.usdToEurRate} ~ '^[0-9]{1,3}(\\.[0-9]{1,8})?$' AND ${t.usdToEurRate}::numeric > 0`,
    ),
    check(
      "wallet_pricing_settings_margin_check",
      sql`${t.marginPercent} BETWEEN 0 AND 1000`,
    ),
  ],
);
