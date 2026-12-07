import { apiFetch, USE_MOCK } from './client';
import type { Application, ApplicationCreateResponse, UserApplication, AppRole, AppPermission, SubscriptionPlan, SubscriptionPlanPrice, LoginHistoryResponse } from '@/types';
import { MOCK_APPLICATIONS, MOCK_ROLES, MOCK_PERMISSIONS, MOCK_PLANS, MOCK_USER_APPLICATIONS } from '@/mocks/data';

export async function listApplications(): Promise<{ applications: Application[] }> {
  if (USE_MOCK) return { applications: MOCK_APPLICATIONS };
  return apiFetch<{ applications: Application[] }>('/admin/applications');
}

/** The favicon declared by the page at `url`, or null when none was found. */
export async function detectFavicon(url: string): Promise<string | null> {
  if (USE_MOCK) return null;
  const res = await apiFetch<{ iconUrl: string | null }>(
    `/admin/applications/favicon?url=${encodeURIComponent(url)}`,
  );
  return res.iconUrl;
}

export async function getApplication(id: string): Promise<{ application: Application }> {
  if (USE_MOCK) {
    const application = MOCK_APPLICATIONS.find(a => a.id === id);
    if (!application) throw new Error('Application not found');
    return { application };
  }
  return apiFetch<{ application: Application }>(`/admin/applications/${id}`);
}

export interface CreateApplicationBody {
  name: string
  slug: string
  description?: string
  isActive?: boolean
  isPublic?: boolean
  isInternal?: boolean
  skipConsent?: boolean
  isMfaRequired?: boolean
  allowRegister?: boolean
  billingMode?: 'none' | 'delegated'
  /** Per-application owner sharing switch; effective only with the global flag. */
  resourceSharingEnabled?: boolean
  /** Lets the application's users create and join teams through the SDK. */
  teamsEnabled?: boolean
  /** Receives a read grant on every relay model when it is declared. */
  autoShareRelayModels?: boolean
  /** Signed callback for resource-sharing events. */
  resourceWebhookUrl?: string | null
  allowedScopes?: string[]
  redirectUris?: string[]
  url?: string
  /** Resource identifiers (URLs of other applications, e.g. the LLM gateway) the app may request tokens for. */
  allowedResources?: string[]
  icon?: string
  enabledSocialProviders?: string[] | null
  /** Allow this client to call /oauth2/end-session (RP-Initiated Logout). */
  enableEndSession?: boolean
  /** Strict whitelist for `post_logout_redirect_uri` on /oauth2/end-session. */
  postLogoutRedirectUris?: string[]
  /**
   * OIDC Back-Channel Logout 1.0 endpoint (https). When set, ending a session
   * POSTs a signed logout token there so the app can drop its local session.
   */
  backchannelLogoutUri?: string | null
  /** Require the logout token to carry `sid`. */
  backchannelLogoutSessionRequired?: boolean
  /** Require PKCE on the authorization-code flow (public clients always do). */
  requirePKCE?: boolean
  /** Confidential-client token endpoint authentication method. */
  tokenEndpointAuthMethod?: 'client_secret_basic' | 'client_secret_post'
  /**
   * Free-form per-application metadata. Stored as a flat string→string map
   * and surfaced inside the JWT under the `client_attrs` field for resource
   * servers (e.g. EMQX uses `client_attrs.NAME` in its ACL placeholders).
   * Reserved JWT claim names (sub, iss, aud, exp, etc.) are rejected
   * server-side; keys must be valid identifiers.
   */
  metadata?: Record<string, string>
}

export async function createApplication(body: CreateApplicationBody): Promise<ApplicationCreateResponse> {
  if (USE_MOCK) {
    const app: Application = {
      id: crypto.randomUUID(),
      name: body.name,
      slug: body.slug,
      description: body.description ?? null,
      isActive: body.isActive ?? true,
      skipConsent: body.skipConsent ?? false,
      isMfaRequired: body.isMfaRequired ?? false,
      allowRegister: body.allowRegister ?? true,
      billingMode: body.billingMode ?? 'none',
      resourceSharingEnabled: body.resourceSharingEnabled ?? false,
      teamsEnabled: body.teamsEnabled ?? false,
      autoShareRelayModels: body.autoShareRelayModels ?? false,
      resourceWebhookUrl: body.resourceWebhookUrl ?? null,
      resourceWebhookSecret: body.resourceWebhookUrl ? 'whsec_mock_' + Math.random().toString(36).slice(2, 18) : null,
      allowedScopes: body.allowedScopes ?? ['openid'],
      redirectUris: body.redirectUris ?? [],
      isPublic: body.isPublic ?? false,
      isSystem: false,
      isInternal: body.isInternal ?? false,
      demoMode: true,
      url: body.url ?? null,
      allowedResources: body.allowedResources ?? [],
      icon: body.icon ?? null,
      enabledSocialProviders: body.enabledSocialProviders ?? null,
      enableEndSession: body.enableEndSession ?? false,
      postLogoutRedirectUris: body.postLogoutRedirectUris ?? [],
      backchannelLogoutUri: body.backchannelLogoutUri ?? null,
      backchannelLogoutSessionRequired: body.backchannelLogoutSessionRequired ?? false,
      requirePKCE: body.isPublic ? true : body.requirePKCE ?? true,
      tokenEndpointAuthMethod: body.isPublic
        ? 'none'
        : body.tokenEndpointAuthMethod ?? 'client_secret_basic',
      metadata: body.metadata ?? {},
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    MOCK_APPLICATIONS.push(app);
    return { application: app, clientId: app.slug, clientSecret: body.isPublic ? undefined : 'cs_mock_' + Math.random().toString(36).slice(2, 18) };
  }
  return apiFetch<ApplicationCreateResponse>('/admin/applications', { method: 'POST', body: JSON.stringify(body) });
}

/** Demo to production switch is the only field an administrator may change outside the form. */
export type UpdateApplicationBody = Partial<CreateApplicationBody> & { demoMode?: boolean }

export async function updateApplication(id: string, body: UpdateApplicationBody): Promise<{ application: Application }> {
  if (USE_MOCK) {
    const idx = MOCK_APPLICATIONS.findIndex(a => a.id === id);
    if (idx >= 0) Object.assign(MOCK_APPLICATIONS[idx], body, { updatedAt: new Date().toISOString() });
    return { application: MOCK_APPLICATIONS[idx] };
  }
  return apiFetch<{ application: Application }>(`/admin/applications/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
}

export async function deleteApplication(id: string): Promise<void> {
  if (USE_MOCK) {
    const idx = MOCK_APPLICATIONS.findIndex(a => a.id === id);
    if (idx >= 0) MOCK_APPLICATIONS.splice(idx, 1);
    return;
  }
  return apiFetch<void>(`/admin/applications/${id}`, { method: 'DELETE' });
}

export async function rotateSecret(id: string): Promise<{ clientSecret: string }> {
  if (USE_MOCK) return { clientSecret: 'cs_mock_' + Math.random().toString(36).slice(2, 18) };
  return apiFetch<{ clientSecret: string }>(`/admin/applications/${id}/rotate-secret`, { method: 'POST' });
}

export async function listAppUsers(
  appId: string,
  params: { page?: number; limit?: number; search?: string } = {},
): Promise<{ users: UserApplication[]; total: number; page: number; limit: number }> {
  if (USE_MOCK) {
    const page = params.page ?? 1;
    const limit = params.limit ?? 20;
    const filtered = MOCK_USER_APPLICATIONS.filter(u => u.applicationId === appId);
    const start = (page - 1) * limit;
    return { users: filtered.slice(start, start + limit), total: filtered.length, page, limit };
  }
  const qs = new URLSearchParams();
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  if (params.search) qs.set('search', params.search);
  const query = qs.toString();
  return apiFetch<{ users: UserApplication[]; total: number; page: number; limit: number }>(
    `/admin/applications/${appId}/users${query ? `?${query}` : ''}`,
  );
}

export interface AppSubscriptionRow {
  userId: string
  planId: string
  isActive: boolean
}

export async function getAppSubscriptions(appId: string): Promise<{ subscriptions: AppSubscriptionRow[] }> {
  if (USE_MOCK) {
    return {
      subscriptions: MOCK_USER_APPLICATIONS
        .filter(u => u.applicationId === appId && u.subscriptionPlanId)
        .map(u => ({ userId: u.userId, planId: u.subscriptionPlanId!, isActive: u.isActive })),
    };
  }
  return apiFetch<{ subscriptions: AppSubscriptionRow[] }>(`/admin/applications/${appId}/subscriptions`);
}

export async function getUserLoginHistory(appId: string, userId: string, params: { page?: number; limit?: number } = {}): Promise<LoginHistoryResponse> {
  if (USE_MOCK) {
    return { entries: [], total: 0, page: params.page ?? 1, limit: params.limit ?? 20 };
  }
  const qs = new URLSearchParams();
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  return apiFetch<LoginHistoryResponse>(`/admin/applications/${appId}/users/${userId}/history?${qs}`);
}

export async function grantAppAccess(appId: string, body: { userId: string; roleId?: string; subscriptionPlanId?: string }): Promise<{ access: UserApplication }> {
  if (USE_MOCK) {
    const plan = body.subscriptionPlanId ? MOCK_PLANS.find(p => p.id === body.subscriptionPlanId) : undefined;
    const access: UserApplication = { userId: body.userId, applicationId: appId, isActive: true, subscriptionPlanId: body.subscriptionPlanId ?? null, createdAt: new Date().toISOString(), name: null, email: null, roleId: body.roleId ?? null, subscriptionPlanName: plan?.name ?? null };
    MOCK_USER_APPLICATIONS.push(access);
    return { access };
  }
  return apiFetch<{ access: UserApplication }>(`/admin/applications/${appId}/users`, { method: 'POST', body: JSON.stringify(body) });
}

/**
 * Grant access to many users at once, either every member of an organization
 * or an explicit list of user ids. An optional plan applies to every grantee;
 * when omitted the application's default plan is used.
 */
export async function bulkGrantAppAccess(
  appId: string,
  body: { organizationId?: string; userIds?: string[]; roleId?: string; subscriptionPlanId?: string },
): Promise<{ granted: number; skipped?: number }> {
  if (USE_MOCK) return { granted: body.userIds?.length ?? 0 };
  return apiFetch<{ granted: number; skipped?: number }>(`/admin/applications/${appId}/users/bulk`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Update a user's access record. Changing the subscription plan requires a
 * reason (recorded in the subscription audit journal).
 */
export async function updateAppAccess(appId: string, userId: string, body: { isActive?: boolean; roleId?: string; subscriptionPlanId?: string | null; reason?: string }): Promise<{ ok: true }> {
  if (USE_MOCK) {
    const ua = MOCK_USER_APPLICATIONS.find(u => u.applicationId === appId && u.userId === userId);
    if (ua) {
      const planId = body.subscriptionPlanId ?? null;
      Object.assign(ua, body, { subscriptionPlanName: planId ? MOCK_PLANS.find(p => p.id === planId)?.name ?? null : null });
    }
    return { ok: true };
  }
  return apiFetch<{ ok: true }>(`/admin/applications/${appId}/users/${userId}`, { method: 'PATCH', body: JSON.stringify(body) });
}

export async function revokeAppAccess(appId: string, userId: string): Promise<void> {
  if (USE_MOCK) {
    const idx = MOCK_USER_APPLICATIONS.findIndex(u => u.applicationId === appId && u.userId === userId);
    if (idx >= 0) MOCK_USER_APPLICATIONS.splice(idx, 1);
    return;
  }
  return apiFetch<void>(`/admin/applications/${appId}/users/${userId}`, { method: 'DELETE' });
}

export async function listRoles(appId: string): Promise<{ roles: AppRole[] }> {
  if (USE_MOCK) return { roles: MOCK_ROLES.filter(r => r.applicationId === appId) };
  return apiFetch<{ roles: AppRole[] }>(`/admin/applications/${appId}/roles`);
}

export async function createRole(appId: string, body: { name: string; description?: string; isDefault?: boolean }): Promise<{ role: AppRole }> {
  if (USE_MOCK) {
    const role: AppRole = { id: crypto.randomUUID(), applicationId: appId, name: body.name, description: body.description ?? null, isDefault: body.isDefault ?? false, createdAt: new Date().toISOString(), permissionIds: [] };
    MOCK_ROLES.push(role);
    return { role };
  }
  return apiFetch<{ role: AppRole }>(`/admin/applications/${appId}/roles`, { method: 'POST', body: JSON.stringify(body) });
}

export async function updateRole(appId: string, roleId: string, body: { description?: string | null; isDefault?: boolean }): Promise<{ role: AppRole }> {
  if (USE_MOCK) {
    const idx = MOCK_ROLES.findIndex(r => r.id === roleId);
    if (idx >= 0) Object.assign(MOCK_ROLES[idx], body);
    return { role: MOCK_ROLES[idx] };
  }
  return apiFetch<{ role: AppRole }>(`/admin/applications/${appId}/roles/${roleId}`, { method: 'PATCH', body: JSON.stringify(body) });
}

export async function deleteRole(appId: string, roleId: string): Promise<void> {
  if (USE_MOCK) {
    const idx = MOCK_ROLES.findIndex(r => r.id === roleId);
    if (idx >= 0) MOCK_ROLES.splice(idx, 1);
    return;
  }
  return apiFetch<void>(`/admin/applications/${appId}/roles/${roleId}`, { method: 'DELETE' });
}

export async function listPermissions(appId: string): Promise<{ permissions: AppPermission[] }> {
  if (USE_MOCK) return { permissions: MOCK_PERMISSIONS.filter(p => p.applicationId === appId) };
  return apiFetch<{ permissions: AppPermission[] }>(`/admin/applications/${appId}/permissions`);
}

export async function createPermission(appId: string, body: { resource: string; action: 'read' | 'write' }): Promise<{ permission: AppPermission }> {
  if (USE_MOCK) {
    const perm: AppPermission = { id: crypto.randomUUID(), applicationId: appId, resource: body.resource, action: body.action, createdAt: new Date().toISOString() };
    MOCK_PERMISSIONS.push(perm);
    return { permission: perm };
  }
  return apiFetch<{ permission: AppPermission }>(`/admin/applications/${appId}/permissions`, { method: 'POST', body: JSON.stringify(body) });
}

export async function deletePermission(appId: string, permId: string): Promise<void> {
  if (USE_MOCK) {
    const idx = MOCK_PERMISSIONS.findIndex(p => p.id === permId);
    if (idx >= 0) MOCK_PERMISSIONS.splice(idx, 1);
    return;
  }
  return apiFetch<void>(`/admin/applications/${appId}/permissions/${permId}`, { method: 'DELETE' });
}

export async function assignPermissionToRole(appId: string, roleId: string, permId: string): Promise<{ ok: true }> {
  if (USE_MOCK) {
    const role = MOCK_ROLES.find(r => r.id === roleId);
    if (role && !role.permissionIds.includes(permId)) role.permissionIds.push(permId);
    return { ok: true };
  }
  return apiFetch<{ ok: true }>(`/admin/applications/${appId}/roles/${roleId}/permissions`, { method: 'POST', body: JSON.stringify({ permissionId: permId }) });
}

export async function removePermissionFromRole(appId: string, roleId: string, permId: string): Promise<void> {
  if (USE_MOCK) {
    const role = MOCK_ROLES.find(r => r.id === roleId);
    if (role) role.permissionIds = role.permissionIds.filter(p => p !== permId);
    return;
  }
  return apiFetch<void>(`/admin/applications/${appId}/roles/${roleId}/permissions/${permId}`, { method: 'DELETE' });
}

export async function listPlans(appId: string): Promise<{ plans: SubscriptionPlan[] }> {
  if (USE_MOCK) return { plans: MOCK_PLANS.filter(p => p.applicationId === appId) };
  return apiFetch<{ plans: SubscriptionPlan[] }>(`/admin/applications/${appId}/plans`);
}

/** Included features are plain values; a metered feature is a metered price. */
export type PlanFeatureValue = string | number | boolean;

export async function createPlan(appId: string, body: { name: string; description?: string; features?: Record<string, PlanFeatureValue>; isDefault?: boolean }): Promise<{ plan: SubscriptionPlan }> {
  if (USE_MOCK) {
    const plan: SubscriptionPlan = { id: crypto.randomUUID(), applicationId: appId, name: body.name, description: body.description ?? null, stripeProductId: null, features: body.features ?? {}, isDefault: body.isDefault ?? false, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), prices: [] };
    MOCK_PLANS.push(plan);
    return { plan };
  }
  return apiFetch<{ plan: SubscriptionPlan }>(`/admin/applications/${appId}/plans`, { method: 'POST', body: JSON.stringify(body) });
}

export async function updatePlan(appId: string, planId: string, body: Partial<{ name: string; description: string; features: Record<string, PlanFeatureValue>; isDefault: boolean }>): Promise<{ plan: SubscriptionPlan }> {
  if (USE_MOCK) {
    const idx = MOCK_PLANS.findIndex(p => p.id === planId);
    if (idx >= 0) Object.assign(MOCK_PLANS[idx], body, { updatedAt: new Date().toISOString() });
    return { plan: MOCK_PLANS[idx] };
  }
  return apiFetch<{ plan: SubscriptionPlan }>(`/admin/applications/${appId}/plans/${planId}`, { method: 'PATCH', body: JSON.stringify(body) });
}

export async function deletePlan(appId: string, planId: string): Promise<void> {
  if (USE_MOCK) {
    const idx = MOCK_PLANS.findIndex(p => p.id === planId);
    if (idx >= 0) MOCK_PLANS.splice(idx, 1);
    return;
  }
  return apiFetch<void>(`/admin/applications/${appId}/plans/${planId}`, { method: 'DELETE' });
}

export type CreatePriceBody =
  | { name: string; amount: number; currency: string; interval: 'month' | 'year' | 'one_time'; billingType?: 'fixed' }
  | {
      name: string;
      amount: number;
      currency: string;
      interval: 'month';
      billingType: 'metered';
      featureKey: string;
      unit: string;
      /** -1 = unlimited. */
      usageLimit: number;
    };

export async function createPrice(appId: string, planId: string, body: CreatePriceBody): Promise<{ price: SubscriptionPlanPrice }> {
  if (USE_MOCK) {
    const metered = body.billingType === 'metered';
    const price: SubscriptionPlanPrice = {
      id: crypto.randomUUID(), planId, name: body.name, amount: String(body.amount), currency: body.currency,
      interval: body.interval, billingType: metered ? 'metered' : 'fixed',
      featureKey: metered ? body.featureKey : null, unit: metered ? body.unit : null,
      usageLimit: metered ? body.usageLimit : null, stripePriceId: null, createdAt: new Date().toISOString(),
    };
    const plan = MOCK_PLANS.find(p => p.id === planId);
    if (plan) plan.prices.push(price);
    return { price };
  }
  return apiFetch<{ price: SubscriptionPlanPrice }>(`/admin/applications/${appId}/plans/${planId}/prices`, { method: 'POST', body: JSON.stringify(body) });
}

/** Rename a price, or change a metered price's unit label and cap. Amount and feature are immutable. */
export async function updatePlanPrice(
  appId: string,
  planId: string,
  priceId: string,
  body: { name?: string; unit?: string; usageLimit?: number },
): Promise<{ price: SubscriptionPlanPrice }> {
  if (USE_MOCK) {
    const plan = MOCK_PLANS.find(p => p.id === planId);
    const price = plan?.prices.find(pr => pr.id === priceId);
    if (price) Object.assign(price, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.unit !== undefined ? { unit: body.unit } : {}),
      ...(body.usageLimit !== undefined ? { usageLimit: body.usageLimit } : {}),
    });
    return { price: price! };
  }
  return apiFetch<{ price: SubscriptionPlanPrice }>(`/admin/applications/${appId}/plans/${planId}/prices/${priceId}`, { method: 'PATCH', body: JSON.stringify(body) });
}

export async function deletePrice(appId: string, planId: string, priceId: string): Promise<void> {
  if (USE_MOCK) {
    const plan = MOCK_PLANS.find(p => p.id === planId);
    if (plan) plan.prices = plan.prices.filter(pr => pr.id !== priceId);
    return;
  }
  return apiFetch<void>(`/admin/applications/${appId}/plans/${planId}/prices/${priceId}`, { method: 'DELETE' });
}
