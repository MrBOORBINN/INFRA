import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { redactSecrets } from './safetyEngine';
import { resolveDataDir, resolveDataFile } from './runtimePaths';

export type IntegrationId =
  | 'google_drive'
  | 'github'
  | 'gmail'
  | 'google_calendar'
  | 'discord'
  | 'notion'
  | 'google_sheets'
  | 'dropbox'
  | 'gitlab'
  | 'trello'
  | 'figma'
  | 'slack'
  | 'onedrive';

export type IntegrationCategory =
  | 'Google Workspace'
  | 'Developer & Code'
  | 'Productivity'
  | 'Cloud Storage'
  | 'Communication'
  | 'Design & Product';

export interface IntegrationDefinition {
  id: IntegrationId;
  name: string;
  category: IntegrationCategory;
  description: string;
  brandColor: string;
  authType: 'google_workspace' | 'oauth2' | 'trello_oauth';
  scopes: string[];
  permissionsSummary: string[];
  requiredEnvVars: string[];
  defaultActionLabel: string;
}

export const INTEGRATION_CATALOG: IntegrationDefinition[] = [
  {
    id: 'google_drive',
    name: 'Google Drive',
    category: 'Google Workspace',
    description: 'Search, list, and read metadata from your Drive files and folders inside INFRA.',
    brandColor: '#0F9D58',
    authType: 'google_workspace',
    scopes: ['https://www.googleapis.com/auth/drive.readonly'],
    permissionsSummary: ['View Drive files & folders (read-only)', 'Read file metadata'],
    requiredEnvVars: [],
    defaultActionLabel: 'List Recent Files',
  },
  {
    id: 'gmail',
    name: 'Gmail',
    category: 'Google Workspace',
    description: 'Read recent inbox threads and search email subjects with read-only Gmail access.',
    brandColor: '#EA4335',
    authType: 'google_workspace',
    scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
    permissionsSummary: ['Read Gmail messages & subjects (read-only)'],
    requiredEnvVars: [],
    defaultActionLabel: 'Check Recent Emails',
  },
  {
    id: 'google_calendar',
    name: 'Google Calendar',
    category: 'Google Workspace',
    description: 'Inspect upcoming schedule events and create calendar reminders with permission.',
    brandColor: '#4285F4',
    authType: 'google_workspace',
    scopes: ['https://www.googleapis.com/auth/calendar'],
    permissionsSummary: ['View calendars & events', 'Create or update approved events'],
    requiredEnvVars: [],
    defaultActionLabel: 'Upcoming Events',
  },
  {
    id: 'google_sheets',
    name: 'Google Sheets',
    category: 'Google Workspace',
    description: 'Inspect spreadsheets and read range data directly into your INFRA analysis.',
    brandColor: '#34A853',
    authType: 'google_workspace',
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'],
    permissionsSummary: ['Read Google Sheets spreadsheets (read-only)'],
    requiredEnvVars: [],
    defaultActionLabel: 'Verify Sheets Access',
  },
  {
    id: 'github',
    name: 'GitHub',
    category: 'Developer & Code',
    description: 'Connect repositories, issues, and account metadata via GitHub OAuth.',
    brandColor: '#24292F',
    authType: 'oauth2',
    scopes: ['read:user', 'repo'],
    permissionsSummary: ['Read profile identity', 'Access repositories for workspace sync'],
    requiredEnvVars: ['GITHUB_CLIENT_ID', 'GITHUB_CLIENT_SECRET'],
    defaultActionLabel: 'List Repositories',
  },
  {
    id: 'gitlab',
    name: 'GitLab',
    category: 'Developer & Code',
    description: 'Access GitLab projects, merge requests, and repository structure securely.',
    brandColor: '#FC6D26',
    authType: 'oauth2',
    scopes: ['read_user', 'read_api'],
    permissionsSummary: ['Read GitLab user profile', 'Read API projects & merge requests'],
    requiredEnvVars: ['GITLAB_CLIENT_ID', 'GITLAB_CLIENT_SECRET'],
    defaultActionLabel: 'List Projects',
  },
  {
    id: 'notion',
    name: 'Notion',
    category: 'Productivity',
    description: 'Search Notion databases and workspace pages connected by the user.',
    brandColor: '#FFFFFF',
    authType: 'oauth2',
    scopes: ['read_content'],
    permissionsSummary: ['Read shared Notion pages and databases'],
    requiredEnvVars: ['NOTION_CLIENT_ID', 'NOTION_CLIENT_SECRET'],
    defaultActionLabel: 'Search Workspace Pages',
  },
  {
    id: 'trello',
    name: 'Trello',
    category: 'Productivity',
    description: 'View Trello boards, lists, and project cards directly from INFRA.',
    brandColor: '#0079BF',
    authType: 'trello_oauth',
    scopes: ['read'],
    permissionsSummary: ['Read Trello boards, lists, and cards'],
    requiredEnvVars: ['TRELLO_API_KEY'],
    defaultActionLabel: 'List Boards',
  },
  {
    id: 'dropbox',
    name: 'Dropbox',
    category: 'Cloud Storage',
    description: 'Browse Dropbox folders and file metadata in your personal account.',
    brandColor: '#0061FF',
    authType: 'oauth2',
    scopes: ['files.metadata.read', 'account_info.read'],
    permissionsSummary: ['Read account profile', 'Read Dropbox file & folder metadata'],
    requiredEnvVars: ['DROPBOX_CLIENT_ID', 'DROPBOX_CLIENT_SECRET'],
    defaultActionLabel: 'List Root Folder',
  },
  {
    id: 'onedrive',
    name: 'OneDrive',
    category: 'Cloud Storage',
    description: 'Connect Microsoft OneDrive files and personal cloud folders via Microsoft Graph.',
    brandColor: '#0078D4',
    authType: 'oauth2',
    scopes: ['Files.Read', 'User.Read'],
    permissionsSummary: ['Read OneDrive files (read-only)', 'Read Microsoft profile'],
    requiredEnvVars: ['ONEDRIVE_CLIENT_ID', 'ONEDRIVE_CLIENT_SECRET'],
    defaultActionLabel: 'List OneDrive Items',
  },
  {
    id: 'slack',
    name: 'Slack',
    category: 'Communication',
    description: 'Inspect Slack workspace channels and team metadata with scoped OAuth.',
    brandColor: '#4A154B',
    authType: 'oauth2',
    scopes: ['channels:read', 'users:read'],
    permissionsSummary: ['View public channels', 'Read workspace identity'],
    requiredEnvVars: ['SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET'],
    defaultActionLabel: 'List Channels',
  },
  {
    id: 'discord',
    name: 'Discord',
    category: 'Communication',
    description: 'Connect Discord identity and server memberships for developer community workflows.',
    brandColor: '#5865F2',
    authType: 'oauth2',
    scopes: ['identify', 'guilds'],
    permissionsSummary: ['Read Discord username', 'View joined servers'],
    requiredEnvVars: ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET'],
    defaultActionLabel: 'List Servers',
  },
  {
    id: 'figma',
    name: 'Figma',
    category: 'Design & Product',
    description: 'Connect Figma design identity and inspect team/project references.',
    brandColor: '#F24E1E',
    authType: 'oauth2',
    scopes: ['current_user:read'],
    permissionsSummary: ['Read Figma account profile'],
    requiredEnvVars: ['FIGMA_CLIENT_ID', 'FIGMA_CLIENT_SECRET'],
    defaultActionLabel: 'Check Figma Profile',
  },
];

export type IntegrationStatus =
  | 'not_connected'
  | 'connecting'
  | 'connected'
  | 'expired_reconnect_required'
  | 'error';

export interface IntegrationSettings {
  autoContext: boolean;
  readOnly: boolean;
  syncNotifications: boolean;
}

interface StoredIntegrationRecord {
  integrationId: IntegrationId;
  enabled: boolean;
  status?: IntegrationStatus;
  connectedAt: string;
  expiresAt?: number;
  lastError?: string;
  accountLabel?: string;
  accountEmail?: string;
  scopes: string[];
  settings: IntegrationSettings;
  encryptedSecret?: {
    iv: string;
    tag: string;
    ciphertext: string;
  };
}

export interface IntegrationPublicView {
  id: IntegrationId;
  name: string;
  category: IntegrationCategory;
  description: string;
  brandColor: string;
  authType: 'google_workspace' | 'oauth2' | 'trello_oauth';
  scopes: string[];
  permissionsSummary: string[];
  requiredEnvVars: string[];
  defaultActionLabel: string;
  configured: boolean;
  connected: boolean;
  status: IntegrationStatus;
  enabled: boolean;
  connectedAt?: string;
  expiresAt?: number;
  lastError?: string;
  accountLabel?: string;
  accountEmail?: string;
  settings: IntegrationSettings;
  callbackUrl: string;
}

interface StoredUserIntegrationsFile {
  uid: string;
  records: Partial<Record<IntegrationId, StoredIntegrationRecord>>;
  updatedAt: string;
}

interface PendingOAuthState {
  state: string;
  uid: string;
  integrationId: IntegrationId;
  redirectUri: string;
  nonceHash?: string;
  codeVerifier?: string;
  createdAt: number;
}

const DATA_DIR = resolveDataDir('user_integrations');
const INTEGRATION_KEY_FILE = resolveDataFile('.integration_key');

let cachedEncryptionKey: Buffer | null = null;
const pendingStates = new Map<string, PendingOAuthState>();

function getEncryptionKey(): Buffer {
  if (cachedEncryptionKey) return cachedEncryptionKey;
  let secret =
    process.env.INFRA_AI_CONN_ENCRYPTION_SECRET?.trim() ||
    process.env.JWT_SECRET?.trim() ||
    '';

  if (!secret) {
    try {
      if (fs.existsSync(INTEGRATION_KEY_FILE)) {
        secret = fs.readFileSync(INTEGRATION_KEY_FILE, 'utf8').trim();
      }
      if (!secret) {
        secret = crypto.randomBytes(32).toString('hex');
        fs.writeFileSync(INTEGRATION_KEY_FILE, secret, { encoding: 'utf8', mode: 0o600 });
      }
    } catch {
      secret = crypto.randomBytes(32).toString('hex');
    }
  }
  cachedEncryptionKey = crypto.createHash('sha256').update(secret).digest();
  return cachedEncryptionKey;
}

function encryptSecret(plaintext: string): { iv: string; tag: string; ciphertext: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    ciphertext: enc.toString('base64'),
  };
}

function decryptSecret(payload?: { iv: string; tag: string; ciphertext: string }): string | null {
  if (!payload?.iv || !payload?.tag || !payload?.ciphertext) return null;
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getEncryptionKey(),
      Buffer.from(payload.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(payload.ciphertext, 'base64')),
      decipher.final(),
    ]);
    return dec.toString('utf8');
  } catch {
    return null;
  }
}

function getUserFilePath(uid: string): string {
  const safeUid = (uid || 'user').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96) || 'user';
  return path.join(DATA_DIR, `${safeUid}.json`);
}

function loadUserFile(uid: string): StoredUserIntegrationsFile {
  const fp = getUserFilePath(uid);
  if (fs.existsSync(fp)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (parsed && parsed.uid === uid && parsed.records) {
        return parsed;
      }
    } catch {}
  }
  return { uid, records: {}, updatedAt: new Date().toISOString() };
}

function saveUserFile(uid: string, file: StoredUserIntegrationsFile): void {
  const fp = getUserFilePath(uid);
  const tmp = `${fp}.tmp.${process.pid}.${Date.now()}`;
  file.updatedAt = new Date().toISOString();
  fs.writeFileSync(tmp, JSON.stringify(file, null, 2), 'utf8');
  fs.renameSync(tmp, fp);
}

export function deleteUserIntegrations(uid: string): void {
  const fp = getUserFilePath(uid);
  if (fs.existsSync(fp)) {
    try {
      fs.unlinkSync(fp);
    } catch {}
  }
}

export function isValidIntegrationId(id: string): id is IntegrationId {
  return INTEGRATION_CATALOG.some((item) => item.id === id);
}

export function getIntegrationDefinition(id: IntegrationId): IntegrationDefinition {
  return INTEGRATION_CATALOG.find((item) => item.id === id)!;
}

export function resolveOAuthAppBaseUrl(requestOrigin?: string): string {
  const envUrl =
    process.env.APP_BASE_URL?.trim() ||
    process.env.APP_URL?.trim() ||
    process.env.PUBLIC_APP_URL?.trim() ||
    '';
  if (envUrl) {
    return envUrl.replace(/\/+$/, '');
  }
  if (requestOrigin && /^https?:\/\//i.test(requestOrigin)) {
    return requestOrigin.replace(/\/+$/, '');
  }
  return 'http://localhost:3000';
}

export function getOAuthCallbackUrl(requestOrigin?: string): string {
  return `${resolveOAuthAppBaseUrl(requestOrigin)}/auth/oauth/callback`;
}

export function isIntegrationConfigured(def: IntegrationDefinition): boolean {
  if (def.authType === 'google_workspace') return true;
  return def.requiredEnvVars.every((key) => {
    const val = (process.env[key] || '').trim();
    return val.length > 0 && !/^(your_|placeholder|changeme)/i.test(val);
  });
}

function defaultSettings(): IntegrationSettings {
  return { autoContext: true, readOnly: true, syncNotifications: false };
}

function computeIntegrationStatus(rec?: StoredIntegrationRecord): IntegrationStatus {
  if (!rec || !rec.encryptedSecret) return 'not_connected';
  if (rec.status === 'expired_reconnect_required' || rec.status === 'error') {
    return rec.status;
  }
  if (typeof rec.expiresAt === 'number' && rec.expiresAt > 0 && Date.now() >= rec.expiresAt) {
    return 'expired_reconnect_required';
  }
  return 'connected';
}

export function listIntegrationsForUser(uid: string, requestOrigin?: string): IntegrationPublicView[] {
  const file = loadUserFile(uid);
  const callbackUrl = getOAuthCallbackUrl(requestOrigin);

  return INTEGRATION_CATALOG.map((def) => {
    const rec = file.records[def.id];
    const status = computeIntegrationStatus(rec);
    const connected = status === 'connected' || status === 'expired_reconnect_required';
    return {
      ...def,
      configured: isIntegrationConfigured(def),
      connected,
      status,
      enabled: connected ? rec!.enabled !== false : false,
      connectedAt: rec?.connectedAt,
      expiresAt: rec?.expiresAt,
      lastError: rec?.lastError,
      accountLabel: rec?.accountLabel,
      accountEmail: rec?.accountEmail,
      settings: rec?.settings ? { ...defaultSettings(), ...rec.settings } : defaultSettings(),
      callbackUrl,
    };
  });
}

function saveConnectionRecord(
  uid: string,
  integrationId: IntegrationId,
  tokenPayload: Record<string, any>,
  meta: { accountLabel?: string; accountEmail?: string; scopes?: string[]; expiresAt?: number }
): IntegrationPublicView[] {
  const file = loadUserFile(uid);
  const prev = file.records[integrationId];
  file.records[integrationId] = {
    integrationId,
    enabled: true,
    status: 'connected',
    connectedAt: new Date().toISOString(),
    expiresAt: meta.expiresAt,
    lastError: undefined,
    accountLabel: meta.accountLabel || prev?.accountLabel,
    accountEmail: meta.accountEmail || prev?.accountEmail,
    scopes: meta.scopes || getIntegrationDefinition(integrationId).scopes,
    settings: prev?.settings || defaultSettings(),
    encryptedSecret: encryptSecret(JSON.stringify(tokenPayload)),
  };
  saveUserFile(uid, file);
  return listIntegrationsForUser(uid);
}

export function markIntegrationAttention(
  uid: string,
  integrationId: IntegrationId,
  status: 'expired_reconnect_required' | 'error',
  lastError: string
): void {
  const file = loadUserFile(uid);
  const existing = file.records[integrationId];
  if (!existing) return;
  existing.status = status;
  existing.lastError = lastError.slice(0, 240);
  file.records[integrationId] = existing;
  saveUserFile(uid, file);
}

export function getUserIntegrationAccessToken(
  uid: string,
  integrationId: IntegrationId
): { accessToken: string; readOnly: boolean; enabled: boolean } | null {
  if (!uid) return null;
  const file = loadUserFile(uid);
  const rec = file.records[integrationId];
  if (!rec || !rec.encryptedSecret) return null;
  if (rec.enabled === false) return null;
  if (rec.expiresAt && rec.expiresAt <= Date.now()) return null;
  const raw = decryptSecret(rec.encryptedSecret);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const accessToken = typeof parsed?.accessToken === 'string' ? parsed.accessToken.trim() : '';
    if (!accessToken) return null;
    return {
      accessToken,
      readOnly: rec.settings?.readOnly !== false,
      enabled: rec.enabled !== false,
    };
  } catch {
    return null;
  }
}

export function updateIntegrationSettings(
  uid: string,
  integrationId: IntegrationId,
  patch: { enabled?: boolean; settings?: Partial<IntegrationSettings> }
): IntegrationPublicView[] {
  const file = loadUserFile(uid);
  const existing = file.records[integrationId];
  if (!existing) {
    throw new Error('Integration is not connected.');
  }
  if (typeof patch.enabled === 'boolean') {
    existing.enabled = patch.enabled;
  }
  if (patch.settings && typeof patch.settings === 'object') {
    existing.settings = {
      ...defaultSettings(),
      ...existing.settings,
      ...(typeof patch.settings.autoContext === 'boolean' ? { autoContext: patch.settings.autoContext } : {}),
      ...(typeof patch.settings.readOnly === 'boolean' ? { readOnly: patch.settings.readOnly } : {}),
      ...(typeof patch.settings.syncNotifications === 'boolean'
        ? { syncNotifications: patch.settings.syncNotifications }
        : {}),
    };
  }
  file.records[integrationId] = existing;
  saveUserFile(uid, file);
  return listIntegrationsForUser(uid);
}

export function disconnectIntegration(uid: string, integrationId: IntegrationId): IntegrationPublicView[] {
  const file = loadUserFile(uid);
  delete file.records[integrationId];
  saveUserFile(uid, file);
  return listIntegrationsForUser(uid);
}

export async function connectGoogleWorkspaceToken(
  uid: string,
  integrationId: IntegrationId,
  googleAccessToken: string
): Promise<{ integrations: IntegrationPublicView[]; accountLabel: string }> {
  const def = getIntegrationDefinition(integrationId);
  if (def.authType !== 'google_workspace') {
    throw new Error(`${def.name} does not use Google Workspace token exchange.`);
  }
  const cleanToken = String(googleAccessToken || '').trim();
  if (!cleanToken) {
    throw new Error('Missing Google Workspace OAuth access token.');
  }

  // Verify the token directly against Google OAuth2 tokeninfo endpoint
  const infoRes = await fetch(
    `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(cleanToken)}`,
    { signal: AbortSignal.timeout(6000) }
  );
  if (!infoRes.ok) {
    throw new Error('Google Workspace access token could not be verified. Please reconnect.');
  }
  const info: any = await infoRes.json();
  const grantedScopeStr = String(info.scope || '');
  const accountEmail = typeof info.email === 'string' ? info.email : undefined;
  const accountLabel = accountEmail || 'Google Workspace Account';

  const expiresInSec = Number(info.expires_in);
  const expiresAt = Number.isFinite(expiresInSec) && expiresInSec > 0 ? Date.now() + expiresInSec * 1000 : undefined;

  const updated = saveConnectionRecord(
    uid,
    integrationId,
    { accessToken: cleanToken, grantedAt: Date.now() },
    {
      accountLabel,
      accountEmail,
      scopes: grantedScopeStr ? grantedScopeStr.split(/\s+/).filter(Boolean) : def.scopes,
      expiresAt,
    }
  );
  return { integrations: updated, accountLabel };
}

function prunePendingStates() {
  const cutoff = Date.now() - 10 * 60_000;
  for (const [k, v] of pendingStates.entries()) {
    if (v.createdAt < cutoff) pendingStates.delete(k);
  }
}

function createPkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { codeVerifier, codeChallenge };
}

export function buildThirdPartyOAuthUrl(
  uid: string,
  integrationId: IntegrationId,
  requestOrigin?: string
): { url: string; callbackUrl: string; state: string; stateNonce: string } {
  const def = getIntegrationDefinition(integrationId);
  if (def.authType === 'google_workspace') {
    throw new Error('Google Workspace integrations authenticate via Firebase Google OAuth popup.');
  }
  if (!isIntegrationConfigured(def)) {
    const err: any = new Error(
      `${def.name} requires server environment variables (${def.requiredEnvVars.join(', ')}) before connecting.`
    );
    err.code = 'CONFIG_REQUIRED';
    err.requiredEnvVars = def.requiredEnvVars;
    err.callbackUrl = getOAuthCallbackUrl(requestOrigin);
    throw err;
  }

  prunePendingStates();
  const state = crypto.randomBytes(24).toString('hex');
  const stateNonce = crypto.randomBytes(24).toString('base64url');
  const nonceHash = crypto.createHash('sha256').update(stateNonce).digest('hex');
  const callbackUrl = getOAuthCallbackUrl(requestOrigin);
  const usePkce = integrationId === 'gitlab' || integrationId === 'dropbox' || integrationId === 'onedrive';
  const pkce = usePkce ? createPkcePair() : undefined;

  pendingStates.set(state, {
    state,
    uid,
    integrationId,
    redirectUri: callbackUrl,
    nonceHash,
    codeVerifier: pkce?.codeVerifier,
    createdAt: Date.now(),
  });

  if (integrationId === 'github') {
    const params = new URLSearchParams({
      client_id: process.env.GITHUB_CLIENT_ID!.trim(),
      redirect_uri: callbackUrl,
      scope: def.scopes.join(' '),
      state,
    });
    return { url: `https://github.com/login/oauth/authorize?${params}`, callbackUrl, state, stateNonce };
  }

  if (integrationId === 'gitlab') {
    const params = new URLSearchParams({
      client_id: process.env.GITLAB_CLIENT_ID!.trim(),
      redirect_uri: callbackUrl,
      response_type: 'code',
      scope: def.scopes.join(' '),
      state,
      ...(pkce ? { code_challenge: pkce.codeChallenge, code_challenge_method: 'S256' } : {}),
    });
    return { url: `https://gitlab.com/oauth/authorize?${params}`, callbackUrl, state, stateNonce };
  }

  if (integrationId === 'discord') {
    const params = new URLSearchParams({
      client_id: process.env.DISCORD_CLIENT_ID!.trim(),
      redirect_uri: callbackUrl,
      response_type: 'code',
      scope: def.scopes.join(' '),
      state,
    });
    return { url: `https://discord.com/oauth2/authorize?${params}`, callbackUrl, state, stateNonce };
  }

  if (integrationId === 'notion') {
    const params = new URLSearchParams({
      client_id: process.env.NOTION_CLIENT_ID!.trim(),
      redirect_uri: callbackUrl,
      response_type: 'code',
      owner: 'user',
      state,
    });
    return { url: `https://api.notion.com/v1/oauth/authorize?${params}`, callbackUrl, state, stateNonce };
  }

  if (integrationId === 'dropbox') {
    const params = new URLSearchParams({
      client_id: process.env.DROPBOX_CLIENT_ID!.trim(),
      redirect_uri: callbackUrl,
      response_type: 'code',
      token_access_type: 'offline',
      state,
      ...(pkce ? { code_challenge: pkce.codeChallenge, code_challenge_method: 'S256' } : {}),
    });
    return { url: `https://www.dropbox.com/oauth2/authorize?${params}`, callbackUrl, state, stateNonce };
  }

  if (integrationId === 'onedrive') {
    const params = new URLSearchParams({
      client_id: process.env.ONEDRIVE_CLIENT_ID!.trim(),
      redirect_uri: callbackUrl,
      response_type: 'code',
      scope: def.scopes.join(' '),
      state,
      ...(pkce ? { code_challenge: pkce.codeChallenge, code_challenge_method: 'S256' } : {}),
    });
    return {
      url: `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?${params}`,
      callbackUrl,
      state,
      stateNonce,
    };
  }

  if (integrationId === 'slack') {
    const params = new URLSearchParams({
      client_id: process.env.SLACK_CLIENT_ID!.trim(),
      redirect_uri: callbackUrl,
      user_scope: def.scopes.join(','),
      state,
    });
    return { url: `https://slack.com/oauth/v2/authorize?${params}`, callbackUrl, state, stateNonce };
  }

  if (integrationId === 'figma') {
    const params = new URLSearchParams({
      client_id: process.env.FIGMA_CLIENT_ID!.trim(),
      redirect_uri: callbackUrl,
      scope: def.scopes.join(','),
      response_type: 'code',
      state,
    });
    return { url: `https://www.figma.com/oauth?${params}`, callbackUrl, state, stateNonce };
  }

  if (integrationId === 'trello') {
    const returnUrl = `${callbackUrl}?state=${encodeURIComponent(state)}&provider=trello`;
    const params = new URLSearchParams({
      expiration: 'never',
      name: 'INFRA Workspace',
      scope: 'read',
      response_type: 'fragment',
      key: process.env.TRELLO_API_KEY!.trim(),
      return_url: returnUrl,
    });
    return { url: `https://trello.com/1/authorize?${params}`, callbackUrl, state, stateNonce };
  }

  throw new Error(`Unsupported OAuth integration: ${integrationId}`);
}

export async function completeThirdPartyOAuthCallback(params: {
  code?: string;
  state?: string;
  nonceCookie?: string;
}): Promise<{ integrationId: IntegrationId; uid: string; accountLabel: string }> {
  const cleanState = String(params.state || '').trim();
  const cleanCode = String(params.code || '').trim();
  const pending = pendingStates.get(cleanState);
  if (!pending) {
    throw new Error('OAuth state is invalid or expired. Please restart connection from INFRA.');
  }
  pendingStates.delete(cleanState);

  if (pending.nonceHash && params.nonceCookie !== undefined) {
    const suppliedHash = crypto.createHash('sha256').update(String(params.nonceCookie)).digest('hex');
    const a = Buffer.from(pending.nonceHash, 'utf8');
    const b = Buffer.from(suppliedHash, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new Error('OAuth CSRF verification failed. Please retry from the same browser session.');
    }
  }

  if (!cleanCode) {
    throw new Error('Authorization code was not returned by provider.');
  }

  const { uid, integrationId, redirectUri, codeVerifier } = pending;

  if (integrationId === 'github') {
    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: process.env.GITHUB_CLIENT_ID!.trim(),
        client_secret: process.env.GITHUB_CLIENT_SECRET!.trim(),
        code: cleanCode,
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const tokenData: any = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || 'GitHub OAuth token exchange failed.');
    }
    const userRes = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'INFRA-Workspace/1.0',
      },
      signal: AbortSignal.timeout(6000),
    });
    const ghUser: any = userRes.ok ? await userRes.json() : {};
    const accountLabel = ghUser.login ? `@${ghUser.login}` : 'GitHub User';
    saveConnectionRecord(uid, integrationId, { accessToken: tokenData.access_token }, { accountLabel, accountEmail: ghUser.email });
    return { integrationId, uid, accountLabel };
  }

  if (integrationId === 'gitlab') {
    const tokenRes = await fetch('https://gitlab.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GITLAB_CLIENT_ID!.trim(),
        client_secret: process.env.GITLAB_CLIENT_SECRET!.trim(),
        code: cleanCode,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
      }),
      signal: AbortSignal.timeout(8000),
    });
    const tokenData: any = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || 'GitLab OAuth token exchange failed.');
    }
    const userRes = await fetch('https://gitlab.com/api/v4/user', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(6000),
    });
    const glUser: any = userRes.ok ? await userRes.json() : {};
    const accountLabel = glUser.username ? `@${glUser.username}` : 'GitLab User';
    const expiresAt = Number(tokenData.expires_in) > 0 ? Date.now() + Number(tokenData.expires_in) * 1000 : undefined;
    saveConnectionRecord(uid, integrationId, { accessToken: tokenData.access_token, refreshToken: tokenData.refresh_token }, { accountLabel, accountEmail: glUser.email, expiresAt });
    return { integrationId, uid, accountLabel };
  }

  if (integrationId === 'discord') {
    const tokenRes = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID!.trim(),
        client_secret: process.env.DISCORD_CLIENT_SECRET!.trim(),
        grant_type: 'authorization_code',
        code: cleanCode,
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const tokenData: any = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || 'Discord OAuth token exchange failed.');
    }
    const userRes = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(6000),
    });
    const dUser: any = userRes.ok ? await userRes.json() : {};
    const accountLabel = dUser.username || 'Discord User';
    const expiresAt = Number(tokenData.expires_in) > 0 ? Date.now() + Number(tokenData.expires_in) * 1000 : undefined;
    saveConnectionRecord(uid, integrationId, { accessToken: tokenData.access_token, refreshToken: tokenData.refresh_token }, { accountLabel, accountEmail: dUser.email, expiresAt });
    return { integrationId, uid, accountLabel };
  }

  if (integrationId === 'notion') {
    const basic = Buffer.from(
      `${process.env.NOTION_CLIENT_ID!.trim()}:${process.env.NOTION_CLIENT_SECRET!.trim()}`
    ).toString('base64');
    const tokenRes = await fetch('https://api.notion.com/v1/oauth/token', {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        code: cleanCode,
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const tokenData: any = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || 'Notion OAuth token exchange failed.');
    }
    const accountLabel = tokenData.workspace_name || tokenData.owner?.user?.name || 'Notion Workspace';
    saveConnectionRecord(uid, integrationId, { accessToken: tokenData.access_token }, { accountLabel });
    return { integrationId, uid, accountLabel };
  }

  if (integrationId === 'dropbox') {
    const tokenRes = await fetch('https://api.dropboxapi.com/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: cleanCode,
        grant_type: 'authorization_code',
        client_id: process.env.DROPBOX_CLIENT_ID!.trim(),
        client_secret: process.env.DROPBOX_CLIENT_SECRET!.trim(),
        redirect_uri: redirectUri,
        ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
      }),
      signal: AbortSignal.timeout(8000),
    });
    const tokenData: any = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || 'Dropbox OAuth token exchange failed.');
    }
    const userRes = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(6000),
    });
    const dbxUser: any = userRes.ok ? await userRes.json() : {};
    const accountLabel = dbxUser.name?.display_name || dbxUser.email || 'Dropbox Account';
    const expiresAt = Number(tokenData.expires_in) > 0 ? Date.now() + Number(tokenData.expires_in) * 1000 : undefined;
    saveConnectionRecord(uid, integrationId, { accessToken: tokenData.access_token, refreshToken: tokenData.refresh_token }, { accountLabel, accountEmail: dbxUser.email, expiresAt });
    return { integrationId, uid, accountLabel };
  }

  if (integrationId === 'onedrive') {
    const tokenRes = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.ONEDRIVE_CLIENT_ID!.trim(),
        client_secret: process.env.ONEDRIVE_CLIENT_SECRET!.trim(),
        code: cleanCode,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
        ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
      }),
      signal: AbortSignal.timeout(8000),
    });
    const tokenData: any = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description || 'OneDrive OAuth token exchange failed.');
    }
    const meRes = await fetch('https://graph.microsoft.com/v1.0/me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(6000),
    });
    const me: any = meRes.ok ? await meRes.json() : {};
    const accountLabel = me.displayName || me.userPrincipalName || 'OneDrive Account';
    const expiresAt = Number(tokenData.expires_in) > 0 ? Date.now() + Number(tokenData.expires_in) * 1000 : undefined;
    saveConnectionRecord(uid, integrationId, { accessToken: tokenData.access_token, refreshToken: tokenData.refresh_token }, { accountLabel, accountEmail: me.mail || me.userPrincipalName, expiresAt });
    return { integrationId, uid, accountLabel };
  }

  if (integrationId === 'slack') {
    const tokenRes = await fetch('https://slack.com/api/oauth.v2.access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.SLACK_CLIENT_ID!.trim(),
        client_secret: process.env.SLACK_CLIENT_SECRET!.trim(),
        code: cleanCode,
        redirect_uri: redirectUri,
      }),
      signal: AbortSignal.timeout(8000),
    });
    const tokenData: any = await tokenRes.json();
    const userAccessToken = tokenData.authed_user?.access_token || tokenData.access_token;
    if (!tokenData.ok || !userAccessToken) {
      throw new Error(tokenData.error || 'Slack OAuth token exchange failed.');
    }
    const accountLabel = tokenData.team?.name || 'Slack Workspace';
    saveConnectionRecord(uid, integrationId, { accessToken: userAccessToken }, { accountLabel });
    return { integrationId, uid, accountLabel };
  }

  if (integrationId === 'figma') {
    const tokenRes = await fetch('https://api.figma.com/v1/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.FIGMA_CLIENT_ID!.trim(),
        client_secret: process.env.FIGMA_CLIENT_SECRET!.trim(),
        redirect_uri: redirectUri,
        code: cleanCode,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(8000),
    });
    const tokenData: any = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.message || 'Figma OAuth token exchange failed.');
    }
    const meRes = await fetch('https://api.figma.com/v1/me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(6000),
    });
    const me: any = meRes.ok ? await meRes.json() : {};
    const accountLabel = me.handle || me.email || 'Figma Account';
    saveConnectionRecord(uid, integrationId, { accessToken: tokenData.access_token, refreshToken: tokenData.refresh_token }, { accountLabel, accountEmail: me.email });
    return { integrationId, uid, accountLabel };
  }

  throw new Error(`Callback handler not implemented for ${integrationId}`);
}

export async function completeTrelloFragmentAuth(
  uid: string,
  state: string,
  token: string
): Promise<{ integrations: IntegrationPublicView[]; accountLabel: string }> {
  const pending = pendingStates.get(state);
  if (!pending || pending.uid !== uid || pending.integrationId !== 'trello') {
    throw new Error('Invalid or expired Trello OAuth state.');
  }
  pendingStates.delete(state);
  const apiKey = process.env.TRELLO_API_KEY?.trim() || '';
  if (!apiKey || !token.trim()) {
    throw new Error('Missing Trello credentials.');
  }
  const meRes = await fetch(
    `https://api.trello.com/1/members/me?key=${encodeURIComponent(apiKey)}&token=${encodeURIComponent(token.trim())}`,
    { signal: AbortSignal.timeout(6000) }
  );
  if (!meRes.ok) {
    throw new Error('Could not verify Trello member token.');
  }
  const me: any = await meRes.json();
  const accountLabel = me.username ? `@${me.username}` : me.fullName || 'Trello User';
  const updated = saveConnectionRecord(
    uid,
    'trello',
    { accessToken: token.trim() },
    { accountLabel, accountEmail: me.email }
  );
  return { integrations: updated, accountLabel };
}

export async function executeIntegrationQuery(
  uid: string,
  integrationId: IntegrationId,
  query?: string,
  allowAutoRefresh: boolean = true
): Promise<{ ok: boolean; items: Array<{ title: string; subtitle?: string; url?: string }>; message: string; needsReconnect?: boolean }> {
  const file = loadUserFile(uid);
  const rec = file.records[integrationId];
  if (!rec || !rec.encryptedSecret) {
    return { ok: false, items: [], message: `${getIntegrationDefinition(integrationId).name} is not connected.` };
  }
  if (!rec.enabled) {
    return { ok: false, items: [], message: `${getIntegrationDefinition(integrationId).name} is currently disabled.` };
  }
  if (allowAutoRefresh && typeof rec.expiresAt === 'number' && rec.expiresAt > 0 && Date.now() >= rec.expiresAt - 30_000) {
    const refreshed = await refreshIntegrationToken(uid, integrationId);
    if (!refreshed.ok) {
      markIntegrationAttention(uid, integrationId, 'expired_reconnect_required', refreshed.message);
      return { ok: false, items: [], message: `${getIntegrationDefinition(integrationId).name} session expired. Reconnect required.`, needsReconnect: true };
    }
    return executeIntegrationQuery(uid, integrationId, query, false);
  }
  const decryptedRaw = decryptSecret(rec.encryptedSecret);
  if (!decryptedRaw) {
    markIntegrationAttention(uid, integrationId, 'expired_reconnect_required', 'Stored token could not be decrypted.');
    return { ok: false, items: [], message: 'Stored integration token could not be decrypted. Reconnect to refresh.', needsReconnect: true };
  }
  const tokenObj = JSON.parse(decryptedRaw);
  const accessToken = String(tokenObj.accessToken || '');
  const q = (query || '').trim();

  const runProviderQuery = async (): Promise<{
    ok: boolean;
    items: Array<{ title: string; subtitle?: string; url?: string }>;
    message: string;
    httpStatus?: number;
  }> => {
    switch (integrationId) {
      case 'google_drive': {
        const searchQ = q ? `&q=${encodeURIComponent(`name contains '${q.replace(/'/g, "\\'")}' and trashed = false`)}` : `&q=${encodeURIComponent('trashed = false')}`;
        const r = await fetch(
          `https://www.googleapis.com/drive/v3/files?pageSize=8&fields=files(id,name,mimeType,webViewLink)${searchQ}`,
          { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(7000) }
        );
        if (!r.ok) return { ok: false, items: [], message: `Google Drive returned HTTP ${r.status}. Reconnect if session expired.`, httpStatus: r.status };
        const d: any = await r.json();
        const items = (d.files || []).map((f: any) => ({ title: f.name, subtitle: f.mimeType, url: f.webViewLink }));
        return { ok: true, items, message: `Loaded ${items.length} Google Drive file(s).` };
      }

      case 'gmail': {
        const r = await fetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=6${q ? `&q=${encodeURIComponent(q)}` : ''}`,
          { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(7000) }
        );
        if (!r.ok) return { ok: false, items: [], message: `Gmail returned HTTP ${r.status}. Reconnect if session expired.`, httpStatus: r.status };
        const d: any = await r.json();
        const ids: string[] = (d.messages || []).slice(0, 5).map((m: any) => m.id);
        const items: Array<{ title: string; subtitle?: string }> = [];
        for (const id of ids) {
          const msgRes = await fetch(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From`,
            { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(4000) }
          );
          if (msgRes.ok) {
            const md: any = await msgRes.json();
            const hdrs = md.payload?.headers || [];
            const subject = hdrs.find((h: any) => h.name === 'Subject')?.value || '(No Subject)';
            const from = hdrs.find((h: any) => h.name === 'From')?.value || '';
            items.push({ title: subject, subtitle: from });
          }
        }
        return { ok: true, items, message: `Loaded ${items.length} recent Gmail thread(s).` };
      }

      case 'google_calendar': {
        const r = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=8&singleEvents=true&orderBy=startTime&timeMin=${encodeURIComponent(new Date().toISOString())}`,
          { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(7000) }
        );
        if (!r.ok) return { ok: false, items: [], message: `Google Calendar returned HTTP ${r.status}. Reconnect if session expired.`, httpStatus: r.status };
        const d: any = await r.json();
        const items = (d.items || []).map((ev: any) => ({
          title: ev.summary || '(Untitled Event)',
          subtitle: ev.start?.dateTime || ev.start?.date || '',
          url: ev.htmlLink,
        }));
        return { ok: true, items, message: `Loaded ${items.length} upcoming Calendar event(s).` };
      }

      case 'google_sheets': {
        const r = await fetch(
          `https://www.googleapis.com/drive/v3/files?pageSize=8&q=${encodeURIComponent("mimeType='application/vnd.google-apps.spreadsheet' and trashed = false")}&fields=files(id,name,webViewLink)`,
          { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(7000) }
        );
        if (!r.ok) return { ok: false, items: [], message: `Google Sheets access returned HTTP ${r.status}. Connect Google Drive or re-authorize Sheets.`, httpStatus: r.status };
        const d: any = await r.json();
        const items = (d.files || []).map((f: any) => ({ title: f.name, subtitle: f.id, url: f.webViewLink }));
        return { ok: true, items, message: `Verified Sheets connection (${items.length} spreadsheet(s) visible).` };
      }

      case 'github': {
        const r = await fetch('https://api.github.com/user/repos?sort=updated&per_page=8', {
          headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': 'INFRA-Workspace/1.0' },
          signal: AbortSignal.timeout(7000),
        });
        if (!r.ok) return { ok: false, items: [], message: `GitHub API returned HTTP ${r.status}.`, httpStatus: r.status };
        const repos: any[] = await r.json();
        const items = repos.map((repo) => ({
          title: repo.full_name,
          subtitle: repo.language || (repo.private ? 'Private' : 'Public'),
          url: repo.html_url,
        }));
        return { ok: true, items, message: `Loaded ${items.length} GitHub repositories.` };
      }

      case 'gitlab': {
        const r = await fetch('https://gitlab.com/api/v4/projects?membership=true&per_page=8', {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(7000),
        });
        if (!r.ok) return { ok: false, items: [], message: `GitLab API returned HTTP ${r.status}.`, httpStatus: r.status };
        const projects: any[] = await r.json();
        const items = projects.map((p) => ({
          title: p.path_with_namespace,
          subtitle: p.visibility,
          url: p.web_url,
        }));
        return { ok: true, items, message: `Loaded ${items.length} GitLab project(s).` };
      }

      case 'notion': {
        const r = await fetch('https://api.notion.com/v1/search', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Notion-Version': '2022-06-28',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ page_size: 8, ...(q ? { query: q } : {}) }),
          signal: AbortSignal.timeout(7000),
        });
        if (!r.ok) return { ok: false, items: [], message: `Notion API returned HTTP ${r.status}.`, httpStatus: r.status };
        const d: any = await r.json();
        const items = (d.results || []).map((page: any) => ({
          title:
            page.properties?.title?.title?.[0]?.plain_text ||
            page.properties?.Name?.title?.[0]?.plain_text ||
            page.title?.[0]?.plain_text ||
            page.object,
          subtitle: page.object,
          url: page.url,
        }));
        return { ok: true, items, message: `Loaded ${items.length} Notion item(s).` };
      }

      case 'trello': {
        const apiKey = process.env.TRELLO_API_KEY?.trim() || '';
        const r = await fetch(
          `https://api.trello.com/1/members/me/boards?fields=name,url,closed&key=${encodeURIComponent(apiKey)}&token=${encodeURIComponent(accessToken)}`,
          { signal: AbortSignal.timeout(7000) }
        );
        if (!r.ok) return { ok: false, items: [], message: `Trello API returned HTTP ${r.status}.`, httpStatus: r.status };
        const boards: any[] = await r.json();
        const items = boards.slice(0, 8).map((b) => ({ title: b.name, subtitle: b.closed ? 'Closed' : 'Open', url: b.url }));
        return { ok: true, items, message: `Loaded ${items.length} Trello board(s).` };
      }

      case 'dropbox': {
        const r = await fetch('https://api.dropboxapi.com/2/files/list_folder', {
          method: 'POST',
          headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: '', limit: 8 }),
          signal: AbortSignal.timeout(7000),
        });
        if (!r.ok) return { ok: false, items: [], message: `Dropbox API returned HTTP ${r.status}.`, httpStatus: r.status };
        const d: any = await r.json();
        const items = (d.entries || []).map((e: any) => ({ title: e.name, subtitle: e['.tag'] }));
        return { ok: true, items, message: `Loaded ${items.length} Dropbox entry(ies).` };
      }

      case 'onedrive': {
        const r = await fetch('https://graph.microsoft.com/v1.0/me/drive/root/children?$top=8', {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(7000),
        });
        if (!r.ok) return { ok: false, items: [], message: `OneDrive Graph API returned HTTP ${r.status}.`, httpStatus: r.status };
        const d: any = await r.json();
        const items = (d.value || []).map((it: any) => ({
          title: it.name,
          subtitle: it.folder ? 'Folder' : `${it.size || 0} bytes`,
          url: it.webUrl,
        }));
        return { ok: true, items, message: `Loaded ${items.length} OneDrive item(s).` };
      }

      case 'slack': {
        const r = await fetch('https://slack.com/api/conversations.list?types=public_channel&limit=8', {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(7000),
        });
        const d: any = await r.json();
        if (!d.ok) {
          const isAuthErr = d.error === 'invalid_auth' || d.error === 'token_revoked' || d.error === 'token_expired';
          return { ok: false, items: [], message: `Slack API error: ${d.error || r.status}`, httpStatus: isAuthErr ? 401 : r.status };
        }
        const items = (d.channels || []).map((c: any) => ({ title: `#${c.name}`, subtitle: `${c.num_members || 0} members` }));
        return { ok: true, items, message: `Loaded ${items.length} Slack channel(s).` };
      }

      case 'discord': {
        const r = await fetch('https://discord.com/api/users/@me/guilds?limit=8', {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(7000),
        });
        if (!r.ok) return { ok: false, items: [], message: `Discord API returned HTTP ${r.status}.`, httpStatus: r.status };
        const guilds: any[] = await r.json();
        const items = guilds.map((g) => ({ title: g.name, subtitle: g.owner ? 'Owner' : 'Member' }));
        return { ok: true, items, message: `Loaded ${items.length} Discord server(s).` };
      }

      case 'figma': {
        const r = await fetch('https://api.figma.com/v1/me', {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(7000),
        });
        if (!r.ok) return { ok: false, items: [], message: `Figma API returned HTTP ${r.status}.`, httpStatus: r.status };
        const me: any = await r.json();
        return {
          ok: true,
          items: [{ title: me.handle || 'Figma Account', subtitle: me.email || 'Connected' }],
          message: `Verified Figma connection for ${me.handle || me.email || 'user'}.`,
        };
      }
    }
  };

  try {
    const out = await runProviderQuery();
    if (out.ok) {
      if (rec.status && rec.status !== 'connected') {
        rec.status = 'connected';
        rec.lastError = undefined;
        file.records[integrationId] = rec;
        saveUserFile(uid, file);
      }
      return { ok: true, items: out.items, message: out.message };
    }

    const isAuthExpired = out.httpStatus === 401 || /\b401\b|invalid_auth|token_expired|token_revoked|expired/i.test(out.message);
    if (isAuthExpired) {
      if (allowAutoRefresh) {
        const refreshed = await refreshIntegrationToken(uid, integrationId);
        if (refreshed.ok) {
          return executeIntegrationQuery(uid, integrationId, query, false);
        }
      }
      markIntegrationAttention(uid, integrationId, 'expired_reconnect_required', out.message);
      return { ok: false, items: [], message: out.message, needsReconnect: true };
    }

    markIntegrationAttention(uid, integrationId, 'error', out.message);
    return { ok: false, items: [], message: out.message };
  } catch (err: any) {
    const errMsg = redactSecrets(err?.message || 'Integration query failed.');
    markIntegrationAttention(uid, integrationId, 'error', errMsg);
    return { ok: false, items: [], message: errMsg };
  }
}

export async function refreshIntegrationToken(
  uid: string,
  integrationId: IntegrationId
): Promise<{ ok: boolean; refreshed: boolean; message: string }> {
  const def = getIntegrationDefinition(integrationId);
  const file = loadUserFile(uid);
  const rec = file.records[integrationId];
  if (!rec || !rec.encryptedSecret) {
    return { ok: false, refreshed: false, message: `${def.name} is not connected.` };
  }
  const decryptedRaw = decryptSecret(rec.encryptedSecret);
  if (!decryptedRaw) {
    return { ok: false, refreshed: false, message: 'Stored integration token cannot be decrypted; reconnect required.' };
  }
  const tokenObj = JSON.parse(decryptedRaw);
  const refreshToken = typeof tokenObj.refreshToken === 'string' ? tokenObj.refreshToken.trim() : '';

  if (!refreshToken) {
    return {
      ok: false,
      refreshed: false,
      message: `${def.name} connection does not have a refresh token stored. Re-authorize via OAuth when expired.`,
    };
  }

  try {
    let tokenUrl = '';
    const params = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });

    if (integrationId === 'gitlab' && process.env.GITLAB_CLIENT_ID && process.env.GITLAB_CLIENT_SECRET) {
      tokenUrl = 'https://gitlab.com/oauth/token';
      params.set('client_id', process.env.GITLAB_CLIENT_ID.trim());
      params.set('client_secret', process.env.GITLAB_CLIENT_SECRET.trim());
    } else if (integrationId === 'discord' && process.env.DISCORD_CLIENT_ID && process.env.DISCORD_CLIENT_SECRET) {
      tokenUrl = 'https://discord.com/api/oauth2/token';
      params.set('client_id', process.env.DISCORD_CLIENT_ID.trim());
      params.set('client_secret', process.env.DISCORD_CLIENT_SECRET.trim());
    } else if (integrationId === 'dropbox' && process.env.DROPBOX_CLIENT_ID && process.env.DROPBOX_CLIENT_SECRET) {
      tokenUrl = 'https://api.dropboxapi.com/oauth2/token';
      params.set('client_id', process.env.DROPBOX_CLIENT_ID.trim());
      params.set('client_secret', process.env.DROPBOX_CLIENT_SECRET.trim());
    } else if (integrationId === 'onedrive' && process.env.ONEDRIVE_CLIENT_ID && process.env.ONEDRIVE_CLIENT_SECRET) {
      tokenUrl = 'https://login.microsoftonline.com/common/oauth2/v2.0/token';
      params.set('client_id', process.env.ONEDRIVE_CLIENT_ID.trim());
      params.set('client_secret', process.env.ONEDRIVE_CLIENT_SECRET.trim());
    } else if (integrationId === 'figma' && process.env.FIGMA_CLIENT_ID && process.env.FIGMA_CLIENT_SECRET) {
      tokenUrl = 'https://api.figma.com/v1/oauth/token';
      params.set('client_id', process.env.FIGMA_CLIENT_ID.trim());
      params.set('client_secret', process.env.FIGMA_CLIENT_SECRET.trim());
    } else {
      return {
        ok: false,
        refreshed: false,
        message: `${def.name} OAuth client environment variables are not configured for server token refresh.`,
      };
    }

    const res = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params,
      signal: AbortSignal.timeout(8000),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok || !data?.access_token) {
      return {
        ok: false,
        refreshed: false,
        message: data?.error_description || data?.error || `${def.name} token refresh failed (HTTP ${res.status}).`,
      };
    }

    const expiresAt = Number(data.expires_in) > 0 ? Date.now() + Number(data.expires_in) * 1000 : undefined;
    saveConnectionRecord(
      uid,
      integrationId,
      {
        ...tokenObj,
        accessToken: data.access_token,
        refreshToken: data.refresh_token || refreshToken,
        refreshedAt: Date.now(),
      },
      { accountLabel: rec.accountLabel, accountEmail: rec.accountEmail, scopes: rec.scopes, expiresAt }
    );
    return { ok: true, refreshed: true, message: `${def.name} access token refreshed cleanly.` };
  } catch (err: any) {
    return { ok: false, refreshed: false, message: redactSecrets(err?.message || 'Token refresh failed.') };
  }
}

export async function testIntegrationConnection(
  uid: string,
  integrationId: IntegrationId
): Promise<{
  ok: boolean;
  healthy: boolean;
  integrationId: IntegrationId;
  latencyMs: number;
  refreshed?: boolean;
  message: string;
}> {
  const startedAt = Date.now();
  const def = getIntegrationDefinition(integrationId);
  const file = loadUserFile(uid);
  const rec = file.records[integrationId];
  if (!rec || !rec.encryptedSecret) {
    return {
      ok: false,
      healthy: false,
      integrationId,
      latencyMs: Date.now() - startedAt,
      message: `${def.name} is not connected for this user.`,
    };
  }
  if (!rec.enabled) {
    return {
      ok: false,
      healthy: false,
      integrationId,
      latencyMs: Date.now() - startedAt,
      message: `${def.name} is currently disabled.`,
    };
  }

  // Real live API call probe — never assumes healthy without passing upstream check
  let probe = await executeIntegrationQuery(uid, integrationId, '');
  let refreshed = false;
  if (!probe.ok && /401|expired/i.test(probe.message)) {
    const refreshRes = await refreshIntegrationToken(uid, integrationId);
    if (refreshRes.ok) {
      refreshed = true;
      probe = await executeIntegrationQuery(uid, integrationId, '');
    }
  }

  return {
    ok: probe.ok,
    healthy: probe.ok,
    integrationId,
    latencyMs: Date.now() - startedAt,
    refreshed,
    message: probe.ok ? `${def.name} live connection verified (${probe.items.length} item(s) checked).` : probe.message,
  };
}

