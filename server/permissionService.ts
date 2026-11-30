import fs from 'fs';
import path from 'path';

export type PermissionScope =
  | 'project_files'
  | 'selected_folders'
  | 'file_creation'
  | 'file_modification'
  | 'file_deletion'
  | 'terminal_access'
  | 'package_installation'
  | 'git_operations'
  | 'network_access'
  | 'browser_access'
  | 'external_apis'
  | 'build_tools'
  | 'background_tasks'
  | 'notifications'
  | 'project_execution';

export type PermissionState = 'allowed' | 'ask' | 'denied' | 'workspace_only';

export interface UserPermissionRecord {
  uid: string;
  scopes: Record<PermissionScope, PermissionState>;
  selectedFolders: string[];
  updatedAt: string;
}

export interface PermissionScopeMeta {
  scope: PermissionScope;
  label: string;
  description: string;
  risk: 'low' | 'medium' | 'high';
  defaultState: PermissionState;
}

export const PERMISSION_SCOPE_CATALOG: PermissionScopeMeta[] = [
  {
    scope: 'project_files',
    label: 'Project Files Access',
    description: 'Read files and inspect directory trees inside your isolated project workspace.',
    risk: 'low',
    defaultState: 'workspace_only',
  },
  {
    scope: 'selected_folders',
    label: 'Selected Folders Scope',
    description: 'Restrict file actions specifically to user-approved folder paths within the workspace.',
    risk: 'low',
    defaultState: 'workspace_only',
  },
  {
    scope: 'file_creation',
    label: 'File Creation',
    description: 'Create new source files, directories, and configuration manifests inside workspace.',
    risk: 'medium',
    defaultState: 'ask',
  },
  {
    scope: 'file_modification',
    label: 'File Modification',
    description: 'Edit existing workspace files (all edits automatically record undo diff snapshots).',
    risk: 'medium',
    defaultState: 'ask',
  },
  {
    scope: 'file_deletion',
    label: 'File Deletion',
    description: 'Delete files or folders from the project workspace.',
    risk: 'high',
    defaultState: 'ask',
  },
  {
    scope: 'terminal_access',
    label: 'Terminal & Command Runner',
    description: 'Run allowlisted non-destructive developer commands inside the isolated sandbox.',
    risk: 'high',
    defaultState: 'ask',
  },
  {
    scope: 'package_installation',
    label: 'Package Installation',
    description: 'Install or remove project dependencies via verified package managers.',
    risk: 'high',
    defaultState: 'ask',
  },
  {
    scope: 'git_operations',
    label: 'Git Operations',
    description: 'Check git status/diff/log or clone approved public repositories into workspace.',
    risk: 'medium',
    defaultState: 'ask',
  },
  {
    scope: 'network_access',
    label: 'Network & Web Research',
    description: 'Perform SSRF-checked public web searches and fetch documentation URLs.',
    risk: 'medium',
    defaultState: 'allowed',
  },
  {
    scope: 'browser_access',
    label: 'Web Page Reader',
    description: 'Open and extract clean readable text from public webpages.',
    risk: 'low',
    defaultState: 'allowed',
  },
  {
    scope: 'external_apis',
    label: 'External AI & Media APIs',
    description: 'Call connected AI providers, weather, news, YouTube, and external service endpoints.',
    risk: 'medium',
    defaultState: 'allowed',
  },
  {
    scope: 'build_tools',
    label: 'Build & Test Tools',
    description: 'Run project build, lint, typecheck, and test verification scripts.',
    risk: 'medium',
    defaultState: 'ask',
  },
  {
    scope: 'background_tasks',
    label: 'Background Autonomous Tasks',
    description: 'Execute multi-step workspace agent workflows with live activity logs.',
    risk: 'medium',
    defaultState: 'ask',
  },
  {
    scope: 'notifications',
    label: 'Task Progress Notifications',
    description: 'Emit task progress, approval requests, and completion notices in UI.',
    risk: 'low',
    defaultState: 'allowed',
  },
  {
    scope: 'project_execution',
    label: 'Sandboxed Code Execution',
    description: 'Execute isolated JavaScript snippets in resource-capped Worker sandboxes.',
    risk: 'high',
    defaultState: 'ask',
  },
];

const VALID_SCOPES = new Set<PermissionScope>(PERMISSION_SCOPE_CATALOG.map((m) => m.scope));
const VALID_STATES = new Set<PermissionState>(['allowed', 'ask', 'denied', 'workspace_only']);

const DATA_DIR = path.join(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const PERMS_FILE = path.join(DATA_DIR, 'user_permissions.json');

const permCache = new Map<string, UserPermissionRecord>();

function loadPermissionsStore(): void {
  try {
    if (fs.existsSync(PERMS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PERMS_FILE, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        for (const [uid, rec] of Object.entries(parsed)) {
          if (rec && typeof rec === 'object') {
            permCache.set(uid, normalizeRecord(uid, rec as Partial<UserPermissionRecord>));
          }
        }
      }
    }
  } catch (err) {
    console.warn('[PermissionService] Failed to load permission store:', err);
  }
}

function savePermissionsStore(): void {
  try {
    const out: Record<string, UserPermissionRecord> = {};
    for (const [uid, rec] of permCache.entries()) {
      out[uid] = rec;
    }
    const tmp = `${PERMS_FILE}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf-8');
    fs.renameSync(tmp, PERMS_FILE);
  } catch (err) {
    console.warn('[PermissionService] Failed to persist permission store:', err);
  }
}

function buildDefaultScopes(): Record<PermissionScope, PermissionState> {
  const scopes = {} as Record<PermissionScope, PermissionState>;
  for (const item of PERMISSION_SCOPE_CATALOG) {
    scopes[item.scope] = item.defaultState;
  }
  return scopes;
}

function normalizeSelectedFolders(folders?: unknown): string[] {
  if (!Array.isArray(folders)) return [];
  const cleaned: string[] = [];
  for (const item of folders) {
    if (typeof item !== 'string') continue;
    const norm = item.trim().replace(/^\/+|\/+$/g, '').replace(/\\/g, '/');
    if (!norm || norm.includes('..') || norm.includes('\0') || norm.length > 160) continue;
    if (!cleaned.includes(norm)) cleaned.push(norm);
    if (cleaned.length >= 25) break;
  }
  return cleaned;
}

function normalizeRecord(uid: string, raw?: Partial<UserPermissionRecord>): UserPermissionRecord {
  const scopes = buildDefaultScopes();
  if (raw?.scopes && typeof raw.scopes === 'object') {
    for (const [k, v] of Object.entries(raw.scopes)) {
      if (VALID_SCOPES.has(k as PermissionScope) && VALID_STATES.has(v as PermissionState)) {
        scopes[k as PermissionScope] = v as PermissionState;
      }
    }
  }
  return {
    uid,
    scopes,
    selectedFolders: normalizeSelectedFolders(raw?.selectedFolders),
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

loadPermissionsStore();

export function getUserPermissions(uid: string): UserPermissionRecord {
  const safeUid = (uid || 'anonymous').trim() || 'anonymous';
  let existing = permCache.get(safeUid);
  if (!existing) {
    existing = normalizeRecord(safeUid);
    permCache.set(safeUid, existing);
  }
  return {
    uid: existing.uid,
    scopes: { ...existing.scopes },
    selectedFolders: [...existing.selectedFolders],
    updatedAt: existing.updatedAt,
  };
}

export function updateUserPermissions(
  uid: string,
  patch: {
    scopes?: Partial<Record<PermissionScope, PermissionState>>;
    selectedFolders?: string[];
  }
): UserPermissionRecord {
  const current = getUserPermissions(uid);
  if (patch.scopes && typeof patch.scopes === 'object') {
    for (const [k, v] of Object.entries(patch.scopes)) {
      if (VALID_SCOPES.has(k as PermissionScope) && VALID_STATES.has(v as PermissionState)) {
        current.scopes[k as PermissionScope] = v as PermissionState;
      }
    }
  }
  if (Array.isArray(patch.selectedFolders)) {
    current.selectedFolders = normalizeSelectedFolders(patch.selectedFolders);
  }
  current.updatedAt = new Date().toISOString();
  permCache.set(current.uid, current);
  savePermissionsStore();
  return getUserPermissions(current.uid);
}

export function revokeAllUserPermissions(uid: string): UserPermissionRecord {
  const current = getUserPermissions(uid);
  for (const item of PERMISSION_SCOPE_CATALOG) {
    current.scopes[item.scope] = 'denied';
  }
  current.selectedFolders = [];
  current.updatedAt = new Date().toISOString();
  permCache.set(current.uid, current);
  savePermissionsStore();
  return getUserPermissions(current.uid);
}

export function deleteUserPermissions(uid: string): void {
  const safeUid = (uid || '').trim();
  if (!safeUid) return;
  permCache.delete(safeUid);
  savePermissionsStore();
}

export interface PermissionCheckResult {
  allowed: boolean;
  requiresApproval: boolean;
  state: PermissionState;
  reason?: string;
}

export function checkUserPermission(
  uid: string,
  scope: PermissionScope,
  context?: { relativePath?: string; approved?: boolean }
): PermissionCheckResult {
  const rec = getUserPermissions(uid);
  const state = rec.scopes[scope] || 'ask';

  if (state === 'denied') {
    return {
      allowed: false,
      requiresApproval: false,
      state,
      reason: `Permission "${scope}" is currently set to Denied in your Permission Center.`,
    };
  }

  // Selected folders enforcement if configured and relevant
  if (
    context?.relativePath &&
    (scope === 'project_files' ||
      scope === 'file_creation' ||
      scope === 'file_modification' ||
      scope === 'file_deletion') &&
    rec.selectedFolders.length > 0 &&
    rec.scopes.selected_folders === 'workspace_only'
  ) {
    const cleanRel = context.relativePath.replace(/^\/+|\/+$/g, '').replace(/\\/g, '/');
    const inSelectedFolder = rec.selectedFolders.some(
      (folder) => cleanRel === folder || cleanRel.startsWith(`${folder}/`)
    );
    if (!inSelectedFolder) {
      return {
        allowed: false,
        requiresApproval: true,
        state: 'workspace_only',
        reason: `Path "${cleanRel}" is outside your Selected Folders scope (${rec.selectedFolders.join(', ')}).`,
      };
    }
  }

  if (state === 'ask' && context?.approved !== true) {
    return {
      allowed: false,
      requiresApproval: true,
      state,
      reason: `Action "${scope}" requires your explicit approval.`,
    };
  }

  return {
    allowed: true,
    requiresApproval: false,
    state,
  };
}
