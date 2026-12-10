/**
 * Integration test DB helpers.
 *
 * `cleanDb()` truncates all application + auth tables between tests so each
 * test starts from a clean state without restarting the container.
 *
 * Tables are truncated in an order that respects FK constraints (children
 * before parents, or via CASCADE).
 */
import { db } from "../../db/index.js";
import { sql } from "drizzle-orm";
import { user as userTable } from "../../db/auth-schema.js";

/**
 * Truncate all tables in the correct dependency order.
 * The RESTART IDENTITY CASCADE ensures sequences reset and FKs are handled.
 */
export async function cleanDb(): Promise<void> {
  await db.execute(
    sql`TRUNCATE TABLE
      app_role_permissions,
      user_app_roles,
      app_permissions,
      app_roles,
      user_subscription_events,
      user_subscriptions,
      app_delegation,
      resource_access_events,
      resource_usage_records,
      ssh_sessions,
      ssh_recipient_keys,
      ssh_share_details,
      ssh_resource_identities,
      ssh_resource_details,
      resource_gateway_links,
      gateway_objects,
      resource_grants,
      resource_invitations,
      resources,
      application_schemes,
      resource_schemes,
      subscription_plan_prices,
      subscription_plans,
      stripe_events,
      billing_usage_events,
      billing_usage_periods,
      stripe_invoices,
      billing_customers,
      billing_payment_methods,
      wallet_account_events,
      wallet_transactions,
      wallet_pricing_settings,
      wallet_accounts,
      consumption_aggregates,
      consumption_entries,
      user_applications,
      registration_invitations,
      applications,
      login_history,
      invitation,
      team_member_bans,
      team_invitation_tokens,
      member,
      organization,
      two_factor,
      passkey,
      oauth_consent,
      oauth_access_token,
      oauth_refresh_token,
      oauth_client_resource,
      oauth_client_assertion,
      oauth_resource,
      oauth_client,
      jwks,
      verification,
      "session",
      account,
      "user"
    RESTART IDENTITY CASCADE`,
  );
}

/**
 * Writes the user row behind a mocked session. `applications.created_by`
 * references the user table, and a real session's caller always has such a row.
 */
export async function ensureUser(id: string, role: string): Promise<void> {
  const now = new Date();
  await db
    .insert(userTable)
    .values({
      id,
      name: id,
      email: `${id}@example.com`,
      emailVerified: true,
      role,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
}
