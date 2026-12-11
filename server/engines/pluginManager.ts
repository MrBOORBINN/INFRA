import crypto from 'node:crypto';
import {
  PluginConnectionEntity,
  PluginInstallationEntity,
  PluginPermissionEntity,
  PluginRegistryEntity,
  workspaceDb,
} from '../core/workspaceSchema';
import { infraEventBus } from '../core/eventBus';
import { executeInfraPlugin, INFRA_PLUGIN_REGISTRY, InfraPluginId } from '../infraPlugins';
import {
  executeIntegrationQuery,
  INTEGRATION_CATALOG,
  IntegrationId,
  refreshIntegrationToken,
  testIntegrationConnection,
} from '../integrationsHub';
import {
  CanonicalPermissionLevel,
  checkCanonicalPermission,
  recordAuthorizationHistory,
} from '../permissionService';
import { redactSecrets, sanitizeUntrustedContext } from '../safetyEngine';
import { isPrivateOrBlockedHostname } from '../webResearch';
import {
  decryptVaultSecret,
  encryptVaultSecret,
  invokeMcpTool,
  listUserMcpServers,
  validateJsonSchemaArgs,
} from './mcpEngine';

export type PluginAuthMethod = 'none' | 'api_key' | 'oauth2' | 'google_workspace' | 'mcp' | 'custom';
export type PluginLifecycleState =
  | 'DISCOVERED'
  | 'VALIDATED'
  | 'INSTALLED'
  | 'AUTHORIZED'
  | 'CONNECTED'
  | 'INITIALIZED'
  | 'DISABLED'
  | 'ERROR'
  | 'DISCONNECTED';

export interface PluginOperationSpec {
  name: string;
  description: string;
  endpointPath?: string;
  method?: 'GET' | 'POST';
  readOnly?: boolean;
  inputSchema?: Record<string, any>;
}

export interface UniversalPluginManifest {
  pluginId: string;
  name: string;
  version: string;
  description: string;
  source: 'builtin' | 'oauth' | 'custom' | 'mcp';
  authMethod: PluginAuthMethod;
  permissions: CanonicalPermissionLevel[];
  baseUrl?: string;
  headerName?: string;
  operations: PluginOperationSpec[];
  sandboxRestricted?: boolean;
}

const VALID_CANONICAL_LEVELS = new Set<CanonicalPermissionLevel>([
  'read',
  'write',
  'file',
  'external_account',
  'tool_execution',
  'project_modification',
  'administrative',
]);
const VALID_AUTH_METHODS = new Set<PluginAuthMethod>([
  'none',
  'api_key',
  'oauth2',
  'google_workspace',
  'mcp',
  'custom',
]);
const FORBIDDEN_CODE_KEYS = new Set([
  'code',
  'script',
  'eval',
  'handler',
  'handlerCode',
  'execCommand',
  'shellCommand',
  '__proto__',
  'constructor',
]);

function pluginInstallKey(uid: string, pluginId: string): string {
  return `pins_${uid.replace(/[^a-zA-Z0-9_-]/g, '_')}_${pluginId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

function pluginConnKey(uid: string, pluginId: string): string {
  return `pcon_${uid.replace(/[^a-zA-Z0-9_-]/g, '_')}_${pluginId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

function pluginPermKey(uid: string, pluginId: string): string {
  return `pprm_${uid.replace(/[^a-zA-Z0-9_-]/g, '_')}_${pluginId.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
}

export function validatePluginManifest(
  manifest: any,
  options?: { allowLocalhostForTest?: boolean }
): { valid: boolean; errors: string[]; normalized?: UniversalPluginManifest } {
  const errors: string[] = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { valid: false, errors: ['Manifest must be a non-null JSON object.'] };
  }

  for (const key of Object.keys(manifest)) {
    if (FORBIDDEN_CODE_KEYS.has(key) || typeof (manifest as any)[key] === 'function') {
      errors.push(`Executable or unsafe manifest field "${key}" is forbidden.`);
    }
  }

  const pluginId = typeof manifest.pluginId === 'string' ? manifest.pluginId.trim() : '';
  if (!/^[a-z0-9][a-z0-9_-]{1,62}$/.test(pluginId)) {
    errors.push('pluginId must be 2-63 lowercase alphanumeric, hyphen, or underscore characters.');
  }

  const name = typeof manifest.name === 'string' ? manifest.name.trim() : '';
  if (name.length < 2 || name.length > 80) {
    errors.push('name must be between 2 and 80 characters.');
  }

  const version = typeof manifest.version === 'string' ? manifest.version.trim() : '';
  if (!/^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i.test(version)) {
    errors.push('version must follow semantic versioning (e.g. 1.0.0).');
  }

  const authMethod = manifest.authMethod as PluginAuthMethod;
  if (!VALID_AUTH_METHODS.has(authMethod)) {
    errors.push(`Unsupported authMethod "${String(manifest.authMethod)}".`);
  }

  const source = (manifest.source || 'custom') as UniversalPluginManifest['source'];
  if (!['builtin', 'oauth', 'custom', 'mcp'].includes(source)) {
    errors.push(`Unsupported plugin source "${String(manifest.source)}".`);
  }

  const rawPerms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  const permissions: CanonicalPermissionLevel[] = [];
  for (const p of rawPerms) {
    if (!VALID_CANONICAL_LEVELS.has(p)) {
      errors.push(`Invalid canonical permission level "${String(p)}".`);
    } else if (!permissions.includes(p)) {
      permissions.push(p);
    }
  }

  if (manifest.baseUrl !== undefined && manifest.baseUrl !== '') {
    try {
      const parsedUrl = new URL(String(manifest.baseUrl));
      const host = parsedUrl.hostname.toLowerCase();
      const allowLocal =
        Boolean(options?.allowLocalhostForTest) &&
        (host === '127.0.0.1' || host === 'localhost' || host === '::1');
      if (!['https:', 'http:'].includes(parsedUrl.protocol)) {
        errors.push('Plugin baseUrl must use https://.');
      } else if (!allowLocal && parsedUrl.protocol !== 'https:') {
        errors.push('External plugin baseUrl must use HTTPS.');
      } else if (!allowLocal && isPrivateOrBlockedHostname(host)) {
        errors.push(`Plugin baseUrl host "${host}" is blocked by SSRF policy.`);
      }
    } catch {
      errors.push('Invalid plugin baseUrl.');
    }
  }

  const rawOps = Array.isArray(manifest.operations) ? manifest.operations : [];
  if (source === 'custom' && rawOps.length === 0) {
    errors.push('Custom plugins must declare at least one operation.');
  }
  const operations: PluginOperationSpec[] = [];
  for (const op of rawOps) {
    if (!op || typeof op !== 'object' || typeof op.name !== 'string' || !/^[a-z0-9_.:-]{1,64}$/i.test(op.name.trim())) {
      errors.push(`Invalid operation name "${String(op?.name)}".`);
      continue;
    }
    for (const k of Object.keys(op)) {
      if (FORBIDDEN_CODE_KEYS.has(k) || typeof op[k] === 'function') {
        errors.push(`Executable field "${k}" inside operation "${op.name}" is forbidden.`);
      }
    }
    operations.push({
      name: op.name.trim(),
      description: String(op.description || '').slice(0, 300),
      endpointPath: typeof op.endpointPath === 'string' ? op.endpointPath.trim() : undefined,
      method: op.method === 'POST' ? 'POST' : 'GET',
      readOnly: op.readOnly !== false,
      inputSchema: op.inputSchema && typeof op.inputSchema === 'object' ? op.inputSchema : undefined,
    });
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    normalized: {
      pluginId,
      name,
      version,
      description: String(manifest.description || '').slice(0, 400),
      source,
      authMethod,
      permissions,
      baseUrl: manifest.baseUrl ? String(manifest.baseUrl).trim() : undefined,
      headerName: typeof manifest.headerName === 'string' ? manifest.headerName.trim().slice(0, 60) : undefined,
      operations,
      sandboxRestricted: manifest.sandboxRestricted !== false,
    },
  };
}

function syncBuiltInRegistryCatalog(): UniversalPluginManifest[] {
  const catalog: UniversalPluginManifest[] = [];
  const now = new Date().toISOString();

  for (const builtin of INFRA_PLUGIN_REGISTRY) {
    const permissions: CanonicalPermissionLevel[] =
      builtin.id === 'safe_code_runner'
        ? ['tool_execution']
        : builtin.category === 'search' || builtin.category === 'media'
        ? ['external_account', 'read']
        : ['read'];

    const manifest: UniversalPluginManifest = {
      pluginId: builtin.id,
      name: builtin.name,
      version: builtin.version,
      description: builtin.description,
      source: 'builtin',
      authMethod: 'none',
      permissions,
      operations: [{ name: 'run', description: builtin.description, readOnly: builtin.id !== 'safe_code_runner' }],
      sandboxRestricted: true,
    };
    catalog.push(manifest);
    workspaceDb.pluginRegistry.set(`preg_${builtin.id}`, {
      id: `preg_${builtin.id}`,
      pluginId: builtin.id,
      name: builtin.name,
      version: builtin.version,
      source: 'builtin',
      authMethod: 'none',
      manifest,
      status: 'active',
      updatedAt: now,
    });
  }

  for (const oauth of INTEGRATION_CATALOG) {
    const manifest: UniversalPluginManifest = {
      pluginId: oauth.id,
      name: oauth.name,
      version: '1.0.0',
      description: oauth.description,
      source: 'oauth',
      authMethod: oauth.authType === 'google_workspace' ? 'google_workspace' : 'oauth2',
      permissions: ['external_account', 'read'],
      operations: [{ name: 'query', description: oauth.defaultActionLabel, readOnly: true }],
      sandboxRestricted: true,
    };
    catalog.push(manifest);
    workspaceDb.pluginRegistry.set(`preg_${oauth.id}`, {
      id: `preg_${oauth.id}`,
      pluginId: oauth.id,
      name: oauth.name,
      version: '1.0.0',
      source: 'oauth',
      authMethod: manifest.authMethod,
      manifest,
      status: 'active',
      updatedAt: now,
    });
  }

  return catalog;
}

export function discoverPlugins(uid: string): Array<{
  manifest: UniversalPluginManifest;
  installation?: PluginInstallationEntity;
  connected: boolean;
}> {
  const baseCatalog = syncBuiltInRegistryCatalog();
  const byPluginId = new Map<string, UniversalPluginManifest>();
  for (const item of baseCatalog) {
    byPluginId.set(item.pluginId, item);
  }

  // Add user custom registered manifests
  for (const id of workspaceDb.pluginRegistry.listIds()) {
    const rec = workspaceDb.pluginRegistry.get(id);
    if (rec && rec.uid === uid && rec.manifest) {
      byPluginId.set(rec.pluginId, rec.manifest as UniversalPluginManifest);
    }
  }

  // Add connected MCP servers dynamically as discoverable MCP plugins
  for (const mcp of listUserMcpServers(uid)) {
    const mcpPluginId = `mcp_${mcp.serverId}`;
    byPluginId.set(mcpPluginId, {
      pluginId: mcpPluginId,
      name: `MCP: ${mcp.name}`,
      version: mcp.serverInfo?.version || '1.0.0',
      description: `Connected MCP server (${mcp.tools.length} tools)`,
      source: 'mcp',
      authMethod: 'mcp',
      permissions: ['external_account', 'tool_execution'],
      operations: mcp.tools.map((t) => ({
        name: t.name,
        description: t.description,
        readOnly: true,
        inputSchema: t.inputSchema,
      })),
      sandboxRestricted: true,
    });
  }

  return Array.from(byPluginId.values()).map((manifest) => {
    const install = workspaceDb.pluginInstallations.get(pluginInstallKey(uid, manifest.pluginId));
    const conn = workspaceDb.pluginConnections.get(pluginConnKey(uid, manifest.pluginId));
    return {
      manifest,
      installation: install,
      connected: Boolean(conn?.connected || manifest.authMethod === 'none' || manifest.source === 'mcp'),
    };
  });
}

export function installPlugin(
  uid: string,
  rawManifest: any,
  opts?: { approvePermissions?: boolean; allowLocalhostForTest?: boolean }
): { ok: true; installation: PluginInstallationEntity; manifest: UniversalPluginManifest } | { ok: false; errors: string[] } {
  const validation = validatePluginManifest(rawManifest, {
    allowLocalhostForTest: opts?.allowLocalhostForTest,
  });
  if (!validation.valid || !validation.normalized) {
    return { ok: false, errors: validation.errors };
  }
  const manifest = validation.normalized;

  // Enforce canonical permission safety check for requested levels
  for (const level of manifest.permissions) {
    const check = checkCanonicalPermission(uid, level, {
      approved: opts?.approvePermissions,
      targetId: manifest.pluginId,
    });
    if (!check.allowed && check.state === 'denied') {
      return {
        ok: false,
        errors: [check.reason || `Canonical permission "${level}" denied.`],
      };
    }
  }

  const now = new Date().toISOString();
  const regId = `preg_${uid.replace(/[^a-zA-Z0-9_-]/g, '_')}_${manifest.pluginId}`;
  const regEntity: PluginRegistryEntity = {
    id: regId,
    uid,
    pluginId: manifest.pluginId,
    name: manifest.name,
    version: manifest.version,
    source: manifest.source,
    authMethod: manifest.authMethod,
    manifest,
    status: 'installed',
    updatedAt: now,
  };
  workspaceDb.pluginRegistry.set(regId, regEntity);

  const instId = pluginInstallKey(uid, manifest.pluginId);
  const existing = workspaceDb.pluginInstallations.get(instId);
  const installation: PluginInstallationEntity = {
    id: instId,
    uid,
    pluginId: manifest.pluginId,
    version: manifest.version,
    state: manifest.authMethod === 'none' ? 'AUTHORIZED' : 'INSTALLED',
    installedAt: existing?.installedAt || now,
    updatedAt: now,
    healthStatus: 'healthy',
    lastHealthCheckAt: now,
  };
  workspaceDb.pluginInstallations.set(instId, installation);

  const permEntity: PluginPermissionEntity = {
    id: pluginPermKey(uid, manifest.pluginId),
    uid,
    pluginId: manifest.pluginId,
    canonicalLevels: [...manifest.permissions],
    scopes: [],
    granted: opts?.approvePermissions !== false,
    updatedAt: now,
  };
  workspaceDb.pluginPermissions.set(permEntity.id, permEntity);

  recordAuthorizationHistory({
    uid,
    action: 'plugin.install',
    targetType: 'plugin',
    targetId: manifest.pluginId,
    canonicalLevel: manifest.permissions.join(',') || 'read',
    decision: 'granted',
    details: `Installed plugin "${manifest.name}" v${manifest.version} (${manifest.source}).`,
  });

  return { ok: true, installation, manifest };
}

export function authorizePlugin(
  uid: string,
  pluginId: string,
  credentials?: { apiKey?: string; accessToken?: string; metadata?: Record<string, any> }
): { ok: true; connection: PluginConnectionEntity; installation: PluginInstallationEntity } | { ok: false; error: string } {
  const instId = pluginInstallKey(uid, pluginId);
  const installation = workspaceDb.pluginInstallations.get(instId);
  if (!installation || installation.uid !== uid) {
    return { ok: false, error: `Plugin "${pluginId}" is not installed for user.` };
  }

  const reg =
    workspaceDb.pluginRegistry.get(`preg_${uid.replace(/[^a-zA-Z0-9_-]/g, '_')}_${pluginId}`) ||
    workspaceDb.pluginRegistry.get(`preg_${pluginId}`);
  const authMethod = reg?.authMethod || 'api_key';

  const secret = credentials?.apiKey?.trim() || credentials?.accessToken?.trim();
  if ((authMethod === 'api_key' || authMethod === 'oauth2') && !secret) {
    return { ok: false, error: `Credentials are required to authorize "${pluginId}" (${authMethod}).` };
  }

  const now = new Date().toISOString();
  const connId = pluginConnKey(uid, pluginId);
  const connection: PluginConnectionEntity = {
    id: connId,
    uid,
    pluginId,
    authMethod,
    encryptedCredentials: secret ? encryptVaultSecret(secret) : undefined,
    metadata: credentials?.metadata,
    connected: true,
    connectedAt: now,
    updatedAt: now,
  };
  workspaceDb.pluginConnections.set(connId, connection);

  const updatedInst: PluginInstallationEntity = {
    ...installation,
    state: 'CONNECTED',
    updatedAt: now,
  };
  workspaceDb.pluginInstallations.set(instId, updatedInst);

  recordAuthorizationHistory({
    uid,
    action: 'plugin.authorize',
    targetType: 'plugin',
    targetId: pluginId,
    canonicalLevel: 'external_account',
    decision: 'granted',
    details: `Authorized plugin "${pluginId}" via ${authMethod}.`,
  });

  return { ok: true, connection, installation: updatedInst };
}

export function initializePlugin(
  uid: string,
  pluginId: string
): { ok: true; installation: PluginInstallationEntity } | { ok: false; error: string } {
  const instId = pluginInstallKey(uid, pluginId);
  const installation = workspaceDb.pluginInstallations.get(instId);
  if (!installation || installation.uid !== uid) {
    return { ok: false, error: `Plugin "${pluginId}" is not installed.` };
  }
  const perm = workspaceDb.pluginPermissions.get(pluginPermKey(uid, pluginId));
  if (!perm || !perm.granted) {
    return { ok: false, error: `Plugin "${pluginId}" permissions are not granted.` };
  }

  const reg =
    workspaceDb.pluginRegistry.get(`preg_${uid.replace(/[^a-zA-Z0-9_-]/g, '_')}_${pluginId}`) ||
    workspaceDb.pluginRegistry.get(`preg_${pluginId}`);
  const conn = workspaceDb.pluginConnections.get(pluginConnKey(uid, pluginId));

  if (reg?.authMethod && reg.authMethod !== 'none' && reg.authMethod !== 'mcp' && !conn?.connected) {
    return { ok: false, error: `Plugin "${pluginId}" requires authorization before initialization.` };
  }

  const now = new Date().toISOString();
  const initialized: PluginInstallationEntity = {
    ...installation,
    state: 'INITIALIZED',
    healthStatus: 'healthy',
    lastHealthCheckAt: now,
    updatedAt: now,
    lastError: undefined,
  };
  workspaceDb.pluginInstallations.set(instId, initialized);
  return { ok: true, installation: initialized };
}

export async function executeUniversalPlugin(params: {
  uid: string;
  pluginId: string;
  operation?: string;
  args?: Record<string, any>;
  approved?: boolean;
  allowLocalhostForTest?: boolean;
}): Promise<{ ok: boolean; pluginId: string; operation: string; data?: any; text?: string; error?: string; durationMs: number }> {
  const start = Date.now();
  const operation = params.operation || 'run';
  const instId = pluginInstallKey(params.uid, params.pluginId);
  const installation = workspaceDb.pluginInstallations.get(instId);

  const reg =
    workspaceDb.pluginRegistry.get(`preg_${params.uid.replace(/[^a-zA-Z0-9_-]/g, '_')}_${params.pluginId}`) ||
    workspaceDb.pluginRegistry.get(`preg_${params.pluginId}`);

  // Support implicit execution of built-in plugins when not explicitly disabled
  if (installation && (installation.state === 'DISABLED' || installation.state === 'DISCONNECTED')) {
    return {
      ok: false,
      pluginId: params.pluginId,
      operation,
      error: `Plugin "${params.pluginId}" is currently ${installation.state}.`,
      durationMs: Date.now() - start,
    };
  }

  if (!reg) {
    // Check if it routes to a user MCP server
    if (params.pluginId.startsWith('mcp_')) {
      const serverId = params.pluginId.slice(4);
      const mcpRes = await invokeMcpTool({
        uid: params.uid,
        serverId,
        toolName: operation,
        args: params.args,
        approved: params.approved,
        allowLocalhostForTest: params.allowLocalhostForTest,
      });
      return {
        ok: mcpRes.ok,
        pluginId: params.pluginId,
        operation,
        data: mcpRes.rawResult,
        text: mcpRes.contentText,
        error: mcpRes.error,
        durationMs: mcpRes.durationMs,
      };
    }
    return {
      ok: false,
      pluginId: params.pluginId,
      operation,
      error: `Plugin "${params.pluginId}" not found.`,
      durationMs: Date.now() - start,
    };
  }

  // Built-in or custom: enforce user permissions
  const permEntity = workspaceDb.pluginPermissions.get(pluginPermKey(params.uid, params.pluginId));
  if (permEntity && !permEntity.granted) {
    return {
      ok: false,
      pluginId: params.pluginId,
      operation,
      error: `Permissions revoked for plugin "${params.pluginId}".`,
      durationMs: Date.now() - start,
    };
  }

  const manifest = reg.manifest as UniversalPluginManifest;
  for (const level of manifest.permissions || []) {
    const chk = checkCanonicalPermission(params.uid, level, {
      approved: params.approved ?? true,
      targetId: params.pluginId,
    });
    if (!chk.allowed) {
      return {
        ok: false,
        pluginId: params.pluginId,
        operation,
        error: chk.reason || `Canonical permission "${level}" blocked.`,
        durationMs: Date.now() - start,
      };
    }
  }

  try {
    if (reg.source === 'builtin') {
      const builtinRes = await executeInfraPlugin(params.pluginId as InfraPluginId, params.args || {}, {
        uid: params.uid,
        permissions: {
          webGrounding: true,
          librarySearch: true,
          codeSandbox: true,
          documentVision: true,
          memoryEnabled: true,
          weatherNews: true,
          socialLookup: true,
        },
      });
      return {
        ok: builtinRes.ok,
        pluginId: params.pluginId,
        operation,
        data: builtinRes.data,
        text: builtinRes.summaryText,
        error: builtinRes.error,
        durationMs: Date.now() - start,
      };
    }

    if (reg.source === 'oauth') {
      const oauthRes = await executeIntegrationQuery(
        params.uid,
        params.pluginId as IntegrationId,
        String(params.args?.query || params.args?.action || '')
      );
      return {
        ok: oauthRes.ok,
        pluginId: params.pluginId,
        operation,
        data: oauthRes.items,
        text: oauthRes.message,
        error: oauthRes.ok ? undefined : oauthRes.message,
        durationMs: Date.now() - start,
      };
    }

    // Custom HTTP plugin execution (zero eval/arbitrary code!)
    if (!installation || installation.state !== 'INITIALIZED') {
      return {
        ok: false,
        pluginId: params.pluginId,
        operation,
        error: `Plugin "${params.pluginId}" must be installed, authorized, and initialized before execution.`,
        durationMs: Date.now() - start,
      };
    }

    const opSpec = manifest.operations.find((o) => o.name === operation);
    if (!opSpec) {
      return {
        ok: false,
        pluginId: params.pluginId,
        operation,
        error: `Operation "${operation}" is not declared in plugin "${params.pluginId}".`,
        durationMs: Date.now() - start,
      };
    }

    if (opSpec.inputSchema) {
      const schemaVal = validateJsonSchemaArgs(opSpec.inputSchema, params.args || {});
      if (!schemaVal.valid) {
        return {
          ok: false,
          pluginId: params.pluginId,
          operation,
          error: schemaVal.error,
          durationMs: Date.now() - start,
        };
      }
    }

    if (!manifest.baseUrl) {
      return {
        ok: false,
        pluginId: params.pluginId,
        operation,
        error: `Plugin "${params.pluginId}" has no external endpoint configured.`,
        durationMs: Date.now() - start,
      };
    }

    const base = manifest.baseUrl.replace(/\/+$/, '');
    const suffix = opSpec.endpointPath ? `/${opSpec.endpointPath.replace(/^\/+/, '')}` : '';
    const targetUrl = new URL(`${base}${suffix}`);
    const allowLocal = Boolean(params.allowLocalhostForTest);
    if (!allowLocal && isPrivateOrBlockedHostname(targetUrl.hostname)) {
      return {
        ok: false,
        pluginId: params.pluginId,
        operation,
        error: 'Plugin target host is blocked by SSRF security policy.',
        durationMs: Date.now() - start,
      };
    }

    const conn = workspaceDb.pluginConnections.get(pluginConnKey(params.uid, params.pluginId));
    const secret = decryptVaultSecret(conn?.encryptedCredentials);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (secret) {
      if (manifest.authMethod === 'api_key') {
        headers[manifest.headerName || 'x-api-key'] = secret;
      } else {
        headers.Authorization = `Bearer ${secret}`;
      }
    }

    const method = opSpec.method === 'POST' ? 'POST' : 'GET';
    if (method === 'GET' && params.args) {
      for (const [k, v] of Object.entries(params.args)) {
        if (v !== undefined && v !== null) targetUrl.searchParams.set(k, String(v));
      }
    } else if (method === 'POST') {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(targetUrl.toString(), {
      method,
      headers,
      body: method === 'POST' ? JSON.stringify(params.args || {}) : undefined,
      signal: AbortSignal.timeout(8000),
    });

    const rawText = await res.text();
    const safeText = redactSecrets(sanitizeUntrustedContext(rawText)).slice(0, 12_000);
    if (!res.ok) {
      return {
        ok: false,
        pluginId: params.pluginId,
        operation,
        error: `Plugin endpoint HTTP ${res.status}: ${safeText.slice(0, 200)}`,
        durationMs: Date.now() - start,
      };
    }

    let parsedData: any = safeText;
    try {
      parsedData = JSON.parse(safeText);
    } catch {}

    await infraEventBus.publish({
      domain: 'plugin.manager',
      eventType: 'plugin.executed',
      uid: params.uid,
      payload: { pluginId: params.pluginId, operation, ok: true },
    });

    return {
      ok: true,
      pluginId: params.pluginId,
      operation,
      data: parsedData,
      text: safeText,
      durationMs: Date.now() - start,
    };
  } catch (err: any) {
    const safeErr = redactSecrets(err?.message || String(err));
    return {
      ok: false,
      pluginId: params.pluginId,
      operation,
      error: safeErr,
      durationMs: Date.now() - start,
    };
  }
}

export function updatePluginManifest(
  uid: string,
  pluginId: string,
  nextManifest: any,
  opts?: { allowLocalhostForTest?: boolean }
): { ok: true; installation: PluginInstallationEntity; manifest: UniversalPluginManifest } | { ok: false; errors: string[] } {
  const instId = pluginInstallKey(uid, pluginId);
  const existing = workspaceDb.pluginInstallations.get(instId);
  if (!existing || existing.uid !== uid) {
    return { ok: false, errors: [`Plugin "${pluginId}" is not installed.`] };
  }
  const merged = { ...nextManifest, pluginId };
  const val = validatePluginManifest(merged, { allowLocalhostForTest: opts?.allowLocalhostForTest });
  if (!val.valid || !val.normalized) {
    return { ok: false, errors: val.errors };
  }
  const now = new Date().toISOString();
  const regId = `preg_${uid.replace(/[^a-zA-Z0-9_-]/g, '_')}_${pluginId}`;
  workspaceDb.pluginRegistry.set(regId, {
    id: regId,
    uid,
    pluginId,
    name: val.normalized.name,
    version: val.normalized.version,
    source: val.normalized.source,
    authMethod: val.normalized.authMethod,
    manifest: val.normalized,
    status: 'updated',
    updatedAt: now,
  });
  const updated: PluginInstallationEntity = {
    ...existing,
    version: val.normalized.version,
    updatedAt: now,
  };
  workspaceDb.pluginInstallations.set(instId, updated);
  return { ok: true, installation: updated, manifest: val.normalized };
}

export function monitorPlugins(uid: string): {
  totalInstalled: number;
  initializedCount: number;
  connectedCount: number;
  errorCount: number;
  installations: PluginInstallationEntity[];
} {
  const installations = workspaceDb.listByUser(workspaceDb.pluginInstallations, uid, 200);
  return {
    totalInstalled: installations.length,
    initializedCount: installations.filter((i) => i.state === 'INITIALIZED').length,
    connectedCount: installations.filter((i) => i.state === 'CONNECTED' || i.state === 'INITIALIZED').length,
    errorCount: installations.filter((i) => i.state === 'ERROR').length,
    installations,
  };
}

export function disconnectPlugin(uid: string, pluginId: string): { ok: boolean } {
  const instId = pluginInstallKey(uid, pluginId);
  const existing = workspaceDb.pluginInstallations.get(instId);
  if (!existing || existing.uid !== uid) {
    return { ok: false };
  }
  const now = new Date().toISOString();
  workspaceDb.pluginInstallations.set(instId, {
    ...existing,
    state: 'DISCONNECTED',
    updatedAt: now,
  });
  workspaceDb.pluginConnections.delete(pluginConnKey(uid, pluginId));
  const perm = workspaceDb.pluginPermissions.get(pluginPermKey(uid, pluginId));
  if (perm) {
    workspaceDb.pluginPermissions.set(perm.id, {
      ...perm,
      granted: false,
      updatedAt: now,
    });
  }
  recordAuthorizationHistory({
    uid,
    action: 'plugin.disconnect',
    targetType: 'plugin',
    targetId: pluginId,
    canonicalLevel: 'external_account',
    decision: 'revoked',
    details: `Disconnected plugin "${pluginId}" and revoked stored credentials.`,
  });
  return { ok: true };
}

export async function testPluginConnection(
  uid: string,
  pluginId: string,
  opts?: { allowLocalhostForTest?: boolean }
): Promise<{ ok: boolean; pluginId: string; healthStatus: 'healthy' | 'degraded' | 'offline'; latencyMs: number; message: string }> {
  const startedAt = Date.now();
  const instId = pluginInstallKey(uid, pluginId);
  const existing = workspaceDb.pluginInstallations.get(instId);
  const reg = Array.from(workspaceDb.pluginRegistry.listIds())
    .map((id) => workspaceDb.pluginRegistry.get(id))
    .find((r) => r && r.pluginId === pluginId && (!r.uid || r.uid === uid));

  const now = new Date().toISOString();

  if (reg?.source === 'oauth' || INTEGRATION_CATALOG.some((c) => c.id === pluginId)) {
    const res = await testIntegrationConnection(uid, pluginId as IntegrationId);
    const healthStatus: 'healthy' | 'degraded' | 'offline' = res.healthy ? 'healthy' : 'offline';
    if (existing) {
      workspaceDb.pluginInstallations.set(instId, {
        ...existing,
        healthStatus,
        lastHealthCheckAt: now,
        lastError: res.ok ? undefined : res.message,
        updatedAt: now,
      });
    }
    return {
      ok: res.ok,
      pluginId,
      healthStatus,
      latencyMs: res.latencyMs,
      message: res.message,
    };
  }

  if (!existing || existing.uid !== uid) {
    return {
      ok: false,
      pluginId,
      healthStatus: 'offline',
      latencyMs: Date.now() - startedAt,
      message: `Plugin "${pluginId}" is not installed.`,
    };
  }

  if (reg?.source === 'builtin') {
    workspaceDb.pluginInstallations.set(instId, {
      ...existing,
      healthStatus: 'healthy',
      lastHealthCheckAt: now,
      updatedAt: now,
    });
    return {
      ok: true,
      pluginId,
      healthStatus: 'healthy',
      latencyMs: Date.now() - startedAt,
      message: `Built-in plugin "${pluginId}" verified.`,
    };
  }

  const manifest = reg?.manifest as UniversalPluginManifest | undefined;
  const firstOp = manifest?.operations?.[0]?.name || 'run';
  if (!manifest?.baseUrl) {
    return {
      ok: false,
      pluginId,
      healthStatus: 'offline',
      latencyMs: Date.now() - startedAt,
      message: `Plugin "${pluginId}" has no live endpoint to probe.`,
    };
  }

  const base = manifest.baseUrl.replace(/\/+$/, '');
  const host = new URL(base).hostname;
  if (!opts?.allowLocalhostForTest && isPrivateOrBlockedHostname(host)) {
    return {
      ok: false,
      pluginId,
      healthStatus: 'offline',
      latencyMs: Date.now() - startedAt,
      message: `Plugin baseUrl "${host}" blocked by SSRF policy.`,
    };
  }

  try {
    const conn = workspaceDb.pluginConnections.get(pluginConnKey(uid, pluginId));
    const secret = decryptVaultSecret(conn?.encryptedCredentials);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (secret) {
      if (manifest.authMethod === 'api_key') headers[manifest.headerName || 'x-api-key'] = secret;
      else headers.Authorization = `Bearer ${secret}`;
    }
    const probeRes = await fetch(base, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(5000),
    });
    const ok = probeRes.ok;
    const healthStatus: 'healthy' | 'degraded' | 'offline' = ok ? 'healthy' : 'degraded';
    workspaceDb.pluginInstallations.set(instId, {
      ...existing,
      healthStatus,
      lastHealthCheckAt: now,
      lastError: ok ? undefined : `Probe returned HTTP ${probeRes.status} (operation ${firstOp})`,
      updatedAt: now,
    });
    return {
      ok,
      pluginId,
      healthStatus,
      latencyMs: Date.now() - startedAt,
      message: ok ? `Plugin "${pluginId}" live endpoint responded HTTP ${probeRes.status}.` : `Plugin endpoint returned HTTP ${probeRes.status}.`,
    };
  } catch (err: any) {
    const msg = redactSecrets(err?.message || 'Connection probe failed.');
    workspaceDb.pluginInstallations.set(instId, {
      ...existing,
      healthStatus: 'offline',
      lastHealthCheckAt: now,
      lastError: msg,
      updatedAt: now,
    });
    return {
      ok: false,
      pluginId,
      healthStatus: 'offline',
      latencyMs: Date.now() - startedAt,
      message: msg,
    };
  }
}

export { refreshIntegrationToken };

