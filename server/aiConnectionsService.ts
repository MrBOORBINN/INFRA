import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  getProviderDisplayName,
  isPlaceholderOrMalformedApiKey,
  isValidProviderId,
  ProviderId,
  resolveModelFromEnv,
  sanitizeUpstreamModelId,
} from './infraConfig';
import { redactSecrets } from './safetyEngine';

export type ProviderVerificationStatus =
  | 'verified'
  | 'unverified'
  | 'missing_api_key'
  | 'missing_model_env'
  | 'auth_failed'
  | 'rate_limited'
  | 'unreachable';

export type TaskRoutingKey = 'general' | 'coding' | 'research' | 'file_editing';

export interface TaskRoutingPrefs {
  general: 'auto' | ProviderId;
  coding: 'auto' | ProviderId;
  research: 'auto' | ProviderId;
  file_editing: 'auto' | ProviderId;
  fallbackEnabled: boolean;
}

interface EncryptedSecret {
  iv: string;
  tag: string;
  data: string;
}

interface StoredProviderEntry {
  enabled: boolean;
  encryptedApiKey?: EncryptedSecret;
  baseUrl?: string;
  modelOverride?: string;
  lastStatus?: ProviderVerificationStatus;
  lastVerifiedAt?: string;
  lastError?: string;
}

interface StoredUserConnections {
  uid: string;
  providers: Partial<Record<ProviderId, StoredProviderEntry>>;
  routing: TaskRoutingPrefs;
  updatedAt: string;
}

export interface SanitizedProviderConnection {
  provider: ProviderId;
  label: string;
  authMode: 'server_env_auto' | 'api_key_or_server_env';
  allowUserApiKeyInput: boolean;
  enabled: boolean;
  configured: boolean;
  keySource: 'server_env' | 'user_connection' | 'none';
  hasCustomKey: boolean;
  modelConfigured: boolean;
  modelIdConfigured: boolean;
  modelName: string;
  modelEnvVar: string;
  baseUrl?: string;
  verificationStatus: ProviderVerificationStatus;
  lastVerifiedAt?: string;
  lastError?: string;
  subscriptionNote: string;
}

export interface AiConnectionsSnapshot {
  providers: SanitizedProviderConnection[];
  routing: TaskRoutingPrefs;
  updatedAt: string;
}

const DATA_DIR = path.join(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const CONN_FILE = path.join(DATA_DIR, 'ai_connections.json');

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

function getEncryptionKey(): Buffer {
  const secret = process.env.INFRA_AI_CONN_ENCRYPTION_SECRET?.trim() || EPHEMERAL_FALLBACK_SECRET;
  return crypto.scryptSync(secret, 'infra-ai-connections-v1', 32);
}

function encryptSecret(plainText: string): EncryptedSecret {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64'),
  };
}

function decryptSecret(enc?: EncryptedSecret): string {
  if (!enc || !enc.iv || !enc.tag || !enc.data) return '';
  try {
    const key = getEncryptionKey();
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(enc.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(enc.tag, 'base64'));
    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(enc.data, 'base64')),
      decipher.final(),
    ]);
    return decrypted.toString('utf8').trim();
  } catch {
    return '';
  }
}

const DEFAULT_ROUTING: TaskRoutingPrefs = {
  general: 'auto',
  coding: 'codex',
  research: 'auto',
  file_editing: 'codex',
  fallbackEnabled: true,
};

const ALL_PROVIDERS: ProviderId[] = ['claude', 'chatgpt', 'gemini', 'codex'];

const userConnCache = new Map<string, StoredUserConnections>();

function loadConnections(): void {
  try {
    if (fs.existsSync(CONN_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CONN_FILE, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        for (const [uid, rec] of Object.entries(parsed)) {
          if (rec && typeof rec === 'object') {
            userConnCache.set(uid, normalizeStoredUser(uid, rec as Partial<StoredUserConnections>));
          }
        }
      }
    }
  } catch (err) {
    console.warn('[AiConnections] Failed to load connections:', err);
  }
}

function saveConnections(): void {
  try {
    const out: Record<string, StoredUserConnections> = {};
    for (const [uid, rec] of userConnCache.entries()) {
      out[uid] = rec;
    }
    const tmp = `${CONN_FILE}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf-8');
    fs.renameSync(tmp, CONN_FILE);
  } catch (err) {
    console.warn('[AiConnections] Failed to persist connections:', err);
  }
}

function normalizeRoutingVal(raw: unknown, fallback: 'auto' | ProviderId): 'auto' | ProviderId {
  if (raw === 'auto') return 'auto';
  if (typeof raw === 'string' && isValidProviderId(raw)) return raw;
  return fallback;
}

function normalizeStoredUser(uid: string, raw?: Partial<StoredUserConnections>): StoredUserConnections {
  const routing: TaskRoutingPrefs = {
    general: normalizeRoutingVal(raw?.routing?.general, DEFAULT_ROUTING.general),
    coding: normalizeRoutingVal(raw?.routing?.coding, DEFAULT_ROUTING.coding),
    research: normalizeRoutingVal(raw?.routing?.research, DEFAULT_ROUTING.research),
    file_editing: normalizeRoutingVal(raw?.routing?.file_editing, DEFAULT_ROUTING.file_editing),
    fallbackEnabled: raw?.routing?.fallbackEnabled !== false,
  };
  const providers: Partial<Record<ProviderId, StoredProviderEntry>> = {};
  for (const p of ALL_PROVIDERS) {
    const entry = raw?.providers?.[p];
    providers[p] = {
      enabled: entry?.enabled !== false,
      encryptedApiKey: p === 'gemini' ? undefined : entry?.encryptedApiKey,
      baseUrl: typeof entry?.baseUrl === 'string' ? entry.baseUrl : undefined,
      modelOverride: typeof entry?.modelOverride === 'string' ? entry.modelOverride : undefined,
      lastStatus: entry?.lastStatus,
      lastVerifiedAt: entry?.lastVerifiedAt,
      lastError: entry?.lastError,
    };
  }
  return {
    uid,
    providers,
    routing,
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

loadConnections();

function getOrCreateUserRecord(uid: string): StoredUserConnections {
  const safeUid = (uid || 'anonymous').trim() || 'anonymous';
  let rec = userConnCache.get(safeUid);
  if (!rec) {
    rec = normalizeStoredUser(safeUid);
    userConnCache.set(safeUid, rec);
  }
  return rec;
}

export function resolveEnvApiKeyForProvider(provider: ProviderId): string {
  let raw = '';
  let hasCustomBase = false;
  if (provider === 'gemini') {
    raw = (process.env.GEMINI_API_KEY || '').trim();
    hasCustomBase = Boolean(process.env.INFRA_GEMINI_BASE_URL?.trim());
  } else if (provider === 'claude') {
    raw = (process.env.ANTHROPIC_API_KEY || '').trim();
    hasCustomBase = Boolean(process.env.INFRA_ANTHROPIC_BASE_URL?.trim());
  } else if (provider === 'chatgpt' || provider === 'codex') {
    raw = (process.env.OPENAI_API_KEY || '').trim();
    hasCustomBase = Boolean(process.env.INFRA_OPENAI_BASE_URL?.trim());
  }
  return isPlaceholderOrMalformedApiKey(raw, provider, { requireStandardPrefix: !hasCustomBase }) ? '' : raw;
}

export function validateHttpsBaseUrl(raw?: string): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    const isLocal = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLocal)) {
      return trimmed.replace(/\/+$/, '');
    }
  } catch {}
  return undefined;
}

export interface EffectiveProviderAuth {
  provider: ProviderId;
  enabled: boolean;
  apiKey: string;
  keySource: 'server_env' | 'user_connection' | 'none';
  modelId: string;
  modelSource: 'env' | 'user_override' | 'none';
  baseUrl?: string;
}

export function resolveEffectiveProviderAuth(
  uid: string | undefined,
  provider: ProviderId
): EffectiveProviderAuth {
  const rec = uid ? getOrCreateUserRecord(uid) : null;
  const stored = rec?.providers?.[provider];
  const enabled = stored?.enabled !== false;

  // 1. Key resolution (Gemini NEVER reads client-stored keys; server env only)
  let apiKey = resolveEnvApiKeyForProvider(provider);
  let keySource: EffectiveProviderAuth['keySource'] = apiKey ? 'server_env' : 'none';

  if (provider !== 'gemini' && stored?.encryptedApiKey) {
    const userKey = decryptSecret(stored.encryptedApiKey);
    if (userKey && !isPlaceholderOrMalformedApiKey(userKey, provider)) {
      apiKey = userKey;
      keySource = 'user_connection';
    }
  }

  // Fallback for Codex: if user didn't save a dedicated Codex key and OPENAI_API_KEY unset, check user's chatgpt key
  if (provider === 'codex' && !apiKey && rec?.providers?.chatgpt?.encryptedApiKey) {
    const chatgptUserKey = decryptSecret(rec.providers.chatgpt.encryptedApiKey);
    if (chatgptUserKey && !isPlaceholderOrMalformedApiKey(chatgptUserKey, 'chatgpt')) {
      apiKey = chatgptUserKey;
      keySource = 'user_connection';
    }
  }

  // 2. Model resolution (strictly env vars or explicit user override — zero hardcoded IDs)
  const envModel = resolveModelFromEnv(provider);
  const overrideModel = stored?.modelOverride
    ? sanitizeUpstreamModelId(stored.modelOverride, provider, '')
    : '';

  const modelId = overrideModel || envModel;
  const modelSource: EffectiveProviderAuth['modelSource'] = overrideModel
    ? 'user_override'
    : envModel
    ? 'env'
    : 'none';

  const baseUrl = validateHttpsBaseUrl(stored?.baseUrl);

  return {
    provider,
    enabled,
    apiKey,
    keySource,
    modelId,
    modelSource,
    baseUrl,
  };
}

function getModelEnvVarLabel(provider: ProviderId): string {
  switch (provider) {
    case 'claude':
      return 'CLAUDE_MODEL';
    case 'chatgpt':
      return 'CHATGPT_MODEL';
    case 'gemini':
      return 'GEMINI_MODEL';
    case 'codex':
      return 'CODEX_MODEL';
  }
}

function getSubscriptionNote(provider: ProviderId): string {
  switch (provider) {
    case 'claude':
      return 'Uses official Anthropic Messages API via server ANTHROPIC_API_KEY or your Anthropic API key. Claude consumer Pro/Max plans do not grant API access.';
    case 'chatgpt':
      return 'Uses official OpenAI API via server OPENAI_API_KEY or your OpenAI API key. ChatGPT Plus/Pro consumer subscriptions do not include API access.';
    case 'gemini':
      return 'Auto-detected securely from server environment (GEMINI_API_KEY & GEMINI_MODEL).';
    case 'codex':
      return 'Uses official OpenAI API workflow configured with CODEX_MODEL for coding tasks. Requires a valid OpenAI API key with model access.';
  }
}

export function getAiConnectionsSnapshot(uid: string): AiConnectionsSnapshot {
  const rec = getOrCreateUserRecord(uid);
  const providers: SanitizedProviderConnection[] = ALL_PROVIDERS.map((provider) => {
    const auth = resolveEffectiveProviderAuth(uid, provider);
    const stored = rec.providers[provider];
    const hasCustomKey = provider !== 'gemini' && Boolean(stored?.encryptedApiKey && decryptSecret(stored.encryptedApiKey));
    const configured = Boolean(auth.apiKey);
    const modelConfigured = Boolean(auth.modelId);

    let verificationStatus: ProviderVerificationStatus = stored?.lastStatus || 'unverified';
    if (!configured) {
      verificationStatus = 'missing_api_key';
    } else if (!modelConfigured) {
      verificationStatus = 'missing_model_env';
    }

    return {
      provider,
      label: getProviderDisplayName(provider),
      authMode: provider === 'gemini' ? 'server_env_auto' : 'api_key_or_server_env',
      allowUserApiKeyInput: provider !== 'gemini',
      enabled: auth.enabled,
      configured,
      keySource: auth.keySource,
      hasCustomKey,
      modelConfigured,
      modelIdConfigured: modelConfigured,
      modelName: auth.modelId || '',
      modelEnvVar: getModelEnvVarLabel(provider),
      baseUrl: auth.baseUrl,
      verificationStatus,
      lastVerifiedAt: stored?.lastVerifiedAt,
      lastError: stored?.lastError,
      subscriptionNote: getSubscriptionNote(provider),
    };
  });

  return {
    providers,
    routing: { ...rec.routing },
    updatedAt: rec.updatedAt,
  };
}

export function updateAiConnection(
  uid: string,
  payload: {
    provider: ProviderId;
    enabled?: boolean;
    apiKey?: string | null;
    clearApiKey?: boolean;
    baseUrl?: string | null;
    modelOverride?: string | null;
  }
): AiConnectionsSnapshot {
  if (!isValidProviderId(payload.provider)) {
    throw new Error('Unsupported AI provider ID.');
  }
  const rec = getOrCreateUserRecord(uid);
  const current = rec.providers[payload.provider] || { enabled: true };

  if (typeof payload.enabled === 'boolean') {
    current.enabled = payload.enabled;
  }

  // Strictly forbid accepting client-sent GEMINI_API_KEY
  if (payload.provider !== 'gemini') {
    if (payload.clearApiKey === true || payload.apiKey === '') {
      delete current.encryptedApiKey;
      current.lastStatus = 'unverified';
      current.lastError = undefined;
    } else if (typeof payload.apiKey === 'string' && payload.apiKey.trim()) {
      const cleanKey = payload.apiKey.trim();
      if (cleanKey.length < 8 || cleanKey.length > 512 || isPlaceholderOrMalformedApiKey(cleanKey, payload.provider)) {
        throw new Error('API key format is invalid.');
      }
      current.encryptedApiKey = encryptSecret(cleanKey);
      current.lastStatus = 'unverified';
      current.lastError = undefined;
    }

    if (payload.baseUrl === '' || payload.baseUrl === null) {
      delete current.baseUrl;
    } else if (typeof payload.baseUrl === 'string' && payload.baseUrl.trim()) {
      const safeUrl = validateHttpsBaseUrl(payload.baseUrl);
      if (!safeUrl) {
        throw new Error('Custom endpoint URL must be a valid HTTPS URL.');
      }
      current.baseUrl = safeUrl;
    }
  }

  if (payload.modelOverride === '' || payload.modelOverride === null) {
    delete current.modelOverride;
  } else if (typeof payload.modelOverride === 'string' && payload.modelOverride.trim()) {
    const cleanModel = sanitizeUpstreamModelId(payload.modelOverride, payload.provider, '');
    if (!cleanModel) {
      throw new Error('Invalid model identifier format.');
    }
    current.modelOverride = cleanModel;
  }

  rec.providers[payload.provider] = current;
  rec.updatedAt = new Date().toISOString();
  userConnCache.set(rec.uid, rec);
  saveConnections();
  return getAiConnectionsSnapshot(rec.uid);
}

export function updateTaskRoutingPrefs(
  uid: string,
  patch: Partial<TaskRoutingPrefs>
): AiConnectionsSnapshot {
  const rec = getOrCreateUserRecord(uid);
  rec.routing = {
    general: normalizeRoutingVal(patch.general, rec.routing.general),
    coding: normalizeRoutingVal(patch.coding, rec.routing.coding),
    research: normalizeRoutingVal(patch.research, rec.routing.research),
    file_editing: normalizeRoutingVal(patch.file_editing, rec.routing.file_editing),
    fallbackEnabled:
      typeof patch.fallbackEnabled === 'boolean'
        ? patch.fallbackEnabled
        : rec.routing.fallbackEnabled,
  };
  rec.updatedAt = new Date().toISOString();
  userConnCache.set(rec.uid, rec);
  saveConnections();
  return getAiConnectionsSnapshot(rec.uid);
}

export async function verifyProviderConnection(
  uid: string,
  provider: ProviderId
): Promise<{
  provider: ProviderId;
  status: ProviderVerificationStatus;
  message: string;
  snapshot: AiConnectionsSnapshot;
}> {
  if (!isValidProviderId(provider)) {
    throw new Error('Unsupported AI provider ID.');
  }

  const rec = getOrCreateUserRecord(uid);
  const entry = rec.providers[provider] || { enabled: true };
  const auth = resolveEffectiveProviderAuth(uid, provider);

  const finalize = (status: ProviderVerificationStatus, message: string) => {
    entry.lastStatus = status;
    entry.lastVerifiedAt = new Date().toISOString();
    entry.lastError = status === 'verified' ? undefined : redactSecrets(message);
    rec.providers[provider] = entry;
    rec.updatedAt = entry.lastVerifiedAt;
    userConnCache.set(rec.uid, rec);
    saveConnections();
    return {
      provider,
      status,
      message: redactSecrets(message),
      snapshot: getAiConnectionsSnapshot(rec.uid),
    };
  };

  if (!auth.apiKey) {
    return finalize(
      'missing_api_key',
      `No API key configured for ${getProviderDisplayName(provider)}.`
    );
  }
  if (!auth.modelId) {
    return finalize(
      'missing_model_env',
      `No model configured. Set ${getModelEnvVarLabel(provider)} on the server or provide a model override.`
    );
  }

  try {
    if (provider === 'gemini') {
      const base = (process.env.INFRA_GEMINI_BASE_URL?.trim() || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
      const res = await fetch(
        `${base}/v1beta/models/${encodeURIComponent(auth.modelId)}?key=${encodeURIComponent(auth.apiKey)}`,
        {
          method: 'GET',
          headers: { 'User-Agent': 'aistudio-build' },
          signal: AbortSignal.timeout(8000),
        }
      );
      if (res.ok) {
        return finalize('verified', `Gemini connection verified (${auth.modelId}).`);
      }
      if (res.status === 401 || res.status === 403 || res.status === 400) {
        return finalize('auth_failed', `Gemini rejected credentials or model (${res.status}).`);
      }
      if (res.status === 404) {
        return finalize('missing_model_env', `Configured Gemini model was not found (${res.status}).`);
      }
      if (res.status === 429) {
        return finalize('rate_limited', 'Gemini API is currently rate limited (429).');
      }
      return finalize('unreachable', `Gemini verification returned HTTP ${res.status}.`);
    }

    if (provider === 'claude') {
      const base = (auth.baseUrl || process.env.INFRA_ANTHROPIC_BASE_URL?.trim() || 'https://api.anthropic.com').replace(/\/+$/, '');
      const res = await fetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': auth.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: auth.modelId,
          max_tokens: 1,
          messages: [{ role: 'user', content: 'ping' }],
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        return finalize('verified', `Claude connection verified (${auth.modelId}).`);
      }
      if (res.status === 401 || res.status === 403) {
        return finalize('auth_failed', `Anthropic rejected credentials (${res.status}).`);
      }
      if (res.status === 404) {
        return finalize('missing_model_env', `Configured Claude model not found (${res.status}).`);
      }
      if (res.status === 429) {
        return finalize('rate_limited', 'Anthropic API is rate limited (429).');
      }
      return finalize('unreachable', `Claude verification returned HTTP ${res.status}.`);
    }

    // ChatGPT or Codex (OpenAI compatible)
    const base = (auth.baseUrl || process.env.INFRA_OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const res = await fetch(`${base}/models/${encodeURIComponent(auth.modelId)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${auth.apiKey}`,
      },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      return finalize('verified', `${getProviderDisplayName(provider)} connection verified (${auth.modelId}).`);
    }
    if (res.status === 401 || res.status === 403) {
      return finalize('auth_failed', `OpenAI rejected credentials (${res.status}).`);
    }
    if (res.status === 429) {
      return finalize('rate_limited', 'OpenAI API is rate limited (429).');
    }
    if (res.status === 404) {
      return finalize('missing_model_env', `Configured model not found or inaccessible (${res.status}).`);
    }
    return finalize('unreachable', `Verification returned HTTP ${res.status}.`);
  } catch (err: any) {
    return finalize('unreachable', err?.message || 'Network verification failed.');
  }
}

export function deleteUserAiConnections(uid: string): void {
  const safeUid = (uid || '').trim();
  if (!safeUid) return;
  userConnCache.delete(safeUid);
  saveConnections();
}
