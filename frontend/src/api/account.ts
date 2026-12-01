import { apiFetch, USE_MOCK } from './client';

export interface DeleteAccountBody {
  password?: string
  totpCode?: string
}

export async function deleteMyAccount(body: DeleteAccountBody): Promise<void> {
  if (USE_MOCK) return;
  return apiFetch<void>('/user/account/delete', { method: 'POST', body: JSON.stringify(body) });
}
