CREATE TABLE "app_delegation" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"permission" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_delegation_permission_check" CHECK ("app_delegation"."permission" IN ('resources:read', 'resources:manage', 'grants:manage')),
	CONSTRAINT "app_delegation_status_check" CHECK ("app_delegation"."status" IN ('active', 'revoked'))
);
--> statement-breakpoint
CREATE TABLE "app_permissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"resource" text NOT NULL,
	"action" text DEFAULT 'read' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_role_permissions" (
	"role_id" uuid NOT NULL,
	"permission_id" uuid NOT NULL,
	CONSTRAINT "app_role_permissions_role_id_permission_id_pk" PRIMARY KEY("role_id","permission_id")
);
--> statement-breakpoint
CREATE TABLE "app_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"skip_consent" boolean DEFAULT false NOT NULL,
	"is_mfa_required" boolean DEFAULT false NOT NULL,
	"allow_register" boolean DEFAULT false NOT NULL,
	"billing_mode" text DEFAULT 'none' NOT NULL,
	"resource_sharing_enabled" boolean DEFAULT false NOT NULL,
	"teams_enabled" boolean DEFAULT false NOT NULL,
	"auto_share_relay_models" boolean DEFAULT false NOT NULL,
	"resource_webhook_url" text,
	"resource_webhook_secret" text,
	"allowed_scopes" text[] DEFAULT '{"openid","profile","email"}' NOT NULL,
	"redirect_uris" text[] DEFAULT '{}' NOT NULL,
	"is_public" boolean DEFAULT false NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"is_internal" boolean DEFAULT false NOT NULL,
	"demo_mode" boolean DEFAULT true NOT NULL,
	"grantable_roles" text[] DEFAULT '{}' NOT NULL,
	"suspended_at" timestamp with time zone,
	"created_by" text,
	"url" text,
	"allowed_resources" text[] DEFAULT '{}' NOT NULL,
	"icon" text,
	"enabled_social_providers" text[],
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "applications_slug_namespace_check" CHECK ("applications"."slug" !~ '^u-'),
	CONSTRAINT "applications_billing_mode_check" CHECK ("applications"."billing_mode" IN ('none', 'delegated'))
);
--> statement-breakpoint
CREATE TABLE "billing_customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"stripe_customer_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_customers_owner_type_check" CHECK ("billing_customers"."owner_type" IN ('user', 'org'))
);
--> statement-breakpoint
CREATE TABLE "billing_payment_methods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"stripe_payment_method_id" text NOT NULL,
	"brand" text NOT NULL,
	"last4" text NOT NULL,
	"exp_month" integer NOT NULL,
	"exp_year" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_payment_methods_owner_type_check" CHECK ("billing_payment_methods"."owner_type" IN ('user', 'org')),
	CONSTRAINT "billing_payment_methods_last4_check" CHECK ("billing_payment_methods"."last4" ~ '^[0-9]{4}$')
);
--> statement-breakpoint
CREATE TABLE "billing_usage_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"feature_key" text NOT NULL,
	"quantity" numeric NOT NULL,
	"billing_period_start" timestamp with time zone NOT NULL,
	"idempotency_key" text NOT NULL,
	"stripe_meter_event_identifier" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_usage_periods" (
	"user_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"feature_key" text NOT NULL,
	"billing_period_start" timestamp with time zone NOT NULL,
	"quantity" numeric NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_usage_periods_pk" PRIMARY KEY("user_id","application_id","feature_key","billing_period_start")
);
--> statement-breakpoint
CREATE TABLE "consumption_aggregates" (
	"user_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"key" text NOT NULL,
	"total" numeric DEFAULT '0' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "consumption_aggregates_user_id_application_id_key_pk" PRIMARY KEY("user_id","application_id","key")
);
--> statement-breakpoint
CREATE TABLE "consumption_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" numeric NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "login_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"application_id" uuid,
	"session_id" text,
	"logged_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_address" text,
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "machine_action_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid,
	"client_id" text NOT NULL,
	"action" text NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "machine_action_events_subject_type_check" CHECK ("machine_action_events"."subject_type" IN ('user', 'application'))
);
--> statement-breakpoint
CREATE TABLE "registration_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"application_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by_user_id" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stripe_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stripe_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"stripe_invoice_id" text NOT NULL,
	"user_id" text NOT NULL,
	"application_id" uuid,
	"stripe_subscription_id" text,
	"status" text NOT NULL,
	"billing_reason" text,
	"currency" text NOT NULL,
	"amount_due" bigint NOT NULL,
	"amount_paid" bigint NOT NULL,
	"amount_remaining" bigint NOT NULL,
	"period_start" timestamp with time zone,
	"period_end" timestamp with time zone,
	"hosted_invoice_url" text,
	"invoice_pdf" text,
	"stripe_created_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"last_event_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stripe_invoices_status_check" CHECK ("stripe_invoices"."status" IN ('draft', 'open', 'paid', 'uncollectible', 'void'))
);
--> statement-breakpoint
CREATE TABLE "subscription_plan_prices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"name" text NOT NULL,
	"amount" numeric NOT NULL,
	"currency" text DEFAULT 'usd' NOT NULL,
	"interval" text DEFAULT 'month' NOT NULL,
	"billing_type" text DEFAULT 'fixed' NOT NULL,
	"feature_key" text,
	"unit" text,
	"usage_limit" integer,
	"stripe_price_id" text,
	"stripe_meter_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_plan_prices_billing_type_check" CHECK ("subscription_plan_prices"."billing_type" IN ('fixed', 'metered')),
	CONSTRAINT "subscription_plan_prices_metered_check" CHECK ("subscription_plan_prices"."billing_type" <> 'metered' OR ("subscription_plan_prices"."feature_key" IS NOT NULL AND "subscription_plan_prices"."unit" IS NOT NULL AND "subscription_plan_prices"."usage_limit" IS NOT NULL AND "subscription_plan_prices"."interval" <> 'one_time')),
	CONSTRAINT "subscription_plan_prices_fixed_check" CHECK ("subscription_plan_prices"."billing_type" <> 'fixed' OR ("subscription_plan_prices"."feature_key" IS NULL AND "subscription_plan_prices"."unit" IS NULL AND "subscription_plan_prices"."usage_limit" IS NULL AND "subscription_plan_prices"."stripe_meter_id" IS NULL)),
	CONSTRAINT "subscription_plan_prices_usage_limit_check" CHECK ("subscription_plan_prices"."usage_limit" IS NULL OR "subscription_plan_prices"."usage_limit" = -1 OR "subscription_plan_prices"."usage_limit" > 0)
);
--> statement-breakpoint
CREATE TABLE "subscription_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"stripe_product_id" text,
	"features" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "team_invitation_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" text NOT NULL,
	"token_hash" text NOT NULL,
	"created_by" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_app_roles" (
	"user_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_app_roles_user_id_application_id_role_id_pk" PRIMARY KEY("user_id","application_id","role_id")
);
--> statement-breakpoint
CREATE TABLE "user_applications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"subscription_plan_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_limits" (
	"user_id" text NOT NULL,
	"key" text NOT NULL,
	"value" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_limits_user_id_key_pk" PRIMARY KEY("user_id","key"),
	CONSTRAINT "user_limits_key_check" CHECK ("user_limits"."key" IN ('max_demo_apps')),
	CONSTRAINT "user_limits_value_check" CHECK ("user_limits"."value" >= 0)
);
--> statement-breakpoint
CREATE TABLE "user_subscription_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"actor_user_id" text,
	"source" text NOT NULL,
	"action" text NOT NULL,
	"from_plan_id" uuid,
	"to_plan_id" uuid,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_subscription_events_source_check" CHECK ("user_subscription_events"."source" IN ('admin', 'self', 'default', 'stripe')),
	CONSTRAINT "user_subscription_events_action_check" CHECK ("user_subscription_events"."action" IN ('assigned', 'changed', 'removed'))
);
--> statement-breakpoint
CREATE TABLE "user_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"expires_at" timestamp with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"stripe_subscription_id" text,
	"stripe_status" text,
	"current_period_start" timestamp with time zone,
	"current_period_end" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"canceled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallet_account_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"actor_user_id" text NOT NULL,
	"action" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallet_account_events_action_check" CHECK ("wallet_account_events"."action" IN ('unlimited_enabled', 'unlimited_disabled'))
);
--> statement-breakpoint
CREATE TABLE "wallet_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"balance" bigint DEFAULT 0 NOT NULL,
	"is_unlimited" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallet_accounts_owner_type_check" CHECK ("wallet_accounts"."owner_type" IN ('user', 'org'))
);
--> statement-breakpoint
CREATE TABLE "wallet_auto_topups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"amount_cents" integer NOT NULL,
	"stripe_payment_method_id" text,
	"disabled_reason" text,
	"last_attempt_at" timestamp with time zone,
	"charge_pending" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallet_auto_topups_amount_check" CHECK ("wallet_auto_topups"."amount_cents" > 0),
	CONSTRAINT "wallet_auto_topups_reason_check" CHECK ("wallet_auto_topups"."disabled_reason" IS NULL OR "wallet_auto_topups"."disabled_reason" IN ('payment_failed', 'authentication_required', 'payment_method_removed')),
	CONSTRAINT "wallet_auto_topups_enabled_check" CHECK (NOT "wallet_auto_topups"."enabled" OR "wallet_auto_topups"."stripe_payment_method_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "wallet_pricing_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"usd_to_eur_rate" text NOT NULL,
	"margin_percent" integer NOT NULL,
	"actor_user_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallet_pricing_settings_rate_check" CHECK ("wallet_pricing_settings"."usd_to_eur_rate" ~ '^[0-9]{1,3}(\.[0-9]{1,8})?$' AND "wallet_pricing_settings"."usd_to_eur_rate"::numeric > 0),
	CONSTRAINT "wallet_pricing_settings_margin_check" CHECK ("wallet_pricing_settings"."margin_percent" BETWEEN 0 AND 1000)
);
--> statement-breakpoint
CREATE TABLE "wallet_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"type" text NOT NULL,
	"amount" bigint NOT NULL,
	"delta" bigint NOT NULL,
	"balance_after" bigint NOT NULL,
	"idempotency_key" text NOT NULL,
	"application_id" uuid,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallet_transactions_type_check" CHECK ("wallet_transactions"."type" IN ('topup', 'grant', 'refund', 'usage', 'adjust', 'reversal')),
	CONSTRAINT "wallet_transactions_amount_check" CHECK ("wallet_transactions"."amount" <> 0),
	CONSTRAINT "wallet_transactions_sign_check" CHECK (("wallet_transactions"."type" IN ('topup', 'grant', 'refund') AND "wallet_transactions"."amount" > 0) OR ("wallet_transactions"."type" IN ('usage', 'reversal') AND "wallet_transactions"."amount" < 0) OR "wallet_transactions"."type" = 'adjust'),
	CONSTRAINT "wallet_transactions_delta_check" CHECK ("wallet_transactions"."delta" = "wallet_transactions"."amount" OR ("wallet_transactions"."delta" = 0 AND "wallet_transactions"."type" = 'usage')),
	CONSTRAINT "wallet_transactions_adjust_check" CHECK ("wallet_transactions"."type" <> 'adjust' OR "wallet_transactions"."amount" > 0 OR "wallet_transactions"."balance_after" >= 0)
);
--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp,
	"refresh_token_expires_at" timestamp,
	"scope" text,
	"password" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_code" (
	"id" text PRIMARY KEY NOT NULL,
	"device_code" text NOT NULL,
	"user_code" text NOT NULL,
	"user_id" text,
	"expires_at" timestamp NOT NULL,
	"status" text NOT NULL,
	"last_polled_at" timestamp,
	"polling_interval" integer,
	"client_id" text,
	"scope" text,
	"oauth_client_id" text,
	"resources" text[]
);
--> statement-breakpoint
CREATE TABLE "invitation" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"email" text NOT NULL,
	"role" text,
	"status" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"inviter_id" text NOT NULL,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jwks" (
	"id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"private_key" text NOT NULL,
	"created_at" timestamp NOT NULL,
	"expires_at" timestamp,
	"alg" text,
	"crv" text
);
--> statement-breakpoint
CREATE TABLE "member" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_access_token" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text,
	"client_id" text NOT NULL,
	"session_id" text,
	"user_id" text,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"refresh_id" text,
	"expires_at" timestamp,
	"created_at" timestamp,
	"revoked" timestamp,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	CONSTRAINT "oauth_access_token_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "oauth_client" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"client_secret" text,
	"client_discovery_id" text,
	"disabled" boolean DEFAULT false,
	"skip_consent" boolean,
	"enable_end_session" boolean,
	"subject_type" text,
	"scopes" text[],
	"client_credentials_scopes" text[],
	"user_id" text,
	"created_at" timestamp,
	"updated_at" timestamp,
	"name" text,
	"uri" text,
	"icon" text,
	"contacts" text[],
	"tos" text,
	"policy" text,
	"software_id" text,
	"software_version" text,
	"software_statement" text,
	"redirect_uris" text[] NOT NULL,
	"post_logout_redirect_uris" text[],
	"backchannel_logout_uri" text,
	"backchannel_logout_session_required" boolean,
	"token_endpoint_auth_method" text,
	"application_type" text,
	"jwks" text,
	"jwks_uri" text,
	"grant_types" text[],
	"response_types" text[],
	"require_pkce" boolean,
	"dpop_bound_access_tokens" boolean DEFAULT false,
	"reference_id" text,
	"metadata" jsonb,
	CONSTRAINT "oauth_client_client_id_unique" UNIQUE("client_id")
);
--> statement-breakpoint
CREATE TABLE "oauth_client_assertion" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_client_resource" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"resource_id" text NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "oauth_consent" (
	"id" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"user_id" text,
	"reference_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"scopes" text[] NOT NULL,
	"created_at" timestamp,
	"updated_at" timestamp
);
--> statement-breakpoint
CREATE TABLE "oauth_refresh_token" (
	"id" text PRIMARY KEY NOT NULL,
	"token" text NOT NULL,
	"client_id" text NOT NULL,
	"session_id" text,
	"user_id" text NOT NULL,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"expires_at" timestamp,
	"created_at" timestamp,
	"revoked" timestamp,
	"rotated_at" timestamp,
	"rotation_replay_response" text,
	"rotation_replay_expires_at" timestamp,
	"auth_time" timestamp,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL,
	CONSTRAINT "oauth_refresh_token_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "oauth_resource" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"name" text NOT NULL,
	"access_token_ttl" integer,
	"refresh_token_ttl" integer,
	"signing_algorithm" text,
	"signing_key_id" text,
	"allowed_scopes" text[],
	"custom_claims" jsonb,
	"dpop_bound_access_tokens_required" boolean DEFAULT false,
	"disabled" boolean DEFAULT false,
	"created_at" timestamp,
	"updated_at" timestamp,
	"policy_version" integer DEFAULT 1,
	"metadata" jsonb,
	CONSTRAINT "oauth_resource_identifier_unique" UNIQUE("identifier")
);
--> statement-breakpoint
CREATE TABLE "organization" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"logo" text,
	"team" boolean DEFAULT false NOT NULL,
	"is_public" boolean DEFAULT false NOT NULL,
	"created_by" text,
	"domain" text,
	"domain_verification_token" text,
	"domain_verified_at" timestamp,
	"domain_verified_by" text,
	"domain_last_checked_at" timestamp,
	"auto_enroll_enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp NOT NULL,
	"metadata" text,
	CONSTRAINT "organization_slug_unique" UNIQUE("slug"),
	CONSTRAINT "organization_public_team_check" CHECK (NOT "organization"."is_public" OR "organization"."team")
);
--> statement-breakpoint
CREATE TABLE "passkey" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"public_key" text NOT NULL,
	"user_id" text NOT NULL,
	"credential_id" text NOT NULL,
	"counter" integer NOT NULL,
	"device_type" text NOT NULL,
	"backed_up" boolean NOT NULL,
	"transports" text,
	"created_at" timestamp,
	"aaguid" text
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	"impersonated_by" text,
	"active_organization_id" text,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "two_factor" (
	"id" text PRIMARY KEY NOT NULL,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"user_id" text NOT NULL,
	"verified" boolean DEFAULT true,
	"failed_verification_count" integer DEFAULT 0,
	"locked_until" timestamp
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	"two_factor_enabled" boolean DEFAULT false,
	"role" text,
	"banned" boolean DEFAULT false,
	"ban_reason" text,
	"ban_expires" timestamp,
	"is_mfa_required" boolean DEFAULT false,
	"phone" text,
	"phone_verified" boolean DEFAULT false NOT NULL,
	"phone_verified_at" timestamp,
	"phone_verification_method" text,
	"age_verified" boolean DEFAULT false NOT NULL,
	"age_verified_at" timestamp,
	"age_verification_method" text,
	"card_verified" boolean DEFAULT false NOT NULL,
	"card_verified_at" timestamp,
	"card_verification_method" text,
	"auto_enroll_eligible" boolean DEFAULT false NOT NULL,
	"first_name" text,
	"last_name" text,
	"username" text,
	"company" text,
	"position" text,
	"address" text,
	"postal_code" text,
	"city" text,
	"region" text,
	"country" text,
	"middle_name" text,
	"profile_url" text,
	"website" text,
	"gender" text,
	"birthdate" text,
	"zoneinfo" text,
	"locale" text,
	"last_login_at" timestamp,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "application_schemes" (
	"application_id" uuid NOT NULL,
	"scheme" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "application_schemes_application_id_scheme_pk" PRIMARY KEY("application_id","scheme")
);
--> statement-breakpoint
CREATE TABLE "resource_access_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resource_id" uuid,
	"uri" text NOT NULL,
	"scheme" text NOT NULL,
	"owner_type" text,
	"owner_id" text,
	"subject_type" text,
	"subject_id" text,
	"actor_user_id" text,
	"client_id" text NOT NULL,
	"application_id" uuid,
	"decision" text NOT NULL,
	"reason_class" text,
	"request_id" text,
	"source" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "resource_access_events_decision_check" CHECK ("resource_access_events"."decision" IN ('allow', 'deny')),
	CONSTRAINT "resource_access_events_source_check" CHECK ("resource_access_events"."source" IN ('gateway', 'ssh', 'external', 'api'))
);
--> statement-breakpoint
CREATE TABLE "resource_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid NOT NULL,
	"subject_type" text NOT NULL,
	"subject_id" text,
	"permission" text DEFAULT 'read' NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resource_grants_subject_type_check" CHECK ("resource_grants"."subject_type" IN ('user', 'organization', 'plan', 'everyone', 'application')),
	CONSTRAINT "resource_grants_subject_id_check" CHECK (("resource_grants"."subject_type" = 'everyone' AND "resource_grants"."subject_id" IS NULL)
        OR ("resource_grants"."subject_type" <> 'everyone' AND "resource_grants"."subject_id" IS NOT NULL)),
	CONSTRAINT "resource_grants_permission_check" CHECK ("resource_grants"."permission" IN ('read', 'write')),
	CONSTRAINT "resource_grants_created_by_check" CHECK (length("resource_grants"."created_by") > 0)
);
--> statement-breakpoint
CREATE TABLE "resource_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"email" text NOT NULL,
	"resource_id" uuid NOT NULL,
	"permission" text DEFAULT 'read' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resource_invitations_permission_check" CHECK ("resource_invitations"."permission" IN ('read', 'write')),
	CONSTRAINT "resource_invitations_created_by_check" CHECK (length("resource_invitations"."created_by") > 0)
);
--> statement-breakpoint
CREATE TABLE "resource_schemes" (
	"scheme" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"adapter" text NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text,
	"display_name" text NOT NULL,
	"description" text,
	"icon" text,
	"status" text DEFAULT 'active' NOT NULL,
	"validator_client_id" text,
	"validator_url" text,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resource_schemes_format_check" CHECK ("resource_schemes"."scheme" ~ '^[a-z][a-z0-9]{0,49}$'),
	CONSTRAINT "resource_schemes_source_check" CHECK ("resource_schemes"."source" IN ('builtin', 'application')),
	CONSTRAINT "resource_schemes_adapter_check" CHECK ("resource_schemes"."adapter" IN ('litellm', 'ssh', 'http', 'file', 'external', 'gpu')),
	CONSTRAINT "resource_schemes_owner_check" CHECK (("resource_schemes"."owner_type" = 'platform' AND "resource_schemes"."owner_id" IS NULL)
        OR ("resource_schemes"."owner_type" = 'application' AND "resource_schemes"."owner_id" IS NOT NULL)),
	CONSTRAINT "resource_schemes_status_check" CHECK ("resource_schemes"."status" IN ('active', 'disabled')),
	CONSTRAINT "resource_schemes_application_adapter_check" CHECK ("resource_schemes"."source" <> 'application' OR "resource_schemes"."adapter" = 'external')
);
--> statement-breakpoint
CREATE TABLE "resource_usage_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"resource_id" uuid,
	"uri" text NOT NULL,
	"scheme" text NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"subject_type" text,
	"subject_id" text,
	"provider_user_id" text,
	"client_id" text NOT NULL,
	"application_id" uuid,
	"gateway_key_id" uuid,
	"request_id" text NOT NULL,
	"prompt_tokens" bigint,
	"completion_tokens" bigint,
	"total_tokens" bigint,
	"cost_usd" numeric,
	"usage_source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resource_usage_records_provider_scheme_check" CHECK ("resource_usage_records"."provider_user_id" IS NULL OR "resource_usage_records"."scheme" = 'gpu'),
	CONSTRAINT "resource_usage_records_source_check" CHECK ("resource_usage_records"."usage_source" IN ('provider', 'unsupported')),
	CONSTRAINT "resource_usage_records_tokens_check" CHECK (("resource_usage_records"."prompt_tokens" IS NULL OR "resource_usage_records"."prompt_tokens" >= 0)
        AND ("resource_usage_records"."completion_tokens" IS NULL OR "resource_usage_records"."completion_tokens" >= 0)
        AND ("resource_usage_records"."total_tokens" IS NULL OR "resource_usage_records"."total_tokens" >= 0)),
	CONSTRAINT "resource_usage_records_cost_check" CHECK ("resource_usage_records"."cost_usd" IS NULL OR "resource_usage_records"."cost_usd" >= 0),
	CONSTRAINT "resource_usage_records_unsupported_check" CHECK ("resource_usage_records"."usage_source" <> 'unsupported' OR (
        "resource_usage_records"."cost_usd" IS NULL
        AND "resource_usage_records"."prompt_tokens" IS NULL
        AND "resource_usage_records"."completion_tokens" IS NULL
        AND "resource_usage_records"."total_tokens" IS NULL
      ))
);
--> statement-breakpoint
CREATE TABLE "resource_webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone,
	CONSTRAINT "resource_webhook_deliveries_status_check" CHECK ("resource_webhook_deliveries"."status" IN ('pending', 'delivered', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "resources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"application_id" uuid NOT NULL,
	"scheme" text NOT NULL,
	"locator" text NOT NULL,
	"uri" text NOT NULL,
	"display_name" text NOT NULL,
	"owner_type" text NOT NULL,
	"owner_id" text NOT NULL,
	"status" text DEFAULT 'pending_validation' NOT NULL,
	"listed" boolean DEFAULT false NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"validation_requested_at" timestamp with time zone,
	"validated_at" timestamp with time zone,
	"validation_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "resources_scheme_format_check" CHECK ("resources"."scheme" ~ '^[a-z][a-z0-9]{0,49}$'),
	CONSTRAINT "resources_uri_length_check" CHECK (length("resources"."uri") BETWEEN 3 AND 512),
	CONSTRAINT "resources_locator_length_check" CHECK (length("resources"."locator") BETWEEN 1 AND 255),
	CONSTRAINT "resources_owner_type_check" CHECK ("resources"."owner_type" IN ('user', 'application')),
	CONSTRAINT "resources_status_check" CHECK ("resources"."status" IN ('pending_validation', 'validation_failed', 'validated', 'disabled')),
	CONSTRAINT "resources_owner_id_check" CHECK (length("resources"."owner_id") > 0)
);
--> statement-breakpoint
CREATE TABLE "gateway_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"litellm_id" text NOT NULL,
	"object_name" text NOT NULL,
	"parent_name" text DEFAULT '' NOT NULL,
	"display_name" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gateway_objects_kind_check" CHECK ("gateway_objects"."kind" IN ('model', 'agent', 'mcp_server', 'mcp_tool')),
	CONSTRAINT "gateway_objects_name_check" CHECK (length("gateway_objects"."object_name") > 0),
	CONSTRAINT "gateway_objects_parent_check" CHECK (("gateway_objects"."kind" = 'mcp_tool' AND length("gateway_objects"."parent_name") > 0)
        OR ("gateway_objects"."kind" <> 'mcp_tool' AND "gateway_objects"."parent_name" = ''))
);
--> statement-breakpoint
CREATE TABLE "resource_gateway_links" (
	"resource_id" uuid PRIMARY KEY NOT NULL,
	"gateway_object_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "personal_gateway_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"application_id" uuid NOT NULL,
	"organization_id" text,
	"label" text NOT NULL,
	"key_hash" text NOT NULL,
	"masked_key" text NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_gateway_keys_label_check" CHECK (length("personal_gateway_keys"."label") BETWEEN 1 AND 80),
	CONSTRAINT "personal_gateway_keys_hash_check" CHECK (length("personal_gateway_keys"."key_hash") = 43)
);
--> statement-breakpoint
CREATE TABLE "ssh_recipient_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"public_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ssh_resource_details" (
	"resource_id" uuid PRIMARY KEY NOT NULL,
	"host" text NOT NULL,
	"port" integer DEFAULT 22 NOT NULL,
	"account" text NOT NULL,
	"host_key_fingerprint" text,
	"validated_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ssh_resource_details_host_check" CHECK (length("ssh_resource_details"."host") BETWEEN 1 AND 255),
	CONSTRAINT "ssh_resource_details_port_check" CHECK ("ssh_resource_details"."port" BETWEEN 1 AND 65535),
	CONSTRAINT "ssh_resource_details_account_check" CHECK ("ssh_resource_details"."account" ~ '^[A-Za-z0-9._-]{1,64}$')
);
--> statement-breakpoint
CREATE TABLE "ssh_resource_identities" (
	"resource_id" uuid PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"fingerprint" text NOT NULL,
	"private_key_ciphertext" text NOT NULL,
	"key_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rotated_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ssh_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid NOT NULL,
	"subject_id" text NOT NULL,
	"client_id" text NOT NULL,
	"session_id" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	"bytes_in" bigint,
	"bytes_out" bigint,
	"end_reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ssh_sessions_end_reason_check" CHECK ("ssh_sessions"."end_reason" IN ('client', 'idle', 'error', 'revoked', 'target')),
	CONSTRAINT "ssh_sessions_time_check" CHECK ("ssh_sessions"."ended_at" >= "ssh_sessions"."started_at"),
	CONSTRAINT "ssh_sessions_bytes_check" CHECK (("ssh_sessions"."bytes_in" IS NULL OR "ssh_sessions"."bytes_in" >= 0)
        AND ("ssh_sessions"."bytes_out" IS NULL OR "ssh_sessions"."bytes_out" >= 0))
);
--> statement-breakpoint
CREATE TABLE "ssh_share_details" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resource_id" uuid NOT NULL,
	"meta_user" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ssh_share_details_meta_user_check" CHECK ("ssh_share_details"."meta_user" ~ '^[a-z0-9][a-z0-9_-]{2,31}$')
);
--> statement-breakpoint
CREATE TABLE "developer_mcp_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"key_hash" text NOT NULL,
	"masked_key" text NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "developer_mcp_keys_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "developer_mcp_keys_key_hash_unique" UNIQUE("key_hash"),
	CONSTRAINT "developer_mcp_keys_hash_check" CHECK (length("developer_mcp_keys"."key_hash") = 43),
	CONSTRAINT "developer_mcp_keys_masked_check" CHECK (length("developer_mcp_keys"."masked_key") BETWEEN 1 AND 64)
);
--> statement-breakpoint
ALTER TABLE "app_delegation" ADD CONSTRAINT "app_delegation_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_permissions" ADD CONSTRAINT "app_permissions_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_role_permissions" ADD CONSTRAINT "app_role_permissions_role_id_app_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."app_roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_role_permissions" ADD CONSTRAINT "app_role_permissions_permission_id_app_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."app_permissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_roles" ADD CONSTRAINT "app_roles_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_usage_events" ADD CONSTRAINT "billing_usage_events_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_usage_periods" ADD CONSTRAINT "billing_usage_periods_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consumption_aggregates" ADD CONSTRAINT "consumption_aggregates_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consumption_entries" ADD CONSTRAINT "consumption_entries_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_history" ADD CONSTRAINT "login_history_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "machine_action_events" ADD CONSTRAINT "machine_action_events_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "registration_invitations" ADD CONSTRAINT "registration_invitations_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stripe_invoices" ADD CONSTRAINT "stripe_invoices_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_plan_prices" ADD CONSTRAINT "subscription_plan_prices_plan_id_subscription_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."subscription_plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_plans" ADD CONSTRAINT "subscription_plans_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_invitation_tokens" ADD CONSTRAINT "team_invitation_tokens_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_invitation_tokens" ADD CONSTRAINT "team_invitation_tokens_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_app_roles" ADD CONSTRAINT "user_app_roles_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_app_roles" ADD CONSTRAINT "user_app_roles_role_id_app_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."app_roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_applications" ADD CONSTRAINT "user_applications_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_applications" ADD CONSTRAINT "user_applications_subscription_plan_id_subscription_plans_id_fk" FOREIGN KEY ("subscription_plan_id") REFERENCES "public"."subscription_plans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_limits" ADD CONSTRAINT "user_limits_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_subscription_events" ADD CONSTRAINT "user_subscription_events_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_subscription_events" ADD CONSTRAINT "user_subscription_events_from_plan_id_subscription_plans_id_fk" FOREIGN KEY ("from_plan_id") REFERENCES "public"."subscription_plans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_subscription_events" ADD CONSTRAINT "user_subscription_events_to_plan_id_subscription_plans_id_fk" FOREIGN KEY ("to_plan_id") REFERENCES "public"."subscription_plans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_subscriptions" ADD CONSTRAINT "user_subscriptions_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_subscriptions" ADD CONSTRAINT "user_subscriptions_plan_id_subscription_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."subscription_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_account_events" ADD CONSTRAINT "wallet_account_events_account_id_wallet_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."wallet_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_auto_topups" ADD CONSTRAINT "wallet_auto_topups_account_id_wallet_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."wallet_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_account_id_wallet_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."wallet_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_code" ADD CONSTRAINT "device_code_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation" ADD CONSTRAINT "invitation_inviter_id_user_id_fk" FOREIGN KEY ("inviter_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member" ADD CONSTRAINT "member_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_access_token" ADD CONSTRAINT "oauth_access_token_refresh_id_oauth_refresh_token_id_fk" FOREIGN KEY ("refresh_id") REFERENCES "public"."oauth_refresh_token"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_client" ADD CONSTRAINT "oauth_client_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_client_resource" ADD CONSTRAINT "oauth_client_resource_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_client_resource" ADD CONSTRAINT "oauth_client_resource_resource_id_oauth_resource_identifier_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."oauth_resource"("identifier") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_consent" ADD CONSTRAINT "oauth_consent_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_consent" ADD CONSTRAINT "oauth_consent_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_client_id_oauth_client_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("client_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_session_id_session_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."session"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization" ADD CONSTRAINT "organization_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passkey" ADD CONSTRAINT "passkey_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "two_factor" ADD CONSTRAINT "two_factor_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_schemes" ADD CONSTRAINT "application_schemes_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_schemes" ADD CONSTRAINT "application_schemes_scheme_resource_schemes_scheme_fk" FOREIGN KEY ("scheme") REFERENCES "public"."resource_schemes"("scheme") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_access_events" ADD CONSTRAINT "resource_access_events_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."resources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_access_events" ADD CONSTRAINT "resource_access_events_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_grants" ADD CONSTRAINT "resource_grants_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_invitations" ADD CONSTRAINT "resource_invitations_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_usage_records" ADD CONSTRAINT "resource_usage_records_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."resources"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_usage_records" ADD CONSTRAINT "resource_usage_records_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_usage_records" ADD CONSTRAINT "resource_usage_records_gateway_key_id_personal_gateway_keys_id_fk" FOREIGN KEY ("gateway_key_id") REFERENCES "public"."personal_gateway_keys"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_webhook_deliveries" ADD CONSTRAINT "resource_webhook_deliveries_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resources" ADD CONSTRAINT "resources_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resources" ADD CONSTRAINT "resources_scheme_resource_schemes_scheme_fk" FOREIGN KEY ("scheme") REFERENCES "public"."resource_schemes"("scheme") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_gateway_links" ADD CONSTRAINT "resource_gateway_links_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "resource_gateway_links" ADD CONSTRAINT "resource_gateway_links_gateway_object_id_gateway_objects_id_fk" FOREIGN KEY ("gateway_object_id") REFERENCES "public"."gateway_objects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_gateway_keys" ADD CONSTRAINT "personal_gateway_keys_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_gateway_keys" ADD CONSTRAINT "personal_gateway_keys_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_gateway_keys" ADD CONSTRAINT "personal_gateway_keys_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ssh_recipient_keys" ADD CONSTRAINT "ssh_recipient_keys_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ssh_resource_details" ADD CONSTRAINT "ssh_resource_details_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ssh_resource_identities" ADD CONSTRAINT "ssh_resource_identities_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ssh_sessions" ADD CONSTRAINT "ssh_sessions_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ssh_share_details" ADD CONSTRAINT "ssh_share_details_resource_id_resources_id_fk" FOREIGN KEY ("resource_id") REFERENCES "public"."resources"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "developer_mcp_keys" ADD CONSTRAINT "developer_mcp_keys_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "app_delegation_user_app_permission_idx" ON "app_delegation" USING btree ("user_id","application_id","permission");--> statement-breakpoint
CREATE INDEX "app_delegation_lookup_idx" ON "app_delegation" USING btree ("user_id","application_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "app_permissions_app_resource_action_idx" ON "app_permissions" USING btree ("application_id","resource","action");--> statement-breakpoint
CREATE UNIQUE INDEX "app_roles_app_name_idx" ON "app_roles" USING btree ("application_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "applications_slug_idx" ON "applications" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "applications_created_by_idx" ON "applications" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_customers_owner_idx" ON "billing_customers" USING btree ("owner_type","owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_customers_stripe_idx" ON "billing_customers" USING btree ("stripe_customer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_payment_methods_owner_idx" ON "billing_payment_methods" USING btree ("owner_type","owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_payment_methods_stripe_idx" ON "billing_payment_methods" USING btree ("stripe_payment_method_id");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_usage_events_idem_idx" ON "billing_usage_events" USING btree ("application_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "billing_usage_events_pending_idx" ON "billing_usage_events" USING btree ("stripe_meter_event_identifier");--> statement-breakpoint
CREATE INDEX "consumption_entries_user_app_key_idx" ON "consumption_entries" USING btree ("user_id","application_id","key");--> statement-breakpoint
CREATE INDEX "login_history_user_logged_idx" ON "login_history" USING btree ("user_id","logged_at");--> statement-breakpoint
CREATE INDEX "login_history_app_logged_idx" ON "login_history" USING btree ("application_id","logged_at");--> statement-breakpoint
CREATE INDEX "machine_action_events_subject_idx" ON "machine_action_events" USING btree ("subject_type","subject_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "registration_invitations_token_hash_idx" ON "registration_invitations" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "registration_invitations_email_idx" ON "registration_invitations" USING btree ("email");--> statement-breakpoint
CREATE INDEX "registration_invitations_app_idx" ON "registration_invitations" USING btree ("application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "stripe_invoices_stripe_idx" ON "stripe_invoices" USING btree ("stripe_invoice_id");--> statement-breakpoint
CREATE INDEX "stripe_invoices_owner_idx" ON "stripe_invoices" USING btree ("user_id","application_id","stripe_created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_plan_prices_plan_feature_idx" ON "subscription_plan_prices" USING btree ("plan_id","feature_key");--> statement-breakpoint
CREATE UNIQUE INDEX "subscription_plans_app_name_idx" ON "subscription_plans" USING btree ("application_id","name");--> statement-breakpoint
CREATE UNIQUE INDEX "team_invitation_tokens_token_hash_idx" ON "team_invitation_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "team_invitation_tokens_active_idx" ON "team_invitation_tokens" USING btree ("organization_id") WHERE "team_invitation_tokens"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "user_applications_user_app_idx" ON "user_applications" USING btree ("user_id","application_id");--> statement-breakpoint
CREATE INDEX "user_subscription_events_user_app_created_idx" ON "user_subscription_events" USING btree ("user_id","application_id","created_at");--> statement-breakpoint
CREATE INDEX "user_subscription_events_app_created_idx" ON "user_subscription_events" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "user_subscriptions_user_app_idx" ON "user_subscriptions" USING btree ("user_id","application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_subscriptions_stripe_idx" ON "user_subscriptions" USING btree ("stripe_subscription_id");--> statement-breakpoint
CREATE INDEX "wallet_account_events_account_created_idx" ON "wallet_account_events" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_accounts_owner_idx" ON "wallet_accounts" USING btree ("owner_type","owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_auto_topups_account_idx" ON "wallet_auto_topups" USING btree ("account_id");--> statement-breakpoint
CREATE INDEX "wallet_auto_topups_payment_method_idx" ON "wallet_auto_topups" USING btree ("stripe_payment_method_id");--> statement-breakpoint
CREATE INDEX "wallet_pricing_settings_created_idx" ON "wallet_pricing_settings" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_transactions_account_key_idx" ON "wallet_transactions" USING btree ("account_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "wallet_transactions_account_created_idx" ON "wallet_transactions" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE INDEX "wallet_transactions_app_created_idx" ON "wallet_transactions" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "deviceCode_deviceCode_idx" ON "device_code" USING btree ("device_code");--> statement-breakpoint
CREATE UNIQUE INDEX "deviceCode_userCode_idx" ON "device_code" USING btree ("user_code");--> statement-breakpoint
CREATE INDEX "invitation_organizationId_idx" ON "invitation" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "invitation_email_idx" ON "invitation" USING btree ("email");--> statement-breakpoint
CREATE INDEX "member_organizationId_idx" ON "member" USING btree ("organization_id");--> statement-breakpoint
CREATE INDEX "member_userId_idx" ON "member" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "member_organizationId_userId_unique_idx" ON "member" USING btree ("organization_id","user_id");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_clientId_idx" ON "oauth_access_token" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_sessionId_idx" ON "oauth_access_token" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_userId_idx" ON "oauth_access_token" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_authorizationCodeId_idx" ON "oauth_access_token" USING btree ("authorization_code_id");--> statement-breakpoint
CREATE INDEX "oauthAccessToken_refreshId_idx" ON "oauth_access_token" USING btree ("refresh_id");--> statement-breakpoint
CREATE INDEX "oauthClient_userId_idx" ON "oauth_client" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauthClientResource_clientId_idx" ON "oauth_client_resource" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauthClientResource_resourceId_idx" ON "oauth_client_resource" USING btree ("resource_id");--> statement-breakpoint
CREATE UNIQUE INDEX "oauthClientResource_client_resource_idx" ON "oauth_client_resource" USING btree ("client_id","resource_id");--> statement-breakpoint
CREATE INDEX "oauthConsent_clientId_idx" ON "oauth_consent" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauthConsent_userId_idx" ON "oauth_consent" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_clientId_idx" ON "oauth_refresh_token" USING btree ("client_id");--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_sessionId_idx" ON "oauth_refresh_token" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_userId_idx" ON "oauth_refresh_token" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "oauthRefreshToken_authorizationCodeId_idx" ON "oauth_refresh_token" USING btree ("authorization_code_id");--> statement-breakpoint
CREATE INDEX "oauthResource_identifier_idx" ON "oauth_resource" USING btree ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "organization_verified_domain_unique_idx" ON "organization" USING btree (lower("domain")) WHERE "organization"."domain" is not null and "organization"."domain_verified_at" is not null;--> statement-breakpoint
CREATE INDEX "organization_createdBy_idx" ON "organization" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "passkey_userId_idx" ON "passkey" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "passkey_credentialID_idx" ON "passkey" USING btree ("credential_id");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "twoFactor_secret_idx" ON "two_factor" USING btree ("secret");--> statement-breakpoint
CREATE INDEX "twoFactor_userId_idx" ON "two_factor" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_username_lower_idx" ON "user" USING btree (lower("username")) WHERE "user"."username" is not null;--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE INDEX "application_schemes_scheme_idx" ON "application_schemes" USING btree ("scheme");--> statement-breakpoint
CREATE INDEX "resource_access_events_occurred_idx" ON "resource_access_events" USING btree ("occurred_at");--> statement-breakpoint
CREATE INDEX "resource_access_events_resource_idx" ON "resource_access_events" USING btree ("resource_id","occurred_at");--> statement-breakpoint
CREATE INDEX "resource_access_events_subject_idx" ON "resource_access_events" USING btree ("subject_id","occurred_at");--> statement-breakpoint
CREATE INDEX "resource_access_events_owner_idx" ON "resource_access_events" USING btree ("owner_type","owner_id","occurred_at");--> statement-breakpoint
CREATE INDEX "resource_access_events_application_idx" ON "resource_access_events" USING btree ("application_id","occurred_at");--> statement-breakpoint
CREATE INDEX "resource_grants_resource_idx" ON "resource_grants" USING btree ("resource_id");--> statement-breakpoint
CREATE INDEX "resource_grants_subject_idx" ON "resource_grants" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE UNIQUE INDEX "resource_invitations_token_hash_idx" ON "resource_invitations" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "resource_invitations_email_idx" ON "resource_invitations" USING btree ("email");--> statement-breakpoint
CREATE INDEX "resource_invitations_resource_idx" ON "resource_invitations" USING btree ("resource_id");--> statement-breakpoint
CREATE UNIQUE INDEX "resource_usage_records_event_idx" ON "resource_usage_records" USING btree ("resource_id","request_id");--> statement-breakpoint
CREATE INDEX "resource_usage_records_owner_occurred_idx" ON "resource_usage_records" USING btree ("owner_type","owner_id","occurred_at");--> statement-breakpoint
CREATE INDEX "resource_usage_records_application_occurred_idx" ON "resource_usage_records" USING btree ("application_id","occurred_at");--> statement-breakpoint
CREATE INDEX "resource_usage_records_subject_occurred_idx" ON "resource_usage_records" USING btree ("subject_id","occurred_at");--> statement-breakpoint
CREATE INDEX "resource_usage_records_provider_occurred_idx" ON "resource_usage_records" USING btree ("provider_user_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "resource_webhook_deliveries_event_idx" ON "resource_webhook_deliveries" USING btree ("application_id","event_id");--> statement-breakpoint
CREATE INDEX "resource_webhook_deliveries_pending_idx" ON "resource_webhook_deliveries" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE UNIQUE INDEX "resources_uri_idx" ON "resources" USING btree ("uri");--> statement-breakpoint
CREATE UNIQUE INDEX "resources_scheme_locator_idx" ON "resources" USING btree ("scheme","locator");--> statement-breakpoint
CREATE INDEX "resources_application_status_idx" ON "resources" USING btree ("application_id","status");--> statement-breakpoint
CREATE INDEX "resources_owner_idx" ON "resources" USING btree ("owner_type","owner_id");--> statement-breakpoint
CREATE INDEX "resources_scheme_status_idx" ON "resources" USING btree ("scheme","status");--> statement-breakpoint
CREATE UNIQUE INDEX "gateway_objects_litellm_idx" ON "gateway_objects" USING btree ("kind","litellm_id");--> statement-breakpoint
CREATE UNIQUE INDEX "gateway_objects_name_idx" ON "gateway_objects" USING btree ("kind","object_name","parent_name") WHERE "gateway_objects"."is_active" = true;--> statement-breakpoint
CREATE INDEX "gateway_objects_active_idx" ON "gateway_objects" USING btree ("kind","is_active");--> statement-breakpoint
CREATE INDEX "resource_gateway_links_object_idx" ON "resource_gateway_links" USING btree ("gateway_object_id");--> statement-breakpoint
CREATE UNIQUE INDEX "personal_gateway_keys_hash_idx" ON "personal_gateway_keys" USING btree ("key_hash");--> statement-breakpoint
CREATE INDEX "personal_gateway_keys_user_idx" ON "personal_gateway_keys" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ssh_recipient_keys_public_active_idx" ON "ssh_recipient_keys" USING btree ("public_key") WHERE "ssh_recipient_keys"."revoked_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ssh_recipient_keys_fingerprint_active_idx" ON "ssh_recipient_keys" USING btree ("fingerprint") WHERE "ssh_recipient_keys"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ssh_recipient_keys_user_idx" ON "ssh_recipient_keys" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ssh_resource_identities_fingerprint_idx" ON "ssh_resource_identities" USING btree ("fingerprint");--> statement-breakpoint
CREATE UNIQUE INDEX "ssh_sessions_session_idx" ON "ssh_sessions" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "ssh_sessions_resource_idx" ON "ssh_sessions" USING btree ("resource_id","started_at");--> statement-breakpoint
CREATE INDEX "ssh_sessions_subject_idx" ON "ssh_sessions" USING btree ("subject_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ssh_share_details_meta_user_idx" ON "ssh_share_details" USING btree ("meta_user");--> statement-breakpoint
CREATE INDEX "ssh_share_details_resource_idx" ON "ssh_share_details" USING btree ("resource_id");
CREATE TABLE "team_member_bans" (
	"organization_id" text NOT NULL,
	"user_id" text NOT NULL,
	"banned_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_member_bans_organization_id_user_id_pk" PRIMARY KEY("organization_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "team_member_bans" ADD CONSTRAINT "team_member_bans_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_member_bans" ADD CONSTRAINT "team_member_bans_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_member_bans" ADD CONSTRAINT "team_member_bans_banned_by_user_id_fk" FOREIGN KEY ("banned_by") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "team_member_bans_user_idx" ON "team_member_bans" USING btree ("user_id");--> statement-breakpoint
