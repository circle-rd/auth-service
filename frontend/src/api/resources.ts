import { apiFetch } from './client';

export const RESOURCE_STATUSES = [
  'pending_validation',
  'validation_failed',
  'validated',
  'disabled',
] as const;
export type ResourceStatus = typeof RESOURCE_STATUSES[number];

export const RESOURCE_OWNER_TYPES = ['user', 'application'] as const;
export type ResourceOwnerType = typeof RESOURCE_OWNER_TYPES[number];

export const RESOURCE_SUBJECT_TYPES = ['user', 'organization', 'plan', 'everyone', 'application'] as const;
export type ResourceSubjectType = typeof RESOURCE_SUBJECT_TYPES[number];

// Ordered from the weakest: `write` covers `read`.
export const RESOURCE_PERMISSIONS = ['read', 'write'] as const;
export type ResourcePermission = typeof RESOURCE_PERMISSIONS[number];

export const OWNER_PERMISSIONS = ['resources:read', 'resources:manage', 'grants:manage'] as const;
export type OwnerPermission = typeof OWNER_PERMISSIONS[number];

export const RESOURCE_EVENT_DECISIONS = ['allow', 'deny'] as const;
export type ResourceEventDecision = typeof RESOURCE_EVENT_DECISIONS[number];

export const RESOURCE_EVENT_SOURCES = ['gateway', 'ssh', 'external', 'api'] as const;
export type ResourceEventSource = typeof RESOURCE_EVENT_SOURCES[number];

export interface OwnerApplication {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  url: string | null;
  icon: string | null;
  permissions: OwnerPermission[];
  isAdmin: boolean;
}

export interface OwnerPlan {
  id: string;
  name: string;
  description: string | null;
  isDefault: boolean;
}

export interface OwnerMember {
  userId: string;
  name: string;
  email: string | null;
  isActive: boolean;
  roles: string[];
}

export interface ResourceScheme {
  scheme: string;
  source: 'builtin' | 'application';
  adapter: 'litellm' | 'ssh' | 'http' | 'file' | 'external';
  displayName: string;
  description: string | null;
  icon: string | null;
  validatorUrl: string | null;
  enabled: boolean;
  // The levels a grant on a resource of this type may carry.
  permissions: ResourcePermission[];
  owned?: boolean;
}

export type ModelCandidateSource = 'managed' | 'native';
export type ModelCandidateKind = 'model' | 'router';
// A `u-` locator is the user's own; any other belongs to the application.
export type ModelCandidateOwnership = 'user' | 'application';

export interface ModelCandidate {
  name: string;
  locator: string;
  kind: ModelCandidateKind;
  source: ModelCandidateSource;
  ownership: ModelCandidateOwnership;
  owned: boolean;
  createdBy: string | null;
  clientId: string | null;
  tags: string[];
  mode: string | null;
  contextLength: number | null;
  supports: {
    functionCalling: boolean;
    vision: boolean;
    videoInput: boolean;
    audioInput: boolean;
    audioOutput: boolean;
  };
}

export interface Resource {
  id: string;
  applicationId: string;
  applicationSlug: string;
  applicationName: string;
  scheme: string;
  schemeDisplayName?: string;
  // The levels a grant on this resource may carry.
  permissions?: ResourcePermission[];
  uri: string;
  displayName: string;
  ownerType: ResourceOwnerType;
  ownerId: string;
  status: ResourceStatus;
  listed: boolean;
  metadata?: Record<string, unknown>;
  validationRequestedAt: string | null;
  validatedAt: string | null;
  validationError: string | null;
  // Active grants; present on the owned listing, optionally with `grants`.
  grantCount?: number;
  grants?: ResourceGrant[];
  createdAt: string;
  updatedAt: string;
}

export interface ResourceGrant {
  id: string;
  resourceId: string;
  subjectType: ResourceSubjectType;
  subjectId: string | null;
  permission: ResourcePermission;
  expiresAt: string | null;
  revokedAt: string | null;
  createdBy: string;
  createdAt: string;
  resourceUri?: string;
  resourceDisplayName?: string;
  resourceScheme?: string;
  applicationId?: string;
  // Resolved by auth-service: name/email for a user, name for an
  // organization or plan, null for `everyone`.
  subjectLabel?: string | null;
}

export interface ResourceInvitation {
  id: string;
  email: string;
  resourceId: string;
  resourceUri?: string;
  resourceDisplayName?: string;
  permission: ResourcePermission;
  expiresAt: string;
  consumedAt: string | null;
  revokedAt: string | null;
  createdBy: string;
  createdAt: string;
  state: 'pending' | 'consumed' | 'revoked' | 'expired';
}

export interface MemberApplication {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  icon: string | null;
  // False for a guest: it receives shares but creates no resource.
  canCreate: boolean;
}

export interface AccessibleResource {
  resourceId: string;
  resourceUri: string;
  scheme: string;
  displayName: string;
  applicationId: string;
  applicationSlug: string;
  applicationName: string;
  ownerType: ResourceOwnerType;
  ownerId: string;
  accessKind: 'owner' | 'grant';
  // What the signed-in user may do through the calling application.
  permission: ResourcePermission;
  grantSubjectType?: ResourceSubjectType;
}

export interface AccessEvent {
  id: string;
  occurredAt: string;
  resourceId: string | null;
  uri: string;
  scheme: string;
  ownerType: ResourceOwnerType | null;
  ownerId: string | null;
  subjectType: ResourceSubjectType | null;
  subjectId: string | null;
  actorUserId: string | null;
  clientId: string;
  applicationId: string | null;
  decision: ResourceEventDecision;
  reasonClass: string | null;
  requestId: string | null;
  source: ResourceEventSource;
}

export interface UsageTotals {
  calls: number;
  unsupportedCalls: number;
  tokenlessCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: string;
}

export interface UsageUserRow extends UsageTotals {
  subjectId: string;
  subjectLabel: string | null;
}

export interface UsageResourceRow extends UsageTotals {
  resourceId: string;
  uri: string;
  scheme: string;
  displayName: string | null;
}

export interface OwnerUsage {
  groupBy: 'user' | 'resource';
  from: string;
  to: string;
  items: UsageUserRow[] | UsageResourceRow[];
  totals: UsageTotals;
  hasMore: boolean;
  nextOffset: number | null;
}

export interface SshTarget {
  host: string;
  port: number;
  account: string;
}

export interface SshOwnerDetail {
  resourceId: string;
  uri: string;
  host: string;
  port: number;
  account: string;
  publicKey: string;
  fingerprint: string;
  authorizedKeysLine: string;
  validationCommand: string | null;
  hostKeyFingerprint: string | null;
  validatedAt: string | null;
}

export interface SshRecipientKey {
  id: string;
  publicKey: string;
  fingerprint: string;
  label: string | null;
  createdAt: string;
}

export interface SshMetaUser {
  id: string;
  metaUser: string;
  createdAt: string;
}

export type ResourceAudience =
  | { type: 'everyone' }
  | { type: 'plan'; planId: string }
  | { type: 'organization'; organizationId: string }
  | { type: 'user'; userId: string }
  | { type: 'user'; email: string };

export interface CreateResourceBody {
  applicationId: string;
  scheme: string;
  locator?: string;
  displayName: string;
  metadata?: Record<string, unknown>;
  audience?: ResourceAudience;
}

export interface CreateAppResourceBody {
  scheme: string;
  locator?: string;
  displayName: string;
  metadata?: Record<string, unknown>;
}

export interface UpdateResourceBody {
  displayName?: string;
  listed?: boolean;
  metadata?: Record<string, unknown>;
}

export interface CreateGrantBody {
  subjectType: ResourceSubjectType;
  subjectId?: string | null;
  // A user grant may name an e-mail; auth-service resolves it among active members.
  subjectEmail?: string;
  permission?: ResourcePermission;
  expiresAt?: string | null;
}

export interface CreateInvitationBody {
  email: string;
  resourceId: string;
  permission?: ResourcePermission;
  ttlHours?: number;
}

export interface ValidationRequestResult {
  resource: Resource;
  validatorUrl: string | null;
  validationCommand: string | null;
}

export interface CreateInvitationResult {
  invitation: ResourceInvitation;
  inviteUrl: string;
  emailSent: boolean;
}

export interface CreateSchemeBody {
  scheme: string;
  displayName: string;
  description?: string | null;
  icon?: string | null;
  validatorUrl?: string | null;
}

export interface UpdateSchemeBody {
  displayName?: string;
  description?: string | null;
  icon?: string | null;
  validatorUrl?: string | null;
}

export interface UsageQuery {
  groupBy: 'user' | 'resource';
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

export interface AccessEventQuery {
  from?: string;
  to?: string;
  decision?: ResourceEventDecision;
  limit?: number;
  offset?: number;
}

function queryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}

export async function listAccessibleResources(query: {
  applicationId?: string;
  scheme?: string;
} = {}): Promise<{ resources: AccessibleResource[] }> {
  return apiFetch(`/user/accessible-resources${queryString(query)}`);
}

export async function listOwnerApplications(): Promise<{ apps: OwnerApplication[] }> {
  return apiFetch('/user/apps');
}

export async function listMemberApplications(): Promise<{ applications: MemberApplication[] }> {
  return apiFetch('/user/resource-applications');
}

export async function listOwnerPlans(appId: string): Promise<{ plans: OwnerPlan[] }> {
  return apiFetch(`/user/apps/${appId}/plans`);
}

export interface OwnerMemberPage {
  members: OwnerMember[];
  hasMore: boolean;
  nextOffset: number | null;
}

export async function listOwnerMembers(
  appId: string,
  query: { limit?: number; offset?: number; q?: string } = {},
): Promise<OwnerMemberPage> {
  return apiFetch(`/user/apps/${appId}/members${queryString(query)}`);
}

export async function addOwnerMember(appId: string, email: string): Promise<{ accepted: true }> {
  return apiFetch(`/user/apps/${appId}/members`, {
    method: 'POST',
    body: JSON.stringify({ email }),
  });
}

export async function listMemberSchemes(appId: string): Promise<{ schemes: ResourceScheme[] }> {
  return apiFetch(`/user/apps/${appId}/schemes`);
}

export async function listManagedModelCandidates(appId: string): Promise<{ models: ModelCandidate[] }> {
  return apiFetch(`/user/apps/${appId}/model-candidates/managed`);
}

export async function listNativeModelCandidates(appId: string): Promise<{ models: ModelCandidate[] }> {
  return apiFetch(`/user/apps/${appId}/model-candidates/native`);
}

export async function listSchemeCatalog(appId: string): Promise<{ schemes: ResourceScheme[] }> {
  return apiFetch(`/user/apps/${appId}/resource-scheme-catalog`);
}

export async function createScheme(appId: string, body: CreateSchemeBody): Promise<{ scheme: ResourceScheme }> {
  return apiFetch(`/user/apps/${appId}/schemes`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function updateScheme(appId: string, scheme: string, body: UpdateSchemeBody): Promise<{ scheme: ResourceScheme }> {
  return apiFetch(`/user/apps/${appId}/schemes/${scheme}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export async function deleteScheme(appId: string, scheme: string): Promise<void> {
  await apiFetch(`/user/apps/${appId}/schemes/${scheme}`, { method: 'DELETE' });
}

export async function enableScheme(appId: string, scheme: string): Promise<void> {
  await apiFetch(`/user/apps/${appId}/schemes/${scheme}/enable`, { method: 'PUT' });
}

export async function disableScheme(appId: string, scheme: string): Promise<void> {
  await apiFetch(`/user/apps/${appId}/schemes/${scheme}/enable`, { method: 'DELETE' });
}

export async function listAppResources(appId: string): Promise<{ resources: Resource[] }> {
  return apiFetch(`/user/apps/${appId}/resources`);
}

export async function createAppResource(appId: string, body: CreateAppResourceBody): Promise<{ resource: Resource }> {
  return apiFetch(`/user/apps/${appId}/resources`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function listMyResources(includeGrants = false): Promise<{ resources: Resource[] }> {
  return apiFetch(`/user/resources${includeGrants ? '?include=grants' : ''}`);
}

export async function createResource(body: CreateResourceBody): Promise<{ resource: Resource }> {
  return apiFetch('/user/resources', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function getResource(resourceId: string): Promise<{ resource: Resource }> {
  return apiFetch(`/user/resources/${resourceId}`);
}

export async function updateResource(resourceId: string, body: UpdateResourceBody): Promise<{ resource: Resource }> {
  return apiFetch(`/user/resources/${resourceId}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

export async function removeResource(resourceId: string): Promise<{ resource: Resource }> {
  return apiFetch(`/user/resources/${resourceId}`, { method: 'DELETE' });
}

export async function requestValidation(resourceId: string): Promise<ValidationRequestResult> {
  return apiFetch(`/user/resources/${resourceId}/validation-request`, { method: 'POST' });
}

export async function setupSshTarget(resourceId: string, target: SshTarget): Promise<{ ssh: SshOwnerDetail }> {
  return apiFetch(`/user/resources/${resourceId}/ssh-target`, {
    method: 'PUT',
    body: JSON.stringify(target),
  });
}

export async function getSshTarget(resourceId: string): Promise<{ ssh: SshOwnerDetail }> {
  return apiFetch(`/user/resources/${resourceId}/ssh-target`);
}

export async function listSshMetaUsers(resourceId: string): Promise<{ metaUsers: SshMetaUser[] }> {
  return apiFetch(`/user/resources/${resourceId}/ssh/meta-users`);
}

export async function createSshMetaUser(resourceId: string, metaUser: string): Promise<{ metaUser: SshMetaUser }> {
  return apiFetch(`/user/resources/${resourceId}/ssh/meta-users`, {
    method: 'POST',
    body: JSON.stringify({ metaUser }),
  });
}

export async function deleteSshMetaUser(resourceId: string, metaUser: string): Promise<void> {
  await apiFetch(`/user/resources/${resourceId}/ssh/meta-users/${encodeURIComponent(metaUser)}`, {
    method: 'DELETE',
  });
}

export async function listRecipientKeys(): Promise<{ keys: SshRecipientKey[] }> {
  return apiFetch('/user/recipient-keys');
}

export interface SshKeyChallenge {
  challenge: string;
  namespace: string;
  expiresAt: string;
}

export async function requestSshKeyChallenge(publicKey: string): Promise<SshKeyChallenge> {
  return apiFetch('/user/recipient-keys/challenge', {
    method: 'POST',
    body: JSON.stringify({ publicKey }),
  });
}

export async function registerRecipientKey(
  body: { publicKey: string; challenge: string; signature: string; label?: string },
): Promise<{ key: SshRecipientKey }> {
  return apiFetch('/user/recipient-keys', {
    method: 'POST',
    body: JSON.stringify({ ...body, label: body.label ?? null }),
  });
}

export async function revokeRecipientKey(keyId: string): Promise<void> {
  await apiFetch(`/user/recipient-keys/${keyId}`, { method: 'DELETE' });
}

export async function listResourceGrants(resourceId: string): Promise<{ grants: ResourceGrant[] }> {
  return apiFetch(`/user/resources/${resourceId}/grants`);
}

export async function createGrant(resourceId: string, body: CreateGrantBody): Promise<{ grant: ResourceGrant }> {
  return apiFetch(`/user/resources/${resourceId}/grants`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function revokeGrant(resourceId: string, grantId: string): Promise<{ grant: ResourceGrant }> {
  return apiFetch(`/user/resources/${resourceId}/grants/${grantId}`, { method: 'DELETE' });
}

export async function updateGrantPermission(
  resourceId: string,
  grantId: string,
  permission: ResourcePermission,
): Promise<{ grant: ResourceGrant }> {
  return apiFetch(`/user/resources/${resourceId}/grants/${grantId}`, {
    method: 'PATCH',
    body: JSON.stringify({ permission }),
  });
}

// Deletes a grant that is already revoked or expired.
export async function deleteGrant(resourceId: string, grantId: string): Promise<void> {
  await apiFetch(`/user/resources/${resourceId}/grants/${grantId}?permanent=true`, { method: 'DELETE' });
}

export interface ShareResult {
  resourceId: string;
  grantId: string | null;
  code: string | null;
}

export async function shareWithApplication(body: {
  resourceIds: string[];
  applicationSlug: string;
  permission?: ResourcePermission;
}): Promise<{ results: ShareResult[] }> {
  return apiFetch('/user/resource-shares', { method: 'POST', body: JSON.stringify(body) });
}

export async function listAppGrants(appId: string): Promise<{ grants: ResourceGrant[] }> {
  return apiFetch(`/user/apps/${appId}/grants`);
}

export async function listInvitations(appId: string): Promise<{ invitations: ResourceInvitation[] }> {
  return apiFetch(`/user/apps/${appId}/invitations`);
}

export async function createInvitation(appId: string, body: CreateInvitationBody): Promise<CreateInvitationResult> {
  return apiFetch(`/user/apps/${appId}/invitations`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

export async function revokeInvitation(appId: string, invitationId: string): Promise<{ invitation: ResourceInvitation }> {
  return apiFetch(`/user/apps/${appId}/invitations/${invitationId}`, { method: 'DELETE' });
}

export async function getOwnerUsage(appId: string, query: UsageQuery): Promise<OwnerUsage> {
  return apiFetch(`/user/apps/${appId}/usage${queryString({ ...query })}`);
}

export async function listAccessEvents(appId: string, query: AccessEventQuery = {}): Promise<{ events: AccessEvent[] }> {
  return apiFetch(`/user/apps/${appId}/access-events${queryString({ ...query })}`);
}

export async function acceptInvitation(token: string): Promise<{ grant: ResourceGrant }> {
  return apiFetch('/user/resource-invitations/accept', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
}
