import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { McpServerEntity, ToolExecutionEntity, workspaceDb } from '../core/workspaceSchema';
import { infraEventBus } from '../core/eventBus';
import { checkOperationPermission, recordAuthorizationHistory } from '../permissionService';
import { redactSecrets, sanitizeUntrustedContext } from '../safetyEngine';
import { isPrivateOrBlockedHostname } from '../webResearch';
import { ensureDirSafe, resolveDataFile } from '../runtimePaths';

export interface McpToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, any>;
}

export interface ConnectMcpServerInput {
  serverId?: string;
  name: string;
  endpointUrl: string;
  transport?: 'streamable_http' | 'sse';
  authType?: 'none' | 'bearer' | 'api_key';
  authToken?: string;
  headerName?: string;
  allowLocalhostForTest?: boolean;
  timeoutMs?: number;
}

export interface McpPublicServerView {
  serverId: string;
  name: string;
  transport: 'streamable_http' | 'sse';
  endpointUrl: string;
  authType: 'none' | 'bearer' | 'api_key';
  headerName?: string;
  status: 'connected' | 'disconnected' | 'error';
  serverInfo?: { name?: string; version?: string; protocolVersion?: string };
  tools: McpToolSpec[];
  lastError?: string;
  lastHealthCheckAt?: string;
  connectedAt: string;
  updatedAt: string;
}

const VAULT_KEY_PATH = resolveDataFile('.infra_vault_key');

function getVaultEncryptionKey(): Buffer {
  const envSecret =
    process.env.INFRA_AI_CONN_ENCRYPTION_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim();
  if (envSecret) {
    return crypto.createHash('sha256').update(envSecret).digest();
  }
  try {
    const dir = path.dirname(VAULT_KEY_PATH);
    ensureDirSafe(dir);
    if (fs.existsSync(VAULT_KEY_PATH)) {
      const hex = fs.readFileSync(VAULT_KEY_PATH, 'utf-8').trim();
      if (hex.length >= 32) {
        return crypto.createHash('sha256').update(hex).digest();
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(VAULT_KEY_PATH, generated, { mode: 0o600, encoding: 'utf-8' });
    return crypto.createHash('sha256').update(generated).digest();
  } catch {
    return crypto.createHash('sha256').update('infra-ephemeral-fallback-key').digest();
  }
}

export function encryptVaultSecret(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getVaultEncryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return JSON.stringify({
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  });
}

export function decryptVaultSecret(payload?: string): string | null {
  if (!payload) return null;
  try {
    const parsed = JSON.parse(payload);
    if (!parsed?.iv || !parsed?.tag || !parsed?.ciphertext) return null;
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getVaultEncryptionKey(),
      Buffer.from(parsed.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(parsed.ciphertext, 'base64')),
      decipher.final(),
    ]);
    return dec.toString('utf8');
  } catch {
    return null;
  }
}

export function validateMcpEndpointUrl(
  rawUrl: string,
  options?: { allowLocalhostForTest?: boolean }
): { ok: true; url: URL } | { ok: false; error: string } {
  try {
    const parsed = new URL((rawUrl || '').trim());
    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return { ok: false, error: 'MCP endpoint URL must use http:// or https://.' };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: 'Embedded credentials in MCP URL are not allowed.' };
    }
    const host = parsed.hostname.toLowerCase();
    const isTestLocalhost =
      (options?.allowLocalhostForTest === true || process.env.INFRA_ALLOW_LOCALHOST_MCP_FOR_TESTS === 'true') &&
      (host === '127.0.0.1' || host === 'localhost' || host === '::1');

    if (!isTestLocalhost && isPrivateOrBlockedHostname(host)) {
      return { ok: false, error: `MCP host "${host}" is blocked by SSRF security policy.` };
    }
    if (!isTestLocalhost && parsed.protocol !== 'https:') {
      return { ok: false, error: 'Production MCP endpoints must use HTTPS.' };
    }
    return { ok: true, url: parsed };
  } catch {
    return { ok: false, error: 'Invalid MCP endpoint URL.' };
  }
}

export function validateJsonSchemaArgs(
  schema: Record<string, any> | undefined,
  args: Record<string, any>
): { valid: boolean; error?: string } {
  if (!schema || typeof schema !== 'object') return { valid: true };
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { valid: false, error: 'Tool arguments must be a JSON object.' };
  }

  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const field of required) {
    if (args[field] === undefined || args[field] === null || args[field] === '') {
      return { valid: false, error: `Missing required MCP tool parameter "${field}".` };
    }
  }

  const properties = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
  for (const [key, propSpec] of Object.entries<any>(properties)) {
    const val = args[key];
    if (val === undefined || val === null) continue;
    const expectedType = propSpec?.type;
    if (expectedType === 'string') {
      if (typeof val !== 'string') return { valid: false, error: `Parameter "${key}" must be a string.` };
      if (typeof propSpec.minLength === 'number' && val.length < propSpec.minLength) {
        return { valid: false, error: `Parameter "${key}" must be at least ${propSpec.minLength} characters.` };
      }
      if (typeof propSpec.maxLength === 'number' && val.length > propSpec.maxLength) {
        return { valid: false, error: `Parameter "${key}" exceeds maxLength ${propSpec.maxLength}.` };
      }
    } else if (expectedType === 'number' || expectedType === 'integer') {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        return { valid: false, error: `Parameter "${key}" must be a valid number.` };
      }
      if (expectedType === 'integer' && !Number.isInteger(val)) {
        return { valid: false, error: `Parameter "${key}" must be an integer.` };
      }
      if (typeof propSpec.minimum === 'number' && val < propSpec.minimum) {
        return { valid: false, error: `Parameter "${key}" must be >= ${propSpec.minimum}.` };
      }
      if (typeof propSpec.maximum === 'number' && val > propSpec.maximum) {
        return { valid: false, error: `Parameter "${key}" must be <= ${propSpec.maximum}.` };
      }
    } else if (expectedType === 'boolean') {
      if (typeof val !== 'boolean') return { valid: false, error: `Parameter "${key}" must be a boolean.` };
    } else if (expectedType === 'array') {
      if (!Array.isArray(val)) return { valid: false, error: `Parameter "${key}" must be an array.` };
    } else if (expectedType === 'object') {
      if (typeof val !== 'object' || Array.isArray(val)) {
        return { valid: false, error: `Parameter "${key}" must be an object.` };
      }
    }
    if (Array.isArray(propSpec?.enum) && !propSpec.enum.includes(val)) {
      return { valid: false, error: `Parameter "${key}" must be one of: ${propSpec.enum.join(', ')}.` };
    }
  }
  return { valid: true };
}

function buildAuthHeaders(entity: Pick<McpServerEntity, 'authType' | 'encryptedAuth' | 'headerName'>): Record<string, string> {
  const headers: Record<string, string> = {};
  if (entity.authType === 'none' || !entity.encryptedAuth) return headers;
  const secret = decryptVaultSecret(entity.encryptedAuth);
  if (!secret) return headers;
  if (entity.authType === 'bearer') {
    headers.Authorization = `Bearer ${secret}`;
  } else if (entity.authType === 'api_key') {
    const hdr = (entity.headerName || 'x-api-key').replace(/[^a-zA-Z0-9_-]/g, '');
    headers[hdr || 'x-api-key'] = secret;
  }
  return headers;
}

async function sendMcpJsonRpc(params: {
  endpointUrl: string;
  method: string;
  rpcParams?: Record<string, any>;
  headers?: Record<string, string>;
  timeoutMs?: number;
  notification?: boolean;
  allowLocalhostForTest?: boolean;
  retries?: number;
}): Promise<any> {
  const urlCheck = validateMcpEndpointUrl(params.endpointUrl, {
    allowLocalhostForTest: params.allowLocalhostForTest,
  });
  if (!urlCheck.ok) {
    throw new Error('error' in urlCheck ? urlCheck.error : 'Invalid MCP endpoint URL.');
  }

  const maxAttempts = Math.max(1, (params.retries ?? 1) + 1);
  const timeoutMs = Math.min(25_000, Math.max(1_000, params.timeoutMs ?? 8_000));
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const rpcId = params.notification ? undefined : `rpc_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const payload = params.notification
      ? { jsonrpc: '2.0', method: params.method, params: params.rpcParams || {} }
      : { jsonrpc: '2.0', id: rpcId, method: params.method, params: params.rpcParams || {} };

    try {
      const response = await fetch(urlCheck.url.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          ...(params.headers || {}),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (params.notification && (response.ok || response.status === 202 || response.status === 204)) {
        return { acknowledged: true };
      }

      if (!response.ok) {
        const bodySnippet = redactSecrets((await response.text().catch(() => '')).slice(0, 240));
        const err = new Error(`MCP server HTTP ${response.status}: ${bodySnippet || response.statusText}`);
        if (response.status >= 500 && attempt + 1 < maxAttempts) {
          lastError = err;
          continue;
        }
        throw err;
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      const rawBody = await response.text();

      let parsedRpc: any = null;
      if (contentType.includes('text/event-stream')) {
        const dataLines = rawBody
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).trim())
          .filter(Boolean);
        for (let i = dataLines.length - 1; i >= 0; i--) {
          try {
            const candidate = JSON.parse(dataLines[i]);
            if (candidate && (candidate.result !== undefined || candidate.error !== undefined)) {
              parsedRpc = candidate;
              break;
            }
          } catch {}
        }
      } else {
        parsedRpc = JSON.parse(rawBody);
      }

      if (!parsedRpc || typeof parsedRpc !== 'object') {
        throw new Error('Malformed JSON-RPC response from MCP server.');
      }
      if (parsedRpc.error) {
        throw new Error(`MCP JSON-RPC error (${parsedRpc.error.code || -1}): ${parsedRpc.error.message || 'Unknown error'}`);
      }
      return parsedRpc.result;
    } catch (err: any) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt + 1 < maxAttempts && /timeout|abort|fetch failed|ECONNRESET|5\d\d/i.test(lastError.message)) {
        continue;
      }
      throw lastError;
    }
  }
  throw lastError || new Error('MCP RPC failed');
}

function normalizeMcpDocId(uid: string, serverId: string): string {
  const safeUid = uid.replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeSrv = serverId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `mcp_${safeUid}_${safeSrv}`;
}

function toPublicServerView(entity: McpServerEntity): McpPublicServerView {
  return {
    serverId: entity.serverId,
    name: entity.name,
    transport: entity.transport,
    endpointUrl: entity.endpointUrl,
    authType: entity.authType,
    headerName: entity.headerName,
    status: entity.status,
    serverInfo: entity.serverInfo,
    tools: entity.tools.map((t) => ({ ...t })),
    lastError: entity.lastError,
    lastHealthCheckAt: entity.lastHealthCheckAt,
    connectedAt: entity.connectedAt,
    updatedAt: entity.updatedAt,
  };
}

export async function connectMcpServer(
  uid: string,
  input: ConnectMcpServerInput
): Promise<McpPublicServerView> {
  const cleanName = (input.name || '').trim();
  if (!cleanName || cleanName.length < 2) {
    throw new Error('MCP server name must be at least 2 characters.');
  }
  const serverId = (
    input.serverId?.trim() ||
    cleanName
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
  ).slice(0, 48);
  if (!serverId) throw new Error('Valid serverId or name is required.');

  const allowLocal = Boolean(input.allowLocalhostForTest);
  const urlCheck = validateMcpEndpointUrl(input.endpointUrl, { allowLocalhostForTest: allowLocal });
  if (!urlCheck.ok) {
    throw new Error('error' in urlCheck ? urlCheck.error : 'Invalid MCP endpoint URL.');
  }

  const authType = input.authType || 'none';
  const encryptedAuth =
    authType !== 'none' && input.authToken?.trim()
      ? encryptVaultSecret(input.authToken.trim())
      : undefined;

  const headers = buildAuthHeaders({ authType, encryptedAuth, headerName: input.headerName });

  // Step 1: MCP JSON-RPC initialize handshake
  const initResult = await sendMcpJsonRpc({
    endpointUrl: urlCheck.url.toString(),
    method: 'initialize',
    rpcParams: {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      clientInfo: { name: 'INFRA', version: '5.1.0' },
    },
    headers,
    timeoutMs: input.timeoutMs ?? 8000,
    allowLocalhostForTest: allowLocal,
    retries: 1,
  });

  // Step 2: Best-effort notifications/initialized
  await sendMcpJsonRpc({
    endpointUrl: urlCheck.url.toString(),
    method: 'notifications/initialized',
    rpcParams: {},
    headers,
    timeoutMs: 3000,
    notification: true,
    allowLocalhostForTest: allowLocal,
    retries: 0,
  }).catch(() => {});

  // Step 3: Dynamic tools/list discovery
  const toolsResult = await sendMcpJsonRpc({
    endpointUrl: urlCheck.url.toString(),
    method: 'tools/list',
    rpcParams: {},
    headers,
    timeoutMs: input.timeoutMs ?? 8000,
    allowLocalhostForTest: allowLocal,
    retries: 1,
  });

  const rawTools = Array.isArray(toolsResult?.tools) ? toolsResult.tools : [];
  const tools: McpToolSpec[] = rawTools
    .filter((t: any) => t && typeof t.name === 'string' && t.name.trim())
    .slice(0, 100)
    .map((t: any) => ({
      name: String(t.name).trim().slice(0, 80),
      description: sanitizeUntrustedContext(String(t.description || '').slice(0, 400)),
      inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
    }));

  const now = new Date().toISOString();
  const docId = normalizeMcpDocId(uid, serverId);
  const entity: McpServerEntity = {
    id: docId,
    uid,
    serverId,
    name: cleanName.slice(0, 80),
    transport: input.transport === 'sse' ? 'sse' : 'streamable_http',
    endpointUrl: urlCheck.url.toString(),
    authType,
    encryptedAuth,
    headerName: input.headerName?.trim().slice(0, 60),
    status: 'connected',
    serverInfo: {
      name: initResult?.serverInfo?.name ? String(initResult.serverInfo.name).slice(0, 80) : cleanName,
      version: initResult?.serverInfo?.version ? String(initResult.serverInfo.version).slice(0, 40) : undefined,
      protocolVersion: initResult?.protocolVersion ? String(initResult.protocolVersion).slice(0, 32) : '2024-11-05',
    },
    tools,
    lastHealthCheckAt: now,
    connectedAt: now,
    updatedAt: now,
  };

  workspaceDb.mcpServers.set(docId, entity);
  recordAuthorizationHistory({
    uid,
    action: 'mcp.connect',
    targetType: 'mcp',
    targetId: serverId,
    canonicalLevel: 'external_account',
    decision: 'granted',
    details: `Connected MCP server "${cleanName}" (${tools.length} tools discovered).`,
  });
  workspaceDb.recordAuditEvent({
    uid,
    category: 'mcp',
    action: 'mcp.connect',
    decision: 'allowed',
    riskTier: 'external_network',
    details: `MCP "${serverId}" initialized (${tools.length} tools).`,
  });
  await infraEventBus.publish({
    domain: 'mcp',
    eventType: 'mcp.connected',
    uid,
    payload: { serverId, toolCount: tools.length },
  });

  return toPublicServerView(entity);
}

export function listUserMcpServers(uid: string): McpPublicServerView[] {
  return workspaceDb
    .listByUser(workspaceDb.mcpServers, uid, 100)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .map(toPublicServerView);
}

export function listDiscoveredMcpToolsForUser(uid: string): Array<McpToolSpec & { serverId: string; serverName: string; fqToolId: string }> {
  const servers = workspaceDb
    .listByUser(workspaceDb.mcpServers, uid, 100)
    .filter((s) => s.status === 'connected');
  const out: Array<McpToolSpec & { serverId: string; serverName: string; fqToolId: string }> = [];
  for (const srv of servers) {
    for (const tool of srv.tools) {
      out.push({
        ...tool,
        serverId: srv.serverId,
        serverName: srv.name,
        fqToolId: `mcp.${srv.serverId}.${tool.name}`,
      });
    }
  }
  return out;
}

export async function pingMcpServer(
  uid: string,
  serverId: string,
  opts?: { allowLocalhostForTest?: boolean }
): Promise<{ ok: boolean; status: string; toolCount: number; error?: string }> {
  const docId = normalizeMcpDocId(uid, serverId);
  const entity = workspaceDb.mcpServers.get(docId);
  if (!entity || entity.uid !== uid) {
    return { ok: false, status: 'not_found', toolCount: 0, error: `MCP server "${serverId}" not found.` };
  }
  try {
    const toolsResult = await sendMcpJsonRpc({
      endpointUrl: entity.endpointUrl,
      method: 'tools/list',
      rpcParams: {},
      headers: buildAuthHeaders(entity),
      timeoutMs: 6000,
      allowLocalhostForTest: opts?.allowLocalhostForTest,
      retries: 0,
    });
    const tools = Array.isArray(toolsResult?.tools)
      ? toolsResult.tools.map((t: any) => ({
          name: String(t.name).trim().slice(0, 80),
          description: sanitizeUntrustedContext(String(t.description || '').slice(0, 400)),
          inputSchema: t.inputSchema && typeof t.inputSchema === 'object' ? t.inputSchema : { type: 'object', properties: {} },
        }))
      : entity.tools;
    const now = new Date().toISOString();
    workspaceDb.mcpServers.set(docId, {
      ...entity,
      status: 'connected',
      tools,
      lastError: undefined,
      lastHealthCheckAt: now,
      updatedAt: now,
    });
    return { ok: true, status: 'connected', toolCount: tools.length };
  } catch (err: any) {
    const safeErr = redactSecrets(err?.message || String(err));
    const now = new Date().toISOString();
    workspaceDb.mcpServers.set(docId, {
      ...entity,
      status: 'error',
      lastError: safeErr,
      lastHealthCheckAt: now,
      updatedAt: now,
    });
    return { ok: false, status: 'error', toolCount: entity.tools.length, error: safeErr };
  }
}

export async function invokeMcpTool(params: {
  uid: string;
  serverId: string;
  toolName: string;
  args?: Record<string, any>;
  approved?: boolean;
  allowLocalhostForTest?: boolean;
  timeoutMs?: number;
}): Promise<{
  ok: boolean;
  serverId: string;
  toolName: string;
  contentText?: string;
  rawResult?: any;
  error?: string;
  durationMs: number;
}> {
  const start = Date.now();
  const docId = normalizeMcpDocId(params.uid, params.serverId);
  const entity = workspaceDb.mcpServers.get(docId);
  if (!entity || entity.uid !== params.uid) {
    return {
      ok: false,
      serverId: params.serverId,
      toolName: params.toolName,
      error: `MCP server "${params.serverId}" is not registered for this user.`,
      durationMs: Date.now() - start,
    };
  }
  if (entity.status !== 'connected') {
    return {
      ok: false,
      serverId: params.serverId,
      toolName: params.toolName,
      error: `MCP server "${params.serverId}" is currently ${entity.status}.`,
      durationMs: Date.now() - start,
    };
  }

  const perm = checkOperationPermission(params.uid, 'external_apis', {
    approved: params.approved,
  });
  if (!perm.allowed) {
    return {
      ok: false,
      serverId: params.serverId,
      toolName: params.toolName,
      error: perm.reason || 'External API permission denied for MCP tool invocation.',
      durationMs: Date.now() - start,
    };
  }

  const tool = entity.tools.find((t) => t.name === params.toolName);
  if (!tool) {
    return {
      ok: false,
      serverId: params.serverId,
      toolName: params.toolName,
      error: `Tool "${params.toolName}" was not discovered on MCP server "${params.serverId}".`,
      durationMs: Date.now() - start,
    };
  }

  const args = params.args || {};
  const schemaCheck = validateJsonSchemaArgs(tool.inputSchema, args);
  if (!schemaCheck.valid) {
    return {
      ok: false,
      serverId: params.serverId,
      toolName: params.toolName,
      error: schemaCheck.error,
      durationMs: Date.now() - start,
    };
  }

  const requestId = `mcp_req_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  try {
    const rpcResult = await sendMcpJsonRpc({
      endpointUrl: entity.endpointUrl,
      method: 'tools/call',
      rpcParams: { name: tool.name, arguments: args },
      headers: buildAuthHeaders(entity),
      timeoutMs: params.timeoutMs ?? 10_000,
      allowLocalhostForTest: params.allowLocalhostForTest,
      retries: 1,
    });

    let rawText = '';
    if (Array.isArray(rpcResult?.content)) {
      rawText = rpcResult.content
        .map((block: any) => (typeof block?.text === 'string' ? block.text : JSON.stringify(block)))
        .join('\n');
    } else if (typeof rpcResult === 'string') {
      rawText = rpcResult;
    } else {
      rawText = JSON.stringify(rpcResult ?? {});
    }

    const sanitizedText = redactSecrets(sanitizeUntrustedContext(rawText)).slice(0, 16_000);
    const execRecord: ToolExecutionEntity = {
      id: `texec_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      requestId,
      uid: params.uid,
      workspaceId: 'default',
      toolId: `mcp.${params.serverId}.${tool.name}`,
      source: 'mcp',
      ok: true,
      durationMs: Date.now() - start,
      timestamp: new Date().toISOString(),
    };
    workspaceDb.toolExecutions.set(execRecord.id, execRecord);

    return {
      ok: true,
      serverId: params.serverId,
      toolName: tool.name,
      contentText: sanitizedText,
      rawResult: rpcResult,
      durationMs: Date.now() - start,
    };
  } catch (err: any) {
    const safeErr = redactSecrets(err?.message || String(err));
    const execRecord: ToolExecutionEntity = {
      id: `texec_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      requestId,
      uid: params.uid,
      workspaceId: 'default',
      toolId: `mcp.${params.serverId}.${tool.name}`,
      source: 'mcp',
      ok: false,
      durationMs: Date.now() - start,
      error: safeErr,
      timestamp: new Date().toISOString(),
    };
    workspaceDb.toolExecutions.set(execRecord.id, execRecord);
    return {
      ok: false,
      serverId: params.serverId,
      toolName: tool.name,
      error: safeErr,
      durationMs: Date.now() - start,
    };
  }
}

export function disconnectMcpServer(uid: string, serverId: string): { removed: boolean } {
  const docId = normalizeMcpDocId(uid, serverId);
  const existing = workspaceDb.mcpServers.get(docId);
  if (!existing || existing.uid !== uid) {
    return { removed: false };
  }
  const deleted = workspaceDb.mcpServers.delete(docId);
  if (deleted) {
    recordAuthorizationHistory({
      uid,
      action: 'mcp.disconnect',
      targetType: 'mcp',
      targetId: serverId,
      canonicalLevel: 'external_account',
      decision: 'revoked',
      details: `Disconnected MCP server "${existing.name}" and deleted encrypted credentials.`,
    });
  }
  return { removed: deleted };
}

export function deleteUserMcpServers(uid: string): number {
  let removed = 0;
  for (const id of workspaceDb.mcpServers.listIds()) {
    const item = workspaceDb.mcpServers.get(id);
    if (item && item.uid === uid) {
      if (workspaceDb.mcpServers.delete(id)) removed += 1;
    }
  }
  return removed;
}
