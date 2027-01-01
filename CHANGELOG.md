# Changelog

All notable changes to auth-service are documented in this file. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- **Team sharing of accessible models.** A user who can reach a validated LLM
  model may add it to a team they belong to through the existing
  `POST /api/user/resources/:resourceId/grants` route; the new grant is
  organization-scoped and read-only, while owner and administrator granting
  rules stay unchanged. Team members then see the model alongside the models
  shared by local relay servers.
- **Gateway model metadata.** `GET /v1/models` now enriches each entitled
  model with LiteLLM's public capabilities and reasoning metadata (`mode`,
  token limits, function calling, vision, reasoning support, declared and
  default reasoning efforts, supported OpenAI parameters, embedding dimension)
  for both OIDC access tokens and personal `cgk_...` keys. Values come from the
  configured model metadata, routers report at least `mode: "chat"`, and no
  price, deployment parameter, `api_base`, credential name or internal id is
  exposed. `/model_group/info` and `/v1/model/info` stay administration-only.
  A router is offered only when the pool has a reachable free chat-compatible
  model, and a resolver `RTR_002` answer is now an explicit `422` instead of a
  `503`.
- **Danger zone profile tab.** The profile page gains a top-level `Danger zone`
  tab after `Account`: the account deletion card moved there, alongside a new
  "Clear my information" action that empties every manually entered profile
  field (contact/address/company details, OIDC claims, avatar) without touching
  the display name, email, sign-in or application access.
- **Credit tab sub-tabs.** The profile credit page is split into `Overview`
  (balance, add credit, the validated payment card under the Buy credit button,
  and a "Manage on Stripe" button opening the Stripe Billing Portal) and
  `Consumption` (spend chart, details and the daily table).
- **Remove saved card.** `DELETE /api/user/billing/payment-method` detaches the
  card at Stripe and forgets the cached row (idempotent; `BIL_004` when Stripe
  refuses the detach). The profile page offers a "Remove card" button with a
  confirmation dialog.

### Changed

- **Plan change picker.** The self-service plan change dialog in the profile
  `Applications` tab presents the available plans as clickable blocks in a
  responsive grid (name, description, features, pricing, current-plan badge)
  instead of a dropdown.

### Fixed

- **Self-service plan prices carry their full shape.** `GET /api/user/subscription`
  now returns `billingType`, `featureKey`, `unit` and `usageLimit` on each price
  (as the admin plan endpoint does), so the plan picker no longer labels paid
  plans as free or drops metered information. The picker blocks gained a
  responsive, overflow-safe layout (price rows and badges wrap inside the card)
  and the plan modal is widened to `xl`.
- OAuth clients linked to an application through `oauthClient.metadata.applicationId`
  (the `raiversed-sdk` device-flow client) now resolve to that application on
  every token-issuance path. Previously the guards looked the application up by
  `applications.slug = client_id`, so every token request from the linked client
  was rejected and no SDK device sign-in could complete. Broken links fail closed.

### Added

- **GPU resources (`gpu://u-<user>/<name>`).** GPU nodes are now user-owned
  resources declared by the relay at enrolment (`POST
  /api/internal/gateway/gpu/attach` with `{ ownerSub, resourceName }`, idempotent,
  answering `{ resourceId, resourceUri, resourceName, created }`), replacing team
  pools. Nodes are declared in the `catalogue` application, auto-shared with
  opted-in applications, and shared like any other resource (user, organization,
  plan grants). The `gpu` locator is now `u-<username>/<node-name>` and is bound
  to the username of the account that owns the resource. `POST
  /api/internal/gateway/accessible-resources` (scope `resources:read`) lists the
  resources a forwarded user token may reach, scheme/pool-filterable, for
  relay-side `gpu://auto` resolution. `providerSub` attribution now requires the
  provider to be the resource owner and is refused with the new `RES_024`
  (`RES_022` is retired). Breaking: `gpu://<team-slug>` is invalid,
  `gpu/pools/sync` is removed, and GPU per-second metering is owned by raiversed
  (no auth-service GPU ledger).

## [0.3.0] - 2026-12-18

### Added


- **Teams**: a user creates a team through `POST /api/user/organizations`, becomes its owner,
  and lists their memberships with `GET /api/user/organizations?team=true|false`. The server
  generates the slug; a team never carries a domain and never auto-enrolls anyone.
- Invitation tokens: an owner issues one with `POST /api/user/organizations/:id/invitation-token`
  (7 days, usable any number of times, shown once, stored as a hash). Anyone redeems it with
  `POST /api/user/organizations/join`. `DELETE` on the same path revokes it.
- `POST /api/user/organizations/:id/leave`. The last owner of a team cannot leave.
- Scope `organizations:self:manage`, granted to an application by its **Teams** option
  (`teamsEnabled`). The console turns the option on with the `org` claim; it can be switched
  off on its own.
- Error codes `ORG_011` (last owner), `ORG_012` (operation reserved to teams), `ORG_013`
  (team quota reached) and `ORG_014` (invitation token not valid).
- `TEAM_MAX_PER_USER` (default `10`) bounds the teams one creator may own.
- `GET /api/admin/organizations?team=true|false` filters the administrator listing.
- Rate limit on team writes (create, join, token issuance): 60 requests per minute per IP.


- **GPU pools (`gpu://<team-slug>`).** A native `gpu` resource scheme with the
  `gpu` adapter and the `gpu-relay` validator; pools are application-owned by
  the `catalogue` application, declared and validated by the relay's pool sync,
  and granted read-only to the team organization and opted-in applications.
  Team slugs are now immutable so a pool URI cannot drift. New machine routes
  `POST /api/internal/gateway/gpu/{authorize,attach,pools/sync}` (scopes
  `gateway:gpu:authorize`, `gateway:gpu:attach`), the `gpu:serve` and
  `gpu:execute` user scopes, and the `raiversed-sdk` public device-flow client
  linked to the `raiversed` application. Usage accepts an optional `providerSub`
  for pooled resources, stored in the new `resource_usage_records.provider_user_id`
  column. Baseline migration regenerated; existing databases must be recreated.
- **Owner-facing application display fields and detail endpoint.** The machine
  listing (`GET /api/internal/users/:userId/applications`, scope
  `applications:owned:read`) now returns each application's `icon` and `url`,
  and a matching detail route
  (`GET /api/internal/users/:userId/applications/:applicationId`) returns one
  owned application's editable fields without secrets. The portal uses both to
  render real application icons and domains. No database change.
- **Complete server-rendered auth journey.** `logout` (RP-initiated logout),
  `consent`, `forgot-password` and `reset-password` now use the per-application
  template mechanism, and passkey MFA stays inside `/two-factor` instead of
  handing off to the Vue SPA. The device authorization page gained a templated
  success screen with the application identity, a five-second progress bar and
  an automatic `window.close()` attempt. New variables are documented in the
  custom-templates guide. No database change.
- **Raiversed template set completed.** Added `logout`, `consent`,
  `forgot-password`, `reset-password` and `card`, and brought `login`,
  `two-factor` and `device` in line with the new passkey and device-success
  flows. The `gine`, `vandal-app` and `mcp-central` template sets received the
  same functional fixes (passkey routing and device success screen) without
  changing their visual design.
- **Gine, Vandal and MCP Central template sets completed.** Added the missing
  pages (`accept-invitation`, `email-verified`, `logout`, `consent`,
  `forgot-password`, `reset-password`, delegated billing pages) and the four
  missing transactional emails, themed with each application's existing design
  tokens.
- **Developer MCP keys.** Each developer account can hold one `cmk_…` key for `/mcp`, stored
  as a SHA-256 digest and shown once. The owner chooses its lifetime (30 days, 90 days,
  365 days or never). Keys cannot call `rotate_client_secret` or `delete_application`.
  Machine routes `GET|POST|DELETE /api/internal/users/:userId/mcp-key` require the new
  machine scope `users:mcp-key:manage`.
  Migration: `drizzle/0000_initial_schema.sql` is regenerated with the `developer_mcp_keys`
  table; existing databases are reset.


- Machine API for a trusted service that runs developer onboarding, all off by default and
  never in the default machine scopes: `users:roles:grant` (`GET` / `POST` / `DELETE
  /api/internal/users/:userId/roles`, among the roles a superadmin lists as grantable for the
  application with `PUT /api/admin/applications/:id/grantable-roles`, never `admin` or
  `superadmin`, `403 PERM_007`), `users:limits:manage` (`GET` / `PUT
  /api/internal/users/:userId/limits`), `applications:owned:read` (`GET
  /api/internal/users/:userId/applications`) and `applications:mode:write` (`PUT
  /api/internal/applications/:applicationId/mode`: demo, production or suspended). Each change
  is audited in `machine_action_events`. The database baseline is regenerated
  (`applications.grantable_roles`, `applications.suspended_at`, `user_limits`,
  `machine_action_events`).
- `DEVELOPER_MAX_DEMO_APPS` (default unlimited) limits the demo applications a non-admin user
  may own, checked under a row lock at creation and when an application goes back to demo
  (`403 APP_008`); a per-user limit overrides it. A suspended application cannot be re-enabled
  by its owner (`403 APP_009`).
- `returnTo` on `POST /api/user/billing/checkout` and
  `POST /api/user/billing/payment-method/checkout` (with the `clientId` of the application),
  and on the hosted `/billing/subscribe` page: an https address on an origin the application
  registered, where the payer comes back instead of the profile page. New hosted page
  `/billing/card` (`card` template) shows the saved card and starts the card validation.
- Provider settlement. Closed months credit each provider wallet with the
  provider cost at the platform exchange rate and no platform margin. When the
  cashable provider balance exceeds 10 EUR, a payout is prepared that leaves
  1 EUR in the wallet, so no cent rounding is applied to the remaining balance.
  Settlement is idempotent per month and runs at startup then every six hours.
- `GET /api/user/gateway-usage` reports the provider cost split between prompt
  and completion tokens, so consumers see distinct average input and output
  prices while zero-price tokens remain in the denominator.
- `GET /api/user/accessible-resources` and `POST /api/internal/gateway/entitlements` accept a
  `pool`: an organization id narrows the answer to the resources the person owns plus those
  shared with that organization, `@user` to those shared with the person alone. The LiteLLM hook
  forwards it from the `x-circle-context` header of a user token (`worldwide`, `mine`,
  `org:<id>`); personal gateway keys keep their own pool.
- Team deletion. `DELETE /api/user/organizations/:id` deletes a team and every grant naming
  it. Allowed for a platform admin, a superadmin or the team owner; companies stay on the admin
  surface. Active organization sessions are cleared.
- Saved payment card. `GET /api/user/billing/payment-method` returns the single card on file
  (brand, last four digits, expiry) and `POST /api/user/billing/payment-method/checkout`
  validates a new one through a Stripe setup-mode Checkout, without charge. The Profile credit
  tab shows the card. Stripe must send `payment_method.detached` to the webhook endpoint.
- Account deletion. `POST /api/user/account/delete` deletes the caller's account after
  re-authentication (password, and a TOTP code when two-factor is enabled). Personal data,
  sessions, applications, resources and sole-owned organizations are deleted; invoices, wallet
  transactions and usage records are kept under an anonymous tombstone for accounting. The Profile
  account tab exposes the action. The database baseline `drizzle/0000_initial_schema.sql` is
  regenerated (`billing_payment_methods`).
- Platform role `developer`, between `admin` and `user`. It grants no administration
  permission; admins assign it through `PATCH /api/admin/users/:id`.
- Application demo mode: `applications.demo_mode` (default `true`, existing applications
  included) and `applications.created_by`. Applications are created in demo mode; only an
  administrator switches an application to production with `PATCH /api/admin/applications/:id`
  (`demoMode`). A demo application shows a `DEMO MODE` banner on its built-in and custom auth
  pages and on every e-mail; `GET /api/app-config` reports `demoMode`.
- Admins can create a `developer` account directly (`role` on `POST /api/admin/users`),
  alongside `PATCH /api/admin/users/:id`.
- Owner-scoped developer API (`/api/developer/applications`): list, read, create, rename,
  update and delete only the applications the caller owns. A developer-created application
  attaches its creator alone; system, billing, protected-resource and demo/production fields
  stay administrator settings, as do skipping the consent screen, scopes beyond the safe set
  the MCP already enforced, back-channel logout and relay model sharing. Its redirect URIs
  must be https (plain http only for localhost). The MCP applies the same rules. `DELETE` was extracted into `services/applications/delete.ts`
  so the admin and developer surfaces share one implementation.
- Card verification on the user profile (`cardVerified`, `cardVerifiedAt`,
  `cardVerificationMethod`). A successful setup-mode card validation sets the flag and nothing
  else: roles and access stay the decision of the applications. The flag is exposed as the
  `card_verified` claim of the `profile` scope.
- Optional MCP server (`MCP_ENABLED`, default `false`): stateless Streamable HTTP at
  `/mcp`, OAuth-protected with a JWT carrying `mcp:invoke` and `applications:write`
  for the MCP resource, and restricted to `developer`, `admin` or `superadmin` roles.
  RFC 9728 metadata at `/.well-known/oauth-protected-resource`. Tools create and manage
  applications, return language-specific configuration for `@circle-rd/auth-ai`
  (TypeScript), `auth-ai` (Python) and `auth-ai` (Rust), and never persist or re-expose
  a client secret. Application creation was extracted into
  `services/applications/create.ts`, shared with the admin and developer routes.
- Shared-ingress deployment mode for `deploy/deploy.sh`: `--shared-traefik`,
  `--shared-network`, an external `${SHARED_NETWORK:-circle-saas}` network and
  `INSTANCE_NAME`-prefixed Traefik routers, so a stack can share the platform ingress
  instead of binding ports 80/443.
- Personal gateway keys: opaque `cgk_` consumer credentials issued by
  auth-service (`GET`/`POST`/`DELETE /api/user/gateway-keys`), resolved by the
  LiteLLM hook on every request through
  `POST /api/internal/gateway/personal-keys/entitlements`. A key is bound to
  `(user, application, pool)`; `organizationId: null` reaches the user's full
  entitlements and a set organization narrows them to that organization's
  grants. Decisions carry an optional `key`, and usage records store
  `gateway_key_id`. New codes `KEY_001`–`KEY_005`; configuration
  `PERSONAL_GATEWAY_KEYS_ENABLED` (default `true`) and
  `PERSONAL_GATEWAY_KEYS_MAX_PER_USER` (default `20`). The database baseline is
  regenerated; existing databases are reset.
- Production deployment bundle `deploy/deploy.sh` with a single-host
  `deploy/compose.yml`: Traefik and Let's Encrypt, auth-service, PostgreSQL,
  Redis, and optional LiteLLM (`--litellm`) and reverse-relay
  (`--resource-sharing --relay`). It derives `auth.<domain>`, `llm.<domain>`
  and `relay.<domain>`, generates the stack secrets into `.env`, and preserves
  existing `.env` values on redeploy.
- Grant `permission` (`read` default, `write` covers `read`) on grants, invitations,
  `accessible-resources` and `authorize`; `PATCH …/grants/:grantId`; per-scheme supported
  levels (`400 RES_014`, `409 RES_015`); webhook event `resource.grant.updated`.
- `application` grant subject and `POST /api/user/resource-shares` for bulk sharing.
- `DELETE …/grants/:grantId?permanent=true` (`409 RES_020`), webhook event `resource.deleted`
  and a retention sweep (`RESOURCE_GRANT_RETENTION_DAYS`, default 90).
- System application `catalogue` that owns the models declared by the relay.
- Console: permission levels, application sharing, permanent deletion of grants and resources.
- Application option `autoShareRelayModels` (column `applications.auto_share_relay_models`,
  baseline regenerated): a relay model gets a `read` grant for each opted-in application when
  it is first declared, created on behalf of its owner, who can revoke it. Models declared
  earlier are not shared retroactively. It requires resource sharing (`400 APP_001`).
- Console: an owner can share a personal resource with an application they belong to.
- A personal resource owner shares it with any existing account by e-mail; access
  still requires membership of the application the recipient calls through.
- Team members: any member of a team lists it with
  `GET /api/user/organizations/:id/members` (`username`, `displayName`, `role`,
  `joinedAt`; never an e-mail or a user id). Grant views add `subjectUsername`,
  the account-wide pseudo, alongside the existing `subjectLabel`.
- The LiteLLM mirror keeps the hardware the relay publishes in `model_info.hardware`
  (validated, bounded and cleaned of control characters; a malformed value is logged and
  dropped). `GET /api/user/resources` returns it as `hardware` to the owner only.
- A user token of any application lists, shares (`POST /api/user/resource-shares`) and
  deletes the user's own relay models, which live in the `catalogue` application. Every
  other route stays confined to the application of the token.
- Public teams: `organization.is_public` (default `false`, never set on a company). The new
  `GET /api/user/organizations/discover` lists public teams plus the caller's private teams
  with a safe projection and pagination; `PATCH /api/user/organizations/:id` changes the
  visibility (owner only) and `POST /api/user/organizations/:id/join` joins a public team
  directly. Team creation accepts `public`, and admin listing/updates carry `public`.
  `ORG_012` refuses a public company and `ORG_015` refuses joining a non-public team;
  `ORG_016` refuses a visibility change from a non-owner. Discovery accepts a `member`
  filter (`true`/`false`) so a client can page only public teams it has not joined. The
  organization selection used by login still ignores every team.

### Changed


- `GET /api/user/organizations` accepts the `organizations:self:manage` scope as well as
  `resources:self:manage`, and each entry carries a `team` flag.
- Teams never bind the `org_id` claim: only companies do.
- The initial migration baseline was regenerated (pre-production). New columns:
  `organization.team`, `organization.created_by`, `applications.teams_enabled`; new table
  `team_invitation_tokens`.
- **BetterAuth 1.7.15 → 1.7.30.** Security fixes relevant to this deployment:
  sessions revoked through `secondaryStorage` with `storeSessionInDatabase` are
  refused on their next read (the Redis mirror mode used here), email/phone OTP
  resend and verification-value races, `/admin/update-user` phone changes now
  require `user:set-phone`, trusted-origin wildcard matching, string
  `email_verified` claims, and refresh tokens without `offline_access` ending
  with their session. `InternalAdapter.createVerificationValue` and
  `updateVerificationByIdentifier` may now return `null`. New provider options
  adopted: `assertionClockTolerance` (30 s clock skew for `private_key_jwt`
  client assertions) and discovery advertises
  `token_endpoint_auth_methods_supported` (`client_secret_basic`,
  `client_secret_post`, `private_key_jwt`, `none`) per RFC 8414. `/api/auth/*`
  responses now expose `WWW-Authenticate` to registered origins so cross-origin
  browser clients can read 401 challenges.
- **Version unified at 0.3.0.** The unpublished root `0.4.0` bump is folded into
  this release; the frontend package moves to `0.3.0` as well. Dependencies were
  updated within patch/minor across root and frontend (better-auth family,
  fastify, vitest, vite, ioredis, postgres, nodemailer, …); no major version was
  adopted.

### Fixed


- The resource lists (`GET /api/user/resources`, `GET /api/user/apps/:appId/resources`) return
  `permissions`, so the sharing dialogs offer the read and write levels; the application list
  also returns `grantCount`.
- Declaring a gateway model from the catalogue no longer fails with a 400. Model candidates
  carry an `ownership`: a `u-<username>` model is declared as the user's, any other model as
  an application-owned resource (administrators only), and the catalogue lists both. The
  creation form shows the server error for LLM resources.
- The OAuth client's scopes follow the application's Resource sharing flag when the flag
  changes, and at creation. Before, only an explicit `allowedScopes` update was mirrored to the
  OAuth client, so toggling the flag alone could leave the client without the scope.


- **RP-initiated logout with an `id_token_hint` now returns to the application.**
  BetterAuth only stores `post_logout_redirect_uri` in its signed confirmation
  state when `client_id` is present. The logout interceptor now derives the
  client from the hint and reissues the same GET with `client_id`, so confirming
  the templated page redirects to the registered callback instead of clearing
  the confirmation cookie and failing on a second click.
- **Raiversed passkey MFA completes.** The passkey branch called the login-only
  `redirectAfterMfa` helper from the standalone two-factor page; it now uses the
  page's `redirectAfter` helper.
- **Raiversed login/register now host the split RAIVERSED shell directly**:
  black-and-white pitch on the left, authentication form on the right, with the
  same copy and footer treatment as the former intermediate page.


- Console: creating an organisation, plan, application or everyone grant from the resource
  grant dialog failed with a validation error because the form sent `subjectEmail: null`.
- `GET /api/user/resource-activity` counts the usage of a resource registered in another
  application (such as the catalogue) when it was consumed through the requested application,
  and answers `404 APP_002` for an unknown application. Before, owners saw no activity on
  shared relay models.

### Breaking


- **Application-scoped resources.** An application sees and uses only the resources it owns
  or that were shared with it; no application can list everything a user owns. The database
  baseline `drizzle/0000_initial_schema.sql` is regenerated: existing databases are reset.
- `POST /api/internal/resources/authorize` and `/resources/accessible` take the calling
  application from the machine token. `clientId` is no longer read from the body; an optional
  `actorClientId` is kept for audit only. Denials gain `invalid_client`, `invalid_audience`,
  `not_in_scope` and `insufficient_permission`.
- Bearer user tokens are confined to the application they were issued to on every
  `/api/user/*` resource route; the web session keeps its global view.
- `POST /api/internal/gateway/entitlements` takes `{ token }` and derives the person and the
  application itself (the `userId` route is gone). Answers carry a signed `decisionId`
  (`GATEWAY_DECISION_TTL_S`, default 60 s). `POST /api/internal/gateway/usage` takes
  `decisionId` and `startedAt` instead of `subjectId` and `clientId` (`400 RES_016`).
- LiteLLM resources live in a namespace that follows the owner: `u-<username>` for a user,
  the application slug otherwise. Application slugs can no longer start with `u-`, and the
  first locator segment accepts 65 characters. A username cannot change while the account
  owns resources in its namespace (`409 RES_018`); `preferred_username` no longer falls back
  to the email or the first name.
- `DELETE /api/user/resources/:resourceId` always deletes (`409 RES_019` while the relay
  serves the model); resources are no longer disabled. Grants are cleaned up with their
  resource, user, organisation or application.

### Removed


- SaaS instance provisioning moved to the private `auth-tenant` service. Removed
  `POST /api/internal/landing/saas`, `src/services/saas/`, `deploy/provisioner/`, the
  `SAAS_*` environment variables and the `PROV_001`–`PROV_004` error codes. The landing
  now authenticates as a standard OAuth `client_credentials` client and calls
  `auth-tenant` directly; auth-service only issues the `tenants:provision` machine scope
  for the tenant-provisioning protected resource.
