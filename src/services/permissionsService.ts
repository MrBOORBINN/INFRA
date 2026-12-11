import { auth } from '../firebase';
import { getApiUrl } from '../lib/apiBase';
import {
  PermissionRecord,
  PermissionScope,
  PermissionScopeMeta,
  PermissionState,
} from '../types';

export interface PermissionsSnapshot {
  catalog: PermissionScopeMeta[];
  record: PermissionRecord;
}

async function getAuthHeaders(json = true): Promise<Record<string, string>> {
  const token = await auth.currentUser?.getIdToken().catch(() => undefined);
  const headers: Record<string, string> = {};
  if (json) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

const EMPTY_RECORD: PermissionRecord = {
  uid: '',
  scopes: {} as Record<PermissionScope, PermissionState>,
  selectedFolders: [],
  updatedAt: '',
};

export async function getPermissions(): Promise<PermissionsSnapshot> {
  const headers = await getAuthHeaders(false);
  const res = await fetch(getApiUrl('/api/permissions'), { headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to load permissions (${res.status})`);
  }
  return {
    catalog: Array.isArray(data.catalog) ? data.catalog : [],
    record: data.record || EMPTY_RECORD,
  };
}

export async function updatePermissions(
  scopesPatch: Partial<Record<PermissionScope, PermissionState>>,
  selectedFolders?: string[]
): Promise<PermissionRecord> {
  const headers = await getAuthHeaders(true);
  const res = await fetch(getApiUrl('/api/permissions'), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      scopes: scopesPatch,
      ...(selectedFolders !== undefined ? { selectedFolders } : {}),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to update permissions (${res.status})`);
  }
  return data.record || EMPTY_RECORD;
}

export async function revokeAllPermissions(): Promise<PermissionRecord> {
  const headers = await getAuthHeaders(true);
  const res = await fetch(getApiUrl('/api/permissions/revoke-all'), {
    method: 'POST',
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to revoke permissions (${res.status})`);
  }
  return data.record || EMPTY_RECORD;
}
