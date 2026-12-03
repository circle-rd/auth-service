export interface User {
  id: string
  name: string
  email: string
  emailVerified: boolean
  image: string | null
  createdAt: string
  updatedAt: string
  twoFactorEnabled: boolean | null
  role: 'superadmin' | 'admin' | 'developer' | 'user' | null
  banned: boolean | null
  banReason: string | null
  banExpires: string | null
  isMfaRequired: boolean | null
  phone: string | null
  phoneVerified?: boolean
  phoneVerifiedAt?: string | null
  phoneVerificationMethod?: string | null
  ageVerified?: boolean
  ageVerifiedAt?: string | null
  ageVerificationMethod?: string | null
  firstName?: string | null
  lastName?: string | null
  username?: string | null
  company: string | null
  position: string | null
  address: string | null
  postalCode?: string | null
  city?: string | null
  region?: string | null
  country?: string | null
  middleName?: string | null
  profileUrl?: string | null
  website?: string | null
  gender?: 'female' | 'male' | 'other' | null
  birthdate?: string | null
  zoneinfo?: string | null
  locale?: string | null
  /** ISO timestamp of the most recent OAuth token issuance. Null when the user has never logged in. */
  lastLoginAt?: string | null
  /** Applications the user currently has active access to. Populated by /admin/users. */
  applications?: UserAppSummary[]
}

export interface UserAppSummary {
  id: string
  name: string
  slug: string
  icon: string | null
}

export interface Session {
  id: string
  expiresAt: string
  token: string
  createdAt: string
  updatedAt: string
  ipAddress: string | null
  userAgent: string | null
  userId: string
  impersonatedBy: string | null
  activeOrganizationId: string | null
  /** Enriched user identity (populated by /admin/sessions). */
  user?: { id: string; name: string | null; email: string | null; image: string | null }
  /** Applications this user has logged into during the session lifespan. */
  applications?: UserAppSummary[]
}

export interface MfaSetupResult {
  totpURI: string
  backupCodes: string[]
}

export interface MfaBackupCodesResult {
  backupCodes: string[]
}

export type MfaMethod = 'totp' | 'otp' | 'passkey'

export interface MfaState {
  mfaEnabled: boolean
  methods: MfaMethod[]
  totpRegistered: boolean
  passkeyCount: number
  backupCodesAvailable: boolean
}

export interface PasskeySummary {
  id: string
  name: string | null
  createdAt: string | null
  deviceType: string
  backedUp: boolean
  transports: string | null
  aaguid: string | null
}

export interface SignInResult {
  twoFactorRedirect?: boolean
  twoFactorMethods?: MfaMethod[]
  /** OAuth redirect returned when a signed `oauth_query` was resumed. */
  url?: string
}

export interface Application {
  id: string
  name: string
  slug: string
  description: string | null
  isActive: boolean
  skipConsent: boolean
  isMfaRequired: boolean
  allowRegister: boolean
  /** Demo applications are flagged on their auth pages and e-mails; only administrators switch them to production. */
  demoMode: boolean
  /** `delegated`: Auth Service serves the subscribe, invoices and usage pages of the app. */
  billingMode: 'none' | 'delegated'
  /** Per-application owner sharing switch; effective only with the global flag. */
  resourceSharingEnabled: boolean
  /** Lets the application's users create and join teams through the SDK. */
  teamsEnabled: boolean
  /** Receives a read grant on every relay model when it is declared; needs resource sharing. */
  autoShareRelayModels: boolean
  /** Endpoint auth-service POSTs signed resource-sharing events to. */
  resourceWebhookUrl: string | null
  /** HMAC secret of the webhook, admin-only. */
  resourceWebhookSecret: string | null
  allowedScopes: string[]
  redirectUris: string[]
  isPublic: boolean
  /** Infrastructure application (provisioned by scripts): hidden by default, not deletable. */
  isSystem: boolean
  /** First-party application: its gateway usage is grouped under the app in reports. */
  isInternal: boolean
  url: string | null
  /** Protected resources (other applications' URLs) this app may request tokens for. */
  allowedResources: string[]
  icon: string | null
  enabledSocialProviders: string[] | null
  metadata: Record<string, string>
  /** OIDC RP-Initiated Logout 1.0 — mirrors `oauth_client.enable_end_session`. */
  enableEndSession: boolean
  /** Whitelist for `post_logout_redirect_uri` on the end-session endpoint. */
  postLogoutRedirectUris: string[]
  /** OIDC Back-Channel Logout 1.0 endpoint; null when the app does not support it. */
  backchannelLogoutUri: string | null
  /** Require the logout token to carry `sid` (spec §2.8). */
  backchannelLogoutSessionRequired: boolean
  /** Whether the authorization-code flow requires a PKCE code verifier. */
  requirePKCE: boolean
  /** Token endpoint authentication method (`none` for public clients). */
  tokenEndpointAuthMethod:
    | 'client_secret_basic'
    | 'client_secret_post'
    | 'none'
    | null
  /** True when the method was chosen explicitly instead of inherited from config. */
  tokenEndpointAuthMethodExplicit?: boolean
  createdAt: string
  updatedAt: string
}

export interface ApplicationCreateResponse {
  application: Application
  clientId: string
  clientSecret?: string
}

export interface AppRole {
  id: string
  applicationId: string
  name: string
  description: string | null
  isDefault: boolean
  createdAt: string
  permissionIds: string[]
}

export interface AppPermission {
  id: string
  applicationId: string
  resource: string
  action: 'read' | 'write'
  createdAt: string
}


export interface SubscriptionPlan {
  id: string
  applicationId: string
  name: string
  description: string | null
  stripeProductId: string | null
  features: Record<string, unknown>
  isDefault: boolean
  createdAt: string
  updatedAt: string
  prices: SubscriptionPlanPrice[]
}

export interface SubscriptionPlanPrice {
  id: string
  planId: string
  name: string
  /** Fixed: the charge. Metered: the price of one unit, in the smallest currency unit. */
  amount: string
  currency: string
  interval: 'month' | 'year' | 'one_time'
  billingType: 'fixed' | 'metered'
  /** The feature a metered price bills (null for a fixed price). */
  featureKey: string | null
  /** Display label of one unit (metered only). */
  unit: string | null
  /** Hard cap of the billing period, -1 for unlimited (metered only). */
  usageLimit: number | null
  stripePriceId: string | null
  createdAt: string
}

/** A plan as returned by the user-facing subscription listing. */
export interface UserSubscriptionPlan {
  id: string
  name: string
  description: string | null
  features: Record<string, unknown>
  isDefault: boolean | null
  prices: SubscriptionPlanPrice[]
}

export interface UserSubscriptionEntry {
  applicationId: string
  applicationName: string
  applicationSlug: string
  applicationIcon: string | null
  applicationUrl?: string | null
  isActive: boolean
  plan: UserSubscriptionPlan | null
  availablePlans: UserSubscriptionPlan[]
}

export interface UserSubscriptionsResponse {
  subscriptions: UserSubscriptionEntry[]
  /** When false, the self-service plan selector is hidden (admins only). */
  stripeConfigured: boolean
}

export interface UserApplication {
  userId: string
  applicationId: string
  isActive: boolean
  subscriptionPlanId: string | null
  subscriptionPlanName?: string | null
  createdAt: string
  name: string | null
  email: string | null
  image?: string | null
  roleId: string | null
  /** Most recent login of this user to this application. */
  lastLoginAt?: string | null
  /** IP captured at the most recent login (this app). */
  lastIp?: string | null
  /** User-agent captured at the most recent login (this app). */
  lastUserAgent?: string | null
}

export interface LoginHistoryEntry {
  id: string
  loggedAt: string
  ipAddress: string | null
  userAgent: string | null
  sessionId: string | null
}

export interface LoginHistoryResponse {
  entries: LoginHistoryEntry[]
  total: number
  page: number
  limit: number
}

export interface UserApplicationDetail {
  id: string
  name: string
  slug: string
  icon: string | null
  isActive: boolean
  subscriptionPlanId: string | null
  subscriptionPlanName?: string | null
  roles: { id: string; name: string }[]
  /** Most recent login of the user to this application, or null when none. */
  lastLoginAt?: string | null
  /** Whether a Stripe subscription is linked, and its state (administrators). */
  stripeLinked?: boolean
  stripeStatus?: string | null
  cancelAtPeriodEnd?: boolean
}

export interface UserSubscription {
  id: string
  userId: string
  applicationId: string
  planId: string
  expiresAt: string | null
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface ConsumptionAggregate {
  userId: string
  applicationId: string
  key: string
  total: string
  updatedAt: string
  userName?: string | null
  userEmail?: string | null
  subscriptionPlanId?: string | null
}

export interface Organization {
  id: string
  name: string
  slug: string
  logo: string | null
  domain?: string | null
  domainVerificationToken?: string | null
  domainVerifiedAt?: string | null
  domainLastCheckedAt?: string | null
  autoEnrollEnabled?: boolean
  /** Created through the SDK: a team, as opposed to a company. */
  team: boolean
  /** Public teams are discoverable and auto-joinable; companies are never public. */
  public: boolean
  createdAt: string
  metadata: string | null
  memberCount?: number
  members?: OrganizationMember[]
}

export interface OrganizationMember {
  id: string
  organizationId: string
  userId: string
  role: 'owner' | 'admin' | 'member'
  createdAt: string
  user?: User
}

export interface Invitation {
  id: string
  organizationId: string
  email: string
  role: 'owner' | 'admin' | 'member' | null
  status: 'pending' | 'accepted' | 'rejected' | 'cancelled'
  expiresAt: string
  inviterId: string
  createdAt: string
}

export interface RegistrationInvitation {
  id: string
  email: string
  applicationId: string
  invitedByUserId: string | null
  createdAt: string
  expiresAt: string
  consumedAt: string | null
  revokedAt: string | null
}

export interface OAuthProviderConfig {
  enabled: boolean
  clientId?: string
  clientSecret?: string
}

export interface CompatMapping {
  claim: string
  source: 'roles' | 'permissions' | 'scope' | 'email' | 'clientId'
  scope?: string
}

export interface CompatConfig {
  profile: 'default' | 'okta' | 'auth0' | 'keycloak' | 'custom'
  tokenAuthMethod: 'basic' | 'post'
  signingAlg: 'ES256' | 'RS256'
  defaultAudience: boolean
  audienceParam: boolean
  claimMappings: CompatMapping[]
  aliases: string[]
}

export interface ServicesConfig {
  stripe: boolean
  compat: CompatConfig
  providers: {
    google: OAuthProviderConfig
    github: OAuthProviderConfig
    linkedin: OAuthProviderConfig
    microsoft: OAuthProviderConfig
    apple: OAuthProviderConfig
  }
}

export interface PaginatedResponse<T> {
  data: T[]
  total: number
  page: number
  limit: number
}

/** Result of a self-service plan change: applied, pending in Stripe, or a Checkout to open. */
export interface ChangePlanResult {
  ok: true
  changed: boolean
  pending: boolean
  checkoutUrl: string | null
}

/** A Stripe invoice as the profile and the billing pages show it (minor units). */
export interface BillingInvoice {
  id: string
  status: string
  billingReason: string | null
  currency: string
  amountDue: number
  amountPaid: number
  amountRemaining: number
  periodStart: string | null
  periodEnd: string | null
  createdAt: string
  hostedInvoiceUrl: string | null
  invoicePdf: string | null
}

export interface BillingInvoicePage {
  items: BillingInvoice[]
  nextCursor: string | null
}

export interface BillingUsageFeature {
  featureKey: string
  unit: string | null
  /** The plan's hard cap for the period; -1 means unlimited. */
  usageLimit: number
  used: number
  /** Units left before the cap; null when unlimited. */
  remaining: number | null
}

export interface BillingUsage {
  periodStart: string
  features: BillingUsageFeature[]
}
