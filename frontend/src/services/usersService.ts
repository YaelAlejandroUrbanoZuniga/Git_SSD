import { apiDelete, apiGetCached, apiPatch, apiPost } from './api.config';
import type { AppRole } from '../types';

/** A user row as returned by the backend /api/users endpoints. */
export interface ManagedUser {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  supervisorName: string | null;
  role: AppRole;
}

/** Cached for 60s (see api.config's apiGetCached). */
export function getUsers(): Promise<ManagedUser[]> {
  return apiGetCached('/users');
}

/**
 * Creates or reclaims a user. If the email already belongs to a row without an
 * operational role (a legacy row from before login was closed to
 * pre-provisioned users only), the backend promotes that same row to the
 * requested role and flags it with `promotedFromLegacy` instead of returning a
 * 409 — so the caller can tailor the success message.
 */
export function createUser(
  input: { email: string; role: AppRole },
): Promise<ManagedUser & { promotedFromLegacy?: boolean }> {
  return apiPost('/users', input);
}

/**
 * Partial update — `role` and/or `displayName`, at least one required. `role`
 * may be `'SSD'` (any SSD may promote); demoting an EXISTING SSD to another
 * role is 403 unless the caller is the Key User (see `AuthUser.isKeyUser`
 * and backend README "Roles y control de acceso"). `displayName` is editable
 * by any SSD on any row regardless of role.
 */
export function updateUser(
  id: string,
  input: { role?: AppRole; displayName?: string },
): Promise<ManagedUser> {
  return apiPatch(`/users/${id}`, input);
}

export function deleteUser(id: string): Promise<void> {
  return apiDelete(`/users/${id}`);
}
