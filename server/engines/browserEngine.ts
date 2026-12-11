import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  checkBinaryAvailable,
  getWorkspaceRootForUser,
  resolveSafeWorkspacePath,
  saveWorkspaceFile,
} from '../executionEngine';
import {
  checkOperationPermission,
  createSensitiveConfirmationToken,
  verifyAndConsumeConfirmationToken,
} from '../permissionService';
import { sanitizeUntrustedContext } from '../safetyEngine';
import {
  checkRobotsTxtPolicy,
  performLiveWebSearch,
  validatePublicUrl,
  WebSearchResultItem,
} from '../webResearch';
import { saveUserMemoryDomainEntry } from '../infraCore';
import { infraEventBus } from '../core/eventBus';

export interface BrowserLinkInfo {
  index: number;
  text: string;
  href: string;
}

export interface BrowserFormFieldInfo {
  name: string;
  type: string;
  value?: string;
}

export interface BrowserFormInfo {
  index: number;
  action: string;
  method: string;
  fields: BrowserFormFieldInfo[];
}

export interface BrowserTablePreview {
  index: number;
  rows: string[][];
}

export interface BrowserPageSnapshot {
  url: string;
  finalUrl: string;
  title: string;
  description: string;
  headings: string[];
  links: BrowserLinkInfo[];
  forms: BrowserFormInfo[];
  tables: BrowserTablePreview[];
  textPreview: string;
  fetchedAt: string;
  executionMode: 'headless' | 'http_dom_fallback';
}

export interface BrowserSessionRecord {
  sessionId: string;
  uid: string;
  workspaceId: string;
  executionMode: 'headless' | 'http_dom_fallback';
  currentUrl: string | null;
  history: string[];
  historyIndex: number;
  lastSnapshot: BrowserPageSnapshot | null;
  downloads: Array<{ path: string; url: string; bytes: number; sha256: string; downloadedAt: string }>;
  createdAt: string;
  updatedAt: string;
}

const sessionsByUid = new Map<string, Map<string, BrowserSessionRecord>>();
let cachedHeadlessRuntime: { checkedAt: number; binary: string | null } | null = null;

export async function detectHeadlessBrowserRuntime(): Promise<{
  available: boolean;
  binary: string | null;
  executionMode: 'headless' | 'http_dom_fallback';
}> {
  if (cachedHeadlessRuntime && Date.now() - cachedHeadlessRuntime.checkedAt < 5 * 60_000) {
    return {
      available: Boolean(cachedHeadlessRuntime.binary),
      binary: cachedHeadlessRuntime.binary,
      executionMode: cachedHeadlessRuntime.binary ? 'headless' : 'http_dom_fallback',
    };
  }
  const candidates = ['chromium', 'chromium-browser', 'google-chrome', 'playwright'];
  for (const bin of candidates) {
    if (await checkBinaryAvailable(bin, '--version')) {
      cachedHeadlessRuntime = { checkedAt: Date.now(), binary: bin };
      return { available: true, binary: bin, executionMode: 'headless' };
    }
  }
  cachedHeadlessRuntime = { checkedAt: Date.now(), binary: null };
  return { available: false, binary: null, executionMode: 'http_dom_fallback' };
}

function getUserSessionMap(uid: string): Map<string, BrowserSessionRecord> {
  const safeUid = (uid || 'anonymous').trim() || 'anonymous';
  let map = sessionsByUid.get(safeUid);
  if (!map) {
    map = new Map<string, BrowserSessionRecord>();
    sessionsByUid.set(safeUid, map);
  }
  return map;
}

export async function createOrGetBrowserSession(
  uid: string,
  options?: { sessionId?: string; workspaceId?: string }
): Promise<BrowserSessionRecord> {
  const safeUid = (uid || 'anonymous').trim() || 'anonymous';
  const map = getUserSessionMap(safeUid);
  if (options?.sessionId && map.has(options.sessionId)) {
    return map.get(options.sessionId)!;
  }
  const runtime = await detectHeadlessBrowserRuntime();
  const id = options?.sessionId || `brw_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  const rec: BrowserSessionRecord = {
    sessionId: id,
    uid: safeUid,
    workspaceId: options?.workspaceId || 'default',
    executionMode: runtime.executionMode,
    currentUrl: null,
    history: [],
    historyIndex: -1,
    lastSnapshot: null,
    downloads: [],
    createdAt: now,
    updatedAt: now,
  };
  map.set(id, rec);
  if (map.size > 20) {
    const oldest = map.keys().next().value;
    if (oldest) map.delete(oldest);
  }
  return rec;
}

export function getBrowserSession(uid: string, sessionId: string): BrowserSessionRecord | null {
  const map = sessionsByUid.get((uid || 'anonymous').trim() || 'anonymous');
  return map?.get(sessionId) || null;
}

export function listUserBrowserSessions(uid: string): BrowserSessionRecord[] {
  const map = sessionsByUid.get((uid || 'anonymous').trim() || 'anonymous');
  if (!map) return [];
  return Array.from(map.values()).sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function closeBrowserSession(uid: string, sessionId: string): boolean {
  const map = sessionsByUid.get((uid || 'anonymous').trim() || 'anonymous');
  return map ? map.delete(sessionId) : false;
}

function stripTags(raw: string): string {
  return (raw || '')
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<svg\b[^<]*(?:(?!<\/svg>)<[^<]*)*<\/svg>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseHtmlToDomSnapshot(
  rawHtml: string,
  requestedUrl: string,
  finalUrl: string,
  executionMode: 'headless' | 'http_dom_fallback'
): BrowserPageSnapshot {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(rawHtml);
  const title = titleMatch ? stripTags(titleMatch[1]).slice(0, 200) : finalUrl;

  const descMatch =
    /<meta\s+[^>]*name=["']description["'][^>]*content=["']([^"']+)["'][^>]*>/i.exec(rawHtml) ||
    /<meta\s+[^>]*content=["']([^"']+)["'][^>]*name=["']description["'][^>]*>/i.exec(rawHtml);
  const description = descMatch ? stripTags(descMatch[1]).slice(0, 400) : '';

  const headings: string[] = [];
  for (const hm of rawHtml.matchAll(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/gi)) {
    const txt = stripTags(hm[1]);
    if (txt && headings.length < 30) headings.push(txt.slice(0, 180));
  }

  const links: BrowserLinkInfo[] = [];
  let linkIdx = 0;
  for (const lm of rawHtml.matchAll(/<a\s+[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    if (links.length >= 60) break;
    const rawHref = (lm[1] || '').trim();
    if (!rawHref || rawHref.startsWith('javascript:') || rawHref.startsWith('#')) continue;
    try {
      const resolved = new URL(rawHref, finalUrl).toString();
      const check = validatePublicUrl(resolved);
      if (!check.ok) continue;
      links.push({
        index: linkIdx++,
        text: stripTags(lm[2]).slice(0, 120) || resolved,
        href: resolved,
      });
    } catch {}
  }

  const forms: BrowserFormInfo[] = [];
  let formIdx = 0;
  for (const fm of rawHtml.matchAll(/<form([^>]*)>([\s\S]*?)<\/form>/gi)) {
    if (forms.length >= 15) break;
    const attrs = fm[1] || '';
    const body = fm[2] || '';
    const actionM = /action=["']([^"']*)["']/i.exec(attrs);
    const methodM = /method=["']([^"']*)["']/i.exec(attrs);
    let resolvedAction = finalUrl;
    if (actionM?.[1]) {
      try {
        resolvedAction = new URL(actionM[1], finalUrl).toString();
      } catch {}
    }
    const fields: BrowserFormFieldInfo[] = [];
    for (const im of body.matchAll(/<(?:input|textarea|select)([^>]*)>/gi)) {
      if (fields.length >= 25) break;
      const iAttrs = im[1] || '';
      const nameM = /name=["']([^"']+)["']/i.exec(iAttrs);
      const typeM = /type=["']([^"']+)["']/i.exec(iAttrs);
      const valM = /value=["']([^"']*)["']/i.exec(iAttrs);
      if (nameM?.[1]) {
        fields.push({
          name: nameM[1],
          type: (typeM?.[1] || 'text').toLowerCase(),
          value: valM?.[1]?.slice(0, 120),
        });
      }
    }
    forms.push({
      index: formIdx++,
      action: resolvedAction,
      method: (methodM?.[1] || 'GET').toUpperCase(),
      fields,
    });
  }

  const tables: BrowserTablePreview[] = [];
  let tableIdx = 0;
  for (const tm of rawHtml.matchAll(/<table[^>]*>([\s\S]*?)<\/table>/gi)) {
    if (tables.length >= 8) break;
    const rows: string[][] = [];
    for (const rm of tm[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
      if (rows.length >= 20) break;
      const cells: string[] = [];
      for (const cm of rm[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)) {
        cells.push(stripTags(cm[1]).slice(0, 100));
      }
      if (cells.length > 0) rows.push(cells);
    }
    if (rows.length > 0) tables.push({ index: tableIdx++, rows });
  }

  const textPreview = sanitizeUntrustedContext(stripTags(rawHtml)).slice(0, 8000);

  return {
    url: requestedUrl,
    finalUrl,
    title,
    description,
    headings,
    links,
    forms,
    tables,
    textPreview,
    fetchedAt: new Date().toISOString(),
    executionMode,
  };
}

async function fetchPublicHttpDocument(
  targetUrl: string,
  options?: { timeoutMs?: number; method?: 'GET' | 'POST'; body?: string; contentType?: string; maxBytes?: number }
): Promise<{
  ok: boolean;
  status: number;
  finalUrl: string;
  contentType: string;
  buffer?: Buffer;
  error?: string;
}> {
  const initialCheck = validatePublicUrl(targetUrl);
  if (initialCheck.ok === false) {
    return { ok: false, status: 403, finalUrl: targetUrl, contentType: '', error: initialCheck.error };
  }
  let currentUrl = initialCheck.url;
  const robots = await checkRobotsTxtPolicy(currentUrl);
  if (!robots.allowed) {
    return {
      ok: false,
      status: 403,
      finalUrl: currentUrl.toString(),
      contentType: '',
      error: robots.reason || 'Blocked by robots.txt',
    };
  }

  const timeoutMs = Math.min(15_000, Math.max(1000, options?.timeoutMs ?? 7000));
  const maxBytes = Math.min(5 * 1024 * 1024, Math.max(16_384, options?.maxBytes ?? 2 * 1024 * 1024));

  let response: Response | null = null;
  for (let hop = 0; hop < 4; hop++) {
    response = await fetch(currentUrl.toString(), {
      method: hop === 0 ? options?.method || 'GET' : 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Compatible; INFRA-OS-Browser/1.0)',
        ...(options?.contentType ? { 'Content-Type': options.contentType } : {}),
      },
      body: hop === 0 && options?.method === 'POST' ? options.body : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) break;
      const resolved = new URL(location, currentUrl).toString();
      const hopCheck = validatePublicUrl(resolved);
      if (hopCheck.ok === false) {
        return {
          ok: false,
          status: 403,
          finalUrl: resolved,
          contentType: '',
          error: `Blocked redirect target: ${hopCheck.error}`,
        };
      }
      currentUrl = hopCheck.url;
      continue;
    }
    break;
  }

  if (!response) {
    return { ok: false, status: 502, finalUrl: currentUrl.toString(), contentType: '', error: 'No upstream response' };
  }
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      finalUrl: currentUrl.toString(),
      contentType: response.headers.get('content-type') || '',
      error: `Upstream HTTP ${response.status}`,
    };
  }

  const ab = await response.arrayBuffer();
  if (ab.byteLength > maxBytes) {
    return {
      ok: false,
      status: 413,
      finalUrl: currentUrl.toString(),
      contentType: response.headers.get('content-type') || '',
      error: `Payload exceeds ${Math.round(maxBytes / 1024)}KB browser ceiling.`,
    };
  }
  return {
    ok: true,
    status: response.status,
    finalUrl: currentUrl.toString(),
    contentType: (response.headers.get('content-type') || 'text/html').toLowerCase(),
    buffer: Buffer.from(ab),
  };
}

export async function browserSearchWeb(
  uid: string,
  query: string,
  count: number = 6
): Promise<{ ok: boolean; provider?: string; results: WebSearchResultItem[]; error?: string }> {
  const perm = checkOperationPermission(uid, 'network_access');
  if (!perm.allowed && !perm.requiresApproval) {
    return { ok: false, results: [], error: perm.reason || 'Network access denied.' };
  }
  const clean = (query || '').trim();
  if (!clean) return { ok: false, results: [], error: 'Search query cannot be empty.' };
  const live = await performLiveWebSearch(clean, Math.min(10, Math.max(1, count)));
  return { ok: true, provider: live.provider, results: live.results };
}

export async function browserOpenUrl(params: {
  uid: string;
  url: string;
  sessionId?: string;
  workspaceId?: string;
  pushHistory?: boolean;
}): Promise<{ ok: boolean; session: BrowserSessionRecord; snapshot?: BrowserPageSnapshot; error?: string }> {
  const { uid, url, sessionId, workspaceId = 'default', pushHistory = true } = params;
  const session = await createOrGetBrowserSession(uid, { sessionId, workspaceId });

  const perm = checkOperationPermission(uid, 'browser_access', { workspaceId });
  if (!perm.allowed && !perm.requiresApproval) {
    return { ok: false, session, error: perm.reason || 'Browser access denied.' };
  }

  const res = await fetchPublicHttpDocument(url);
  if (!res.ok || !res.buffer) {
    return { ok: false, session, error: res.error || 'Failed to load URL.' };
  }

  if (
    !res.contentType.includes('text/') &&
    !res.contentType.includes('application/json') &&
    !res.contentType.includes('application/xml') &&
    !res.contentType.includes('application/xhtml')
  ) {
    return {
      ok: false,
      session,
      error: `Non-document content type (${res.contentType.split(';')[0]}). Use download endpoint instead.`,
    };
  }

  const rawText = res.buffer.toString('utf-8');
  const snapshot = res.contentType.includes('application/json')
    ? {
        url,
        finalUrl: res.finalUrl,
        title: `JSON: ${new URL(res.finalUrl).hostname}`,
        description: 'JSON endpoint response',
        headings: [],
        links: [],
        forms: [],
        tables: [],
        textPreview: sanitizeUntrustedContext(rawText).slice(0, 8000),
        fetchedAt: new Date().toISOString(),
        executionMode: session.executionMode,
      }
    : parseHtmlToDomSnapshot(rawText, url, res.finalUrl, session.executionMode);

  session.currentUrl = snapshot.finalUrl;
  session.lastSnapshot = snapshot;
  if (pushHistory) {
    session.history = session.history.slice(0, session.historyIndex + 1);
    session.history.push(snapshot.finalUrl);
    session.historyIndex = session.history.length - 1;
  }
  session.updatedAt = new Date().toISOString();

  void infraEventBus
    .publish({
      domain: 'browser.navigation',
      eventType: 'browser.page.opened',
      uid,
      workspaceId: session.workspaceId,
      payload: { sessionId: session.sessionId, url: snapshot.finalUrl, title: snapshot.title },
    })
    .catch(() => {});

  return { ok: true, session, snapshot };
}

export async function browserNavigateLink(params: {
  uid: string;
  sessionId: string;
  linkIndex?: number;
  targetUrl?: string;
}): Promise<{ ok: boolean; session: BrowserSessionRecord | null; snapshot?: BrowserPageSnapshot; error?: string }> {
  const session = getBrowserSession(params.uid, params.sessionId);
  if (!session) {
    return { ok: false, session: null, error: 'Browser session not found.' };
  }
  let nextUrl = params.targetUrl;
  if (typeof params.linkIndex === 'number' && session.lastSnapshot) {
    const match = session.lastSnapshot.links.find((l) => l.index === params.linkIndex);
    if (!match) {
      return { ok: false, session, error: `Link index ${params.linkIndex} not found on current page.` };
    }
    nextUrl = match.href;
  }
  if (!nextUrl) {
    return { ok: false, session, error: 'Either linkIndex or targetUrl is required.' };
  }
  return browserOpenUrl({
    uid: params.uid,
    url: nextUrl,
    sessionId: session.sessionId,
    workspaceId: session.workspaceId,
    pushHistory: true,
  });
}

export async function browserGoBack(
  uid: string,
  sessionId: string
): Promise<{ ok: boolean; session: BrowserSessionRecord | null; snapshot?: BrowserPageSnapshot; error?: string }> {
  const session = getBrowserSession(uid, sessionId);
  if (!session) return { ok: false, session: null, error: 'Browser session not found.' };
  if (session.historyIndex <= 0) {
    return { ok: false, session, error: 'No previous page in browser history.' };
  }
  session.historyIndex -= 1;
  const targetUrl = session.history[session.historyIndex];
  return browserOpenUrl({
    uid,
    url: targetUrl,
    sessionId,
    workspaceId: session.workspaceId,
    pushHistory: false,
  });
}

export async function browserSubmitForm(params: {
  uid: string;
  sessionId: string;
  formIndex?: number;
  fields: Record<string, string>;
  confirmationToken?: string;
}): Promise<{
  ok: boolean;
  status: 'completed' | 'confirmation_required' | 'failed';
  requiresConfirmation?: boolean;
  confirmationToken?: string;
  expiresAt?: number;
  confirmationAction?: string;
  confirmationTargetId?: string;
  snapshot?: BrowserPageSnapshot;
  error?: string;
}> {
  const session = getBrowserSession(params.uid, params.sessionId);
  if (!session || !session.lastSnapshot) {
    return { ok: false, status: 'failed', error: 'Active browser page with forms is required.' };
  }
  const idx = params.formIndex ?? 0;
  const form = session.lastSnapshot.forms[idx];
  if (!form) {
    return { ok: false, status: 'failed', error: `Form #${idx} not found on current page.` };
  }

  const targetCheck = validatePublicUrl(form.action);
  if (targetCheck.ok === false) {
    return { ok: false, status: 'failed', error: targetCheck.error };
  }

  const targetId = `${session.sessionId}:form:${idx}:${form.action}`;
  const action = 'browser.submit_form';

  if (!params.confirmationToken) {
    const issued = createSensitiveConfirmationToken({
      uid: params.uid,
      action,
      targetId,
      ttlMs: 5 * 60 * 1000,
    });
    return {
      ok: false,
      status: 'confirmation_required',
      requiresConfirmation: true,
      confirmationToken: issued.token,
      expiresAt: issued.expiresAt,
      confirmationAction: action,
      confirmationTargetId: targetId,
      error: `Confirmation required before submitting ${form.method} form to ${form.action}.`,
    };
  }

  const verified = verifyAndConsumeConfirmationToken({
    uid: params.uid,
    token: params.confirmationToken,
    action,
    targetId,
  });
  if (!verified.valid) {
    return { ok: false, status: 'failed', error: verified.reason || 'Invalid confirmation token.' };
  }

  const searchParams = new URLSearchParams();
  for (const [k, v] of Object.entries(params.fields || {})) {
    searchParams.set(k, String(v));
  }

  if (form.method === 'GET') {
    const urlObj = new URL(form.action);
    searchParams.forEach((v, k) => urlObj.searchParams.set(k, v));
    const nav = await browserOpenUrl({
      uid: params.uid,
      url: urlObj.toString(),
      sessionId: session.sessionId,
      workspaceId: session.workspaceId,
    });
    return {
      ok: nav.ok,
      status: nav.ok ? 'completed' : 'failed',
      snapshot: nav.snapshot,
      error: nav.error,
    };
  }

  const res = await fetchPublicHttpDocument(form.action, {
    method: 'POST',
    contentType: 'application/x-www-form-urlencoded',
    body: searchParams.toString(),
  });
  if (!res.ok || !res.buffer) {
    return { ok: false, status: 'failed', error: res.error || 'Form submission failed.' };
  }
  const snapshot = parseHtmlToDomSnapshot(res.buffer.toString('utf-8'), form.action, res.finalUrl, session.executionMode);
  session.currentUrl = snapshot.finalUrl;
  session.lastSnapshot = snapshot;
  session.updatedAt = new Date().toISOString();
  return { ok: true, status: 'completed', snapshot };
}

const SAFE_DOWNLOAD_EXTS = new Set([
  '.txt', '.md', '.json', '.csv', '.yaml', '.yml', '.xml', '.html', '.svg',
  '.ts', '.tsx', '.js', '.jsx', '.py', '.css', '.png', '.jpg', '.jpeg', '.webp', '.pdf',
]);

export async function browserDownloadToWorkspace(params: {
  uid: string;
  url: string;
  workspaceId?: string;
  targetPath?: string;
  sessionId?: string;
  confirmationToken?: string;
}): Promise<{
  ok: boolean;
  status: 'completed' | 'confirmation_required' | 'failed';
  requiresConfirmation?: boolean;
  confirmationToken?: string;
  expiresAt?: number;
  confirmationAction?: string;
  confirmationTargetId?: string;
  savedPath?: string;
  bytes?: number;
  sha256?: string;
  error?: string;
}> {
  const workspaceId = params.workspaceId || 'default';
  const urlCheck = validatePublicUrl(params.url);
  if (urlCheck.ok === false) {
    return { ok: false, status: 'failed', error: urlCheck.error };
  }

  const perm = checkOperationPermission(params.uid, 'network_access', { workspaceId });
  if (!perm.allowed && !perm.requiresApproval) {
    return { ok: false, status: 'failed', error: perm.reason || 'Network download permission denied.' };
  }

  const urlBaseName = path.basename(urlCheck.url.pathname) || `download_${Date.now()}.txt`;
  const relPath = (params.targetPath || `downloads/${urlBaseName}`).replace(/^\/+/, '');
  const ext = path.extname(relPath).toLowerCase() || '.txt';
  if (!SAFE_DOWNLOAD_EXTS.has(ext)) {
    return {
      ok: false,
      status: 'failed',
      error: `Download extension "${ext}" is not in the permitted workspace artifact allowlist.`,
    };
  }

  // Validate confinement before prompting
  const fullTarget = resolveSafeWorkspacePath(params.uid, workspaceId, relPath);
  const action = 'browser.download';
  const targetId = `${workspaceId}:${relPath}:${urlCheck.url.toString()}`;

  if (!params.confirmationToken) {
    const issued = createSensitiveConfirmationToken({
      uid: params.uid,
      action,
      targetId,
      ttlMs: 5 * 60 * 1000,
    });
    return {
      ok: false,
      status: 'confirmation_required',
      requiresConfirmation: true,
      confirmationToken: issued.token,
      expiresAt: issued.expiresAt,
      confirmationAction: action,
      confirmationTargetId: targetId,
      error: `Confirmation required to download remote artifact into workspace path "${relPath}".`,
    };
  }

  const verified = verifyAndConsumeConfirmationToken({
    uid: params.uid,
    token: params.confirmationToken,
    action,
    targetId,
  });
  if (!verified.valid) {
    return { ok: false, status: 'failed', error: verified.reason || 'Invalid confirmation token.' };
  }

  const res = await fetchPublicHttpDocument(urlCheck.url.toString(), { maxBytes: 4 * 1024 * 1024 });
  if (!res.ok || !res.buffer) {
    return { ok: false, status: 'failed', error: res.error || 'Remote download failed.' };
  }

  fs.mkdirSync(path.dirname(fullTarget), { recursive: true });
  const tmpFile = path.join(path.dirname(fullTarget), `.dl-${crypto.randomBytes(4).toString('hex')}`);
  fs.writeFileSync(tmpFile, res.buffer);
  fs.renameSync(tmpFile, fullTarget);

  const sha256 = crypto.createHash('sha256').update(res.buffer).digest('hex');
  if (params.sessionId) {
    const session = getBrowserSession(params.uid, params.sessionId);
    if (session) {
      session.downloads.push({
        path: relPath,
        url: res.finalUrl,
        bytes: res.buffer.length,
        sha256,
        downloadedAt: new Date().toISOString(),
      });
      session.updatedAt = new Date().toISOString();
    }
  }

  // Guarantee workspace directory creation timestamp exists
  void getWorkspaceRootForUser(params.uid, workspaceId);

  return {
    ok: true,
    status: 'completed',
    savedPath: relPath,
    bytes: res.buffer.length,
    sha256,
  };
}

export function browserSaveResearchToMemory(params: {
  uid: string;
  sessionId?: string;
  title?: string;
  url?: string;
  summaryNote?: string;
  workspaceId?: string;
}): { ok: boolean; memoryEntryId?: string; error?: string } {
  const session = params.sessionId ? getBrowserSession(params.uid, params.sessionId) : null;
  const snap = session?.lastSnapshot;
  const url = params.url || snap?.finalUrl || '';
  const title = params.title || snap?.title || (url ? `Research: ${url}` : 'Web Research Note');
  const bodyParts = [
    params.summaryNote ? `Summary: ${params.summaryNote}` : '',
    url ? `Source URL: ${url}` : '',
    snap?.description ? `Description: ${snap.description}` : '',
    snap?.headings?.length ? `Headings: ${snap.headings.slice(0, 10).join(' | ')}` : '',
    snap?.textPreview ? `Extracted Content:\n${snap.textPreview.slice(0, 2500)}` : '',
  ].filter(Boolean);

  if (bodyParts.length === 0) {
    return { ok: false, error: 'No browser content or summaryNote available to save.' };
  }

  const entry = saveUserMemoryDomainEntry({
    uid: params.uid,
    domain: 'project',
    workspaceId: params.workspaceId || session?.workspaceId || 'default',
    title,
    content: bodyParts.join('\n\n'),
    tags: ['browser_research', 'web'],
    relevanceScore: 1,
  });

  if (params.workspaceId && snap?.textPreview) {
    try {
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40) || 'research';
      saveWorkspaceFile(
        params.uid,
        params.workspaceId,
        `research/${slug}.md`,
        `# ${title}\n\n${bodyParts.join('\n\n')}\n`
      );
    } catch {}
  }

  return { ok: true, memoryEntryId: entry.id };
}
