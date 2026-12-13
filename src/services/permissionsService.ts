import { authFetch } from '../lib/authFetch';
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

const EMPTY_RECORD: PermissionRecord = {
  uid: '',
  scopes: {} as Record<PermissionScope, PermissionState>,
  selectedFolders: [],
  updatedAt: '',
};

export async function getPermissions(): Promise<PermissionsSnapshot> {
  const res = await authFetch('/api/permissions', { skipIfUnauthenticated: true });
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
  const res = await authFetch('/api/permissions', {
    method: 'POST',
    json: true,
    skipIfUnauthenticated: true,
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
  const res = await authFetch('/api/permissions/revoke-all', {
    method: 'POST',
    json: true,
    skipIfUnauthenticated: true,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to revoke permissions (${res.status})`);
  }
  return data.record || EMPTY_RECORD;
}
