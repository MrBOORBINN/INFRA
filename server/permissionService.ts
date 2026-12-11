import fs from 'fs';
import path from 'path';
import crypto from 'node:crypto';
import { workspaceDb, AuthorizationHistoryEntity } from './core/workspaceSchema';

export type CanonicalPermissionLevel =
  | 'read'
  | 'write'
  | 'file'
  | 'external_account'
  | 'tool_execution'
  | 'project_modification'
  | 'administrative';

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
  const changedScopes: string[] = [];
  if (patch.scopes && typeof patch.scopes === 'object') {
    for (const [k, v] of Object.entries(patch.scopes)) {
      if (VALID_SCOPES.has(k as PermissionScope) && VALID_STATES.has(v as PermissionState)) {
        current.scopes[k as PermissionScope] = v as PermissionState;
        changedScopes.push(`${k}=${v}`);
      }
    }
  }
  if (Array.isArray(patch.selectedFolders)) {
    current.selectedFolders = normalizeSelectedFolders(patch.selectedFolders);
  }
  current.updatedAt = new Date().toISOString();
  permCache.set(current.uid, current);
  savePermissionsStore();
  if (changedScopes.length > 0 || Array.isArray(patch.selectedFolders)) {
    recordAuthorizationHistory({
      uid: current.uid,
      action: 'permissions.update',
      targetType: 'permission',
      targetId: changedScopes.join(',') || 'selected_folders',
      decision: 'granted',
      details: `Updated scopes: ${changedScopes.join(', ') || 'selected_folders'}`,
    });
  }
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
  ttlGrantStore.delete(current.uid);
  recordAuthorizationHistory({
    uid: current.uid,
    action: 'permissions.revoke_all',
    targetType: 'permission',
    targetId: '*',
    canonicalLevel: 'administrative',
    decision: 'revoked',
    details: 'All user permission scopes revoked to denied.',
  });
  return getUserPermissions(current.uid);
}

export function deleteUserPermissions(uid: string): void {
  const safeUid = (uid || '').trim();
  if (!safeUid) return;
  permCache.delete(safeUid);
  ttlGrantStore.delete(safeUid);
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

export type OperationRiskTier =
  | 'read_only'
  | 'reversible_edit'
  | 'external_network'
  | 'destructive';

export const SCOPE_RISK_TIER_MAP: Record<PermissionScope, OperationRiskTier> = {
  project_files: 'read_only',
  selected_folders: 'read_only',
  notifications: 'read_only',
  file_creation: 'reversible_edit',
  file_modification: 'reversible_edit',
  git_operations: 'reversible_edit',
  build_tools: 'reversible_edit',
  background_tasks: 'reversible_edit',
  network_access: 'external_network',
  browser_access: 'external_network',
  external_apis: 'external_network',
  package_installation: 'external_network',
  terminal_access: 'destructive',
  file_deletion: 'destructive',
  project_execution: 'destructive',
};

interface TtlPermissionGrant {
  grantId: string;
  uid: string;
  scope: PermissionScope;
  workspaceId?: string;
  expiresAt: number;
  grantedAt: string;
}

export interface PermissionAuditEntry {
  id: string;
  uid: string;
  scope: PermissionScope;
  riskTier: OperationRiskTier;
  decision: 'allowed' | 'requires_approval' | 'denied';
  reason?: string;
  grantUsed?: string;
  timestamp: string;
}

const ttlGrantStore = new Map<string, TtlPermissionGrant[]>();
const PERM_AUDIT_FILE = path.join(DATA_DIR, 'permission_audit.json');
let permAuditLog: PermissionAuditEntry[] = [];

try {
  if (fs.existsSync(PERM_AUDIT_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(PERM_AUDIT_FILE, 'utf-8'));
    if (Array.isArray(parsed)) permAuditLog = parsed.slice(-500);
  }
} catch {}

function recordPermissionAudit(entry: Omit<PermissionAuditEntry, 'id' | 'timestamp'>): void {
  const full: PermissionAuditEntry = {
    ...entry,
    id: `paud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
  };
  permAuditLog.push(full);
  if (permAuditLog.length > 500) permAuditLog = permAuditLog.slice(-500);
  try {
    const tmp = `${PERM_AUDIT_FILE}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(permAuditLog, null, 2), 'utf-8');
    fs.renameSync(tmp, PERM_AUDIT_FILE);
  } catch {}
}

export function grantTemporaryPermission(params: {
  uid: string;
  scope: PermissionScope;
  ttlMs?: number;
  workspaceId?: string;
}): TtlPermissionGrant {
  const ttl = Math.min(24 * 60 * 60 * 1000, Math.max(5_000, params.ttlMs ?? 15 * 60 * 1000));
  const grant: TtlPermissionGrant = {
    grantId: `grant_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    uid: params.uid,
    scope: params.scope,
    workspaceId: params.workspaceId,
    grantedAt: new Date().toISOString(),
    expiresAt: Date.now() + ttl,
  };
  const existing = (ttlGrantStore.get(params.uid) || []).filter((g) => g.expiresAt > Date.now());
  existing.push(grant);
  ttlGrantStore.set(params.uid, existing);
  recordPermissionAudit({
    uid: params.uid,
    scope: params.scope,
    riskTier: SCOPE_RISK_TIER_MAP[params.scope],
    decision: 'allowed',
    reason: `Temporary TTL grant issued (${Math.round(ttl / 1000)}s).`,
    grantUsed: grant.grantId,
  });
  return grant;
}

export function checkOperationPermission(
  uid: string,
  scope: PermissionScope,
  context?: { relativePath?: string; approved?: boolean; workspaceId?: string }
): PermissionCheckResult & { riskTier: OperationRiskTier; grantId?: string } {
  const riskTier = SCOPE_RISK_TIER_MAP[scope] || 'destructive';
  const rec = getUserPermissions(uid);
  if (rec.scopes[scope] === 'denied') {
    recordPermissionAudit({ uid, scope, riskTier, decision: 'denied', reason: 'Explicitly denied' });
    return {
      allowed: false,
      requiresApproval: false,
      state: 'denied',
      riskTier,
      reason: `Permission "${scope}" is currently set to Denied in your Permission Center.`,
    };
  }

  // Check valid active TTL grant if not already approved inline
  const now = Date.now();
  const activeGrant = (ttlGrantStore.get(uid) || []).find(
    (g) =>
      g.scope === scope &&
      g.expiresAt > now &&
      (!g.workspaceId || !context?.workspaceId || g.workspaceId === context.workspaceId)
  );

  const check = checkUserPermission(uid, scope, {
    relativePath: context?.relativePath,
    approved: context?.approved || Boolean(activeGrant),
  });

  recordPermissionAudit({
    uid,
    scope,
    riskTier,
    decision: check.allowed ? 'allowed' : check.requiresApproval ? 'requires_approval' : 'denied',
    reason: check.reason,
    grantUsed: activeGrant?.grantId,
  });

  return {
    ...check,
    riskTier,
    grantId: activeGrant?.grantId,
  };
}

export function getPermissionAuditLog(uid: string, limit = 50): PermissionAuditEntry[] {
  return permAuditLog.filter((e) => e.uid === uid).slice(-Math.min(200, Math.max(1, limit))).reverse();
}

export const SCOPE_TO_CANONICAL_LEVEL: Record<PermissionScope, CanonicalPermissionLevel> = {
  project_files: 'read',
  selected_folders: 'file',
  notifications: 'read',
  file_creation: 'write',
  file_modification: 'write',
  file_deletion: 'project_modification',
  terminal_access: 'tool_execution',
  package_installation: 'project_modification',
  git_operations: 'project_modification',
  network_access: 'external_account',
  browser_access: 'read',
  external_apis: 'external_account',
  build_tools: 'tool_execution',
  background_tasks: 'tool_execution',
  project_execution: 'tool_execution',
};

export const CANONICAL_LEVEL_SCOPES: Record<CanonicalPermissionLevel, PermissionScope[]> = {
  read: ['project_files', 'browser_access', 'notifications'],
  write: ['file_creation', 'file_modification'],
  file: ['project_files', 'selected_folders', 'file_creation', 'file_modification', 'file_deletion'],
  external_account: ['network_access', 'external_apis'],
  tool_execution: ['terminal_access', 'build_tools', 'background_tasks', 'project_execution'],
  project_modification: ['file_deletion', 'package_installation', 'git_operations'],
  administrative: ['terminal_access', 'package_installation', 'file_deletion'],
};

export function recordAuthorizationHistory(input: {
  uid: string;
  action: string;
  targetType: AuthorizationHistoryEntity['targetType'];
  targetId: string;
  canonicalLevel?: CanonicalPermissionLevel | string;
  decision: AuthorizationHistoryEntity['decision'];
  details?: string;
}): AuthorizationHistoryEntity {
  const id = `authz_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const entry: AuthorizationHistoryEntity = {
    id,
    uid: input.uid,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    canonicalLevel: input.canonicalLevel,
    decision: input.decision,
    details: input.details?.slice(0, 600),
    timestamp: new Date().toISOString(),
  };
  try {
    workspaceDb.authorizationHistory.set(id, entry);
  } catch {}
  return entry;
}

export function getUserAuthorizationHistory(uid: string, limit = 50): AuthorizationHistoryEntity[] {
  return workspaceDb
    .listByUser(workspaceDb.authorizationHistory, uid, Math.min(200, Math.max(1, limit)))
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
}

export function checkCanonicalPermission(
  uid: string,
  level: CanonicalPermissionLevel,
  context?: { relativePath?: string; approved?: boolean; workspaceId?: string; targetId?: string }
): PermissionCheckResult & { level: CanonicalPermissionLevel; deniedScopes: PermissionScope[] } {
  const scopes = CANONICAL_LEVEL_SCOPES[level] || ['project_files'];
  const rec = getUserPermissions(uid);
  const deniedScopes: PermissionScope[] = [];
  let requiresApproval = false;

  for (const s of scopes) {
    const res = checkUserPermission(uid, s, context);
    if (!res.allowed) {
      if (!res.requiresApproval || rec.scopes[s] === 'denied') {
        deniedScopes.push(s);
      } else {
        requiresApproval = true;
      }
    }
  }

  if (deniedScopes.length > 0) {
    return {
      allowed: false,
      requiresApproval: false,
      state: 'denied',
      level,
      deniedScopes,
      reason: `Canonical permission level "${level}" blocked by denied scopes: ${deniedScopes.join(', ')}.`,
    };
  }

  if (requiresApproval && !context?.approved) {
    return {
      allowed: false,
      requiresApproval: true,
      state: 'ask',
      level,
      deniedScopes,
      reason: `Canonical permission level "${level}" requires explicit confirmation.`,
    };
  }

  return {
    allowed: true,
    requiresApproval: false,
    state: 'allowed',
    level,
    deniedScopes,
  };
}

interface PendingConfirmationToken {
  token: string;
  uid: string;
  action: string;
  targetId: string;
  expiresAt: number;
}
const confirmationTokens = new Map<string, PendingConfirmationToken>();

export function createSensitiveConfirmationToken(params: {
  uid: string;
  action: string;
  targetId: string;
  ttlMs?: number;
}): { token: string; expiresAt: number } {
  const token = `cfm_${crypto.randomBytes(16).toString('hex')}`;
  const expiresAt = Date.now() + Math.min(15 * 60 * 1000, Math.max(10_000, params.ttlMs ?? 5 * 60 * 1000));
  confirmationTokens.set(token, {
    token,
    uid: params.uid,
    action: params.action,
    targetId: params.targetId,
    expiresAt,
  });
  if (confirmationTokens.size > 500) {
    const oldest = confirmationTokens.keys().next().value;
    if (oldest) confirmationTokens.delete(oldest);
  }
  return { token, expiresAt };
}

export function verifyAndConsumeConfirmationToken(params: {
  uid: string;
  token?: string;
  action: string;
  targetId: string;
}): { valid: boolean; reason?: string } {
  if (!params.token || typeof params.token !== 'string') {
    return { valid: false, reason: 'Confirmation token is required for sensitive operation.' };
  }
  const entry = confirmationTokens.get(params.token.trim());
  if (!entry) {
    return { valid: false, reason: 'Invalid or already consumed confirmation token.' };
  }
  if (entry.uid !== params.uid || entry.action !== params.action || entry.targetId !== params.targetId) {
    return { valid: false, reason: 'Confirmation token scope mismatch.' };
  }
  if (Date.now() > entry.expiresAt) {
    confirmationTokens.delete(entry.token);
    return { valid: false, reason: 'Confirmation token expired.' };
  }
  confirmationTokens.delete(entry.token);
  recordAuthorizationHistory({
    uid: params.uid,
    action: params.action,
    targetType: 'sensitive_operation',
    targetId: params.targetId,
    canonicalLevel: 'administrative',
    decision: 'confirmed',
    details: `Single-use confirmation token verified for "${params.action}".`,
  });
  return { valid: true };
}


