import { execFile } from 'child_process';
import crypto from 'node:crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import { Worker } from 'node:worker_threads';
import JSZip from 'jszip';
import { infraEventBus } from './core/eventBus';
import { resolveWorkspacesRoot } from './runtimePaths';
import { isSecretArchivePath } from './zipBuilder';
import {
  AgentTask,
  AgentTaskStatus,
  FileHistoryVersion,
  GitWorkspaceStatus,
  TaskArtifact,
  TaskLog,
  WorkspaceFileEntry,
  WorkspacePackage,
  WorkspaceProjectInfo,
} from '../src/types';

const execFileAsync = promisify(execFile);

const WORKSPACES_ROOT = resolveWorkspacesRoot();

interface InternalTaskRecord extends AgentTask {
  taskType: string;
  payload: Record<string, any>;
  abortController: AbortController;
}

const taskStore = new Map<string, InternalTaskRecord>();

const SENSITIVE_ENV_KEYS = new Set([
  'GEMINI_API_KEY',
  'API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
  'BRAVE_SEARCH_API_KEY',
  'TAVILY_API_KEY',
  'YOUTUBE_API_KEY',
  'INSTAGRAM_ACCESS_TOKEN',
  'ADMIN_TOKEN',
  'OWNER_EMAILS',
  'INFRA_AI_CONN_ENCRYPTION_SECRET',
  'JWT_SECRET',
  'FIREBASE_PRIVATE_KEY',
  'FIREBASE_CLIENT_EMAIL',
  'GOOGLE_APPLICATION_CREDENTIALS',
]);

export function buildSanitizedChildEnv(): Record<string, string> {
  const cleanEnv: Record<string, string> = {};
  for (const [key, val] of Object.entries(process.env)) {
    if (typeof val !== 'string') continue;
    const upper = key.toUpperCase();
    if (
      SENSITIVE_ENV_KEYS.has(upper) ||
      upper.includes('SECRET') ||
      upper.includes('TOKEN') ||
      upper.includes('PASSWORD') ||
      upper.includes('API_KEY') ||
      upper.includes('PRIVATE_KEY')
    ) {
      continue;
    }
    cleanEnv[key] = val;
  }
  cleanEnv.INFRA_SANDBOX = '1';
  return cleanEnv;
}

function sanitizeSegment(raw: string, fallback = 'default'): string {
  const cleaned = (raw || fallback).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  return cleaned || fallback;
}

export function getWorkspaceRootForUser(uid: string, workspaceId: string = 'default'): string {
  const safeUid = sanitizeSegment(uid, 'anonymous');
  const safeWs = sanitizeSegment(workspaceId, 'default');
  const dir = path.join(WORKSPACES_ROOT, safeUid, safeWs);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/**
 * Strictly confines any relative path inside the user's isolated workspace root.
 * Blocks "..", null bytes, absolute path escapes, and escaping symlinks.
 */
export function resolveSafeWorkspacePath(
  uid: string,
  workspaceId: string,
  relativePath: string
): string {
  if (!relativePath || typeof relativePath !== 'string' || relativePath.includes('\0')) {
    throw new Error('Invalid workspace path.');
  }
  if (path.isAbsolute(relativePath)) {
    throw new Error('Absolute paths outside workspace root are rejected.');
  }

  const wsRoot = fs.realpathSync(getWorkspaceRootForUser(uid, workspaceId));
  const resolved = path.resolve(wsRoot, relativePath);

  if (resolved !== wsRoot && !resolved.startsWith(wsRoot + path.sep)) {
    throw new Error(`Path traversal rejected: "${relativePath}" escapes isolated workspace.`);
  }

  if (fs.existsSync(resolved)) {
    const realTarget = fs.realpathSync(resolved);
    if (realTarget !== wsRoot && !realTarget.startsWith(wsRoot + path.sep)) {
      throw new Error(`Symlink escape rejected for "${relativePath}".`);
    }
  }
  return resolved;
}

/**
 * Executes untrusted JavaScript inside an isolated Node Worker thread (`env: {}`) with
 * strict heap limits and a hard timeout termination, and zero host/fs/process/require access.
 */
export function runSandboxedJavaScript(
  code: string,
  timeoutMs: number = 2000
): Promise<{ success: boolean; logs: string[]; result?: string; error?: string }> {
  const safeCode = typeof code === 'string' ? code : '';
  if (!safeCode.trim() || safeCode.length > 16000) {
    return Promise.resolve({
      success: false,
      logs: [],
      error: 'Code must be a non-empty string up to 16000 characters.',
    });
  }

  const boundedTimeout = Math.min(5000, Math.max(200, timeoutMs));

  const workerBootstrap = `
    const { parentPort, workerData } = require('node:worker_threads');
    const logs = [];
    const sandboxConsole = {
      log: (...args) => logs.push(args.map((a) => String(a)).join(' ')),
      info: (...args) => logs.push(args.map((a) => String(a)).join(' ')),
      warn: (...args) => logs.push('[warn] ' + args.map((a) => String(a)).join(' ')),
      error: (...args) => logs.push('[error] ' + args.map((a) => String(a)).join(' ')),
    };
    const globalsToMask = ['process', 'globalThis', 'global', 'require', 'module', 'exports', '__filename', '__dirname', 'Buffer', 'setImmediate', 'setTimeout', 'setInterval', 'fetch', 'WebAssembly'];
    try {
      const argNames = ['console', 'Math', 'JSON', 'Date', 'Array', 'Object', 'String', 'Number', 'Boolean', ...globalsToMask];
      const argVals = [sandboxConsole, Math, JSON, Date, Array, Object, String, Number, Boolean, ...globalsToMask.map(() => undefined)];
      const fn = new Function(...argNames, '"use strict";\\n' + workerData.code);
      const rawResult = fn(...argVals);
      parentPort.postMessage({
        success: true,
        logs: logs.slice(0, 200),
        result: rawResult !== undefined ? String(rawResult) : undefined,
      });
    } catch (err) {
      parentPort.postMessage({
        success: false,
        logs: logs.slice(0, 200),
        error: (err && err.message) ? err.message : String(err),
      });
    }
  `;

  return new Promise((resolve) => {
    let settled = false;
    let worker: Worker | null = null;
    const finish = (res: { success: boolean; logs: string[]; result?: string; error?: string }) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    try {
      worker = new Worker(workerBootstrap, {
        eval: true,
        env: {},
        workerData: { code: safeCode },
        resourceLimits: {
          maxOldGenerationSizeMb: 64,
          maxYoungGenerationSizeMb: 16,
        },
      });
    } catch (err: any) {
      finish({ success: false, logs: [], error: err?.message || 'Failed to launch sandbox worker.' });
      return;
    }

    const timer = setTimeout(() => {
      try {
        void worker?.terminate();
      } catch {}
      finish({
        success: false,
        logs: [],
        error: `Execution timed out after ${boundedTimeout}ms.`,
      });
    }, boundedTimeout);

    worker.on('message', (msg: any) => {
      clearTimeout(timer);
      finish({
        success: Boolean(msg?.success),
        logs: Array.isArray(msg?.logs) ? msg.logs : [],
        result: typeof msg?.result === 'string' ? msg.result : undefined,
        error: typeof msg?.error === 'string' ? msg.error : undefined,
      });
    });

    worker.on('error', (err: any) => {
      clearTimeout(timer);
      finish({
        success: false,
        logs: [],
        error: err?.message || 'Sandbox execution failed.',
      });
    });

    worker.on('exit', (codeExit) => {
      clearTimeout(timer);
      if (!settled) {
        finish({
          success: false,
          logs: [],
          error: `Sandbox worker exited unexpectedly (code ${codeExit}).`,
        });
      }
    });
  });
}

function getPackagesManifestPath(uid: string, workspaceId: string): string {
  return path.join(getWorkspaceRootForUser(uid, workspaceId), 'packages.json');
}

export function listWorkspacePackages(uid: string, workspaceId: string = 'default'): WorkspacePackage[] {
  try {
    const manifestPath = getPackagesManifestPath(uid, workspaceId);
    if (!fs.existsSync(manifestPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveWorkspacePackage(uid: string, workspaceId: string, pkg: WorkspacePackage) {
  const existing = listWorkspacePackages(uid, workspaceId).filter((p) => p.name !== pkg.name);
  existing.unshift(pkg);
  fs.writeFileSync(getPackagesManifestPath(uid, workspaceId), JSON.stringify(existing.slice(0, 100), null, 2), 'utf-8');
}

function removeWorkspacePackageFromManifest(uid: string, workspaceId: string, name: string) {
  const existing = listWorkspacePackages(uid, workspaceId).filter((p) => p.name !== name);
  fs.writeFileSync(getPackagesManifestPath(uid, workspaceId), JSON.stringify(existing.slice(0, 100), null, 2), 'utf-8');
}

export function listWorkspaceFiles(uid: string, workspaceId: string = 'default'): WorkspaceFileEntry[] {
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  const items: WorkspaceFileEntry[] = [];

  function walk(dir: string, relBase: string, depth: number) {
    if (depth > 5 || items.length > 400) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.infra_history') continue;
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      try {
        const st = fs.statSync(full);
        items.push({
          name: entry.name,
          path: rel,
          size: st.size,
          isDirectory: entry.isDirectory(),
          modifiedAt: st.mtime.toISOString(),
        });
        if (entry.isDirectory()) {
          walk(full, rel, depth + 1);
        }
      } catch {}
    }
  }

  walk(wsRoot, '', 0);
  return items;
}

export function computeLineDiffSummary(previous: string, next: string): {
  added: number;
  removed: number;
  preview: string;
} {
  const prevLines = previous ? previous.split(/\r?\n/) : [];
  const nextLines = next ? next.split(/\r?\n/) : [];
  const prevSet = new Set(prevLines);
  const nextSet = new Set(nextLines);
  let added = 0;
  let removed = 0;
  const previewLines: string[] = [];

  for (const line of prevLines) {
    if (!nextSet.has(line)) {
      removed++;
      if (previewLines.length < 30) previewLines.push(`- ${line}`);
    }
  }
  for (const line of nextLines) {
    if (!prevSet.has(line)) {
      added++;
      if (previewLines.length < 30) previewLines.push(`+ ${line}`);
    }
  }
  return { added, removed, preview: previewLines.join('\n') };
}

function getFileHistoryDir(uid: string, workspaceId: string, relPath: string): string {
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  const key = Buffer.from(relPath, 'utf-8').toString('base64url').slice(0, 120);
  const dir = path.join(wsRoot, '.infra_history', key);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function loadWorkspaceIgnoreRules(uid: string, workspaceId: string = 'default'): string[] {
  const defaults = ['node_modules', '.git', '.infra_history', '.py_packages', 'dist', '.cache'];
  try {
    const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
    const ignoreFile = path.join(wsRoot, '.gitignore');
    if (!fs.existsSync(ignoreFile)) return defaults;
    const custom = fs
      .readFileSync(ignoreFile, 'utf-8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('!'))
      .map((l) => l.replace(/^\/+|\/+$/g, ''))
      .filter(Boolean);
    return Array.from(new Set([...defaults, ...custom]));
  } catch {
    return defaults;
  }
}

export function isPathIgnoredByRules(relPath: string, ignoreRules: string[]): boolean {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const segments = norm.split('/');
  for (const rule of ignoreRules) {
    if (rule.includes('*')) {
      const escaped = rule.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
      if (new RegExp(`(^|/)${escaped}$`).test(norm)) return true;
    } else if (norm === rule || norm.startsWith(`${rule}/`) || segments.includes(rule)) {
      return true;
    }
  }
  return false;
}

export function readWorkspaceFile(
  uid: string,
  workspaceId: string,
  relPath: string
): { path: string; content: string; size: number; modifiedAt: string; sha256: string } {
  const fullPath = resolveSafeWorkspacePath(uid, workspaceId, relPath);
  if (!fs.existsSync(fullPath)) {
    throw new Error(`File "${relPath}" not found.`);
  }
  const st = fs.statSync(fullPath);
  if (st.isDirectory()) {
    throw new Error(`"${relPath}" is a directory.`);
  }
  if (st.size > 1_048_576) {
    throw new Error(`File "${relPath}" exceeds 1MB editor read limit.`);
  }
  const content = fs.readFileSync(fullPath, 'utf-8');
  const sha256 = crypto.createHash('sha256').update(content, 'utf-8').digest('hex');
  return {
    path: relPath,
    content,
    size: st.size,
    modifiedAt: st.mtime.toISOString(),
    sha256,
  };
}

export function saveWorkspaceFile(
  uid: string,
  workspaceId: string,
  relPath: string,
  content: string,
  options?: { expectedSha256?: string; correlationId?: string }
): {
  path: string;
  size: number;
  modifiedAt: string;
  sha256: string;
  diff: { added: number; removed: number; preview: string };
  versionId?: string;
} {
  if (typeof content !== 'string') {
    throw new Error('File content must be a string.');
  }
  if (Buffer.byteLength(content, 'utf-8') > 2 * 1024 * 1024) {
    throw new Error('File content exceeds 2MB limit.');
  }
  const fullPath = resolveSafeWorkspacePath(uid, workspaceId, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });

  const exists = fs.existsSync(fullPath) && !fs.statSync(fullPath).isDirectory();
  const previous = exists ? fs.readFileSync(fullPath, 'utf-8') : '';
  if (options?.expectedSha256) {
    const currentHash = exists
      ? crypto.createHash('sha256').update(previous, 'utf-8').digest('hex')
      : '';
    if (currentHash !== options.expectedSha256) {
      throw new Error(`Concurrent modification conflict on "${relPath}": expected sha256 ${options.expectedSha256}, found ${currentHash || 'none'}.`);
    }
  }

  const diff = computeLineDiffSummary(previous, content);

  let versionId: string | undefined;
  if (exists && previous !== content) {
    const histDir = getFileHistoryDir(uid, workspaceId, relPath);
    versionId = `v_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const snapshot = {
      versionId,
      path: relPath,
      savedAt: new Date().toISOString(),
      size: Buffer.byteLength(previous, 'utf-8'),
      content: previous,
    };
    const snapTmp = path.join(histDir, `.${versionId}.tmp-${crypto.randomBytes(3).toString('hex')}`);
    fs.writeFileSync(snapTmp, JSON.stringify(snapshot), 'utf-8');
    fs.renameSync(snapTmp, path.join(histDir, `${versionId}.json`));
    // Keep up to 20 versions per file
    try {
      const files = fs.readdirSync(histDir).filter((f) => f.endsWith('.json')).sort();
      if (files.length > 20) {
        for (const old of files.slice(0, files.length - 20)) {
          fs.unlinkSync(path.join(histDir, old));
        }
      }
    } catch {}
  }

  // Atomic temp+rename write to prevent file corruption on crash
  const tmpTarget = path.join(path.dirname(fullPath), `.infra-tmp-${crypto.randomBytes(4).toString('hex')}`);
  fs.writeFileSync(tmpTarget, content, 'utf-8');
  fs.renameSync(tmpTarget, fullPath);

  const st = fs.statSync(fullPath);
  const sha256 = crypto.createHash('sha256').update(content, 'utf-8').digest('hex');

  void infraEventBus
    .publish({
      domain: 'workspace.file',
      eventType: exists ? 'workspace.file.updated' : 'workspace.file.created',
      uid,
      workspaceId,
      correlationId: options?.correlationId,
      payload: {
        path: relPath,
        size: st.size,
        sha256,
        added: diff.added,
        removed: diff.removed,
      },
    })
    .catch(() => {});

  return {
    path: relPath,
    size: st.size,
    modifiedAt: st.mtime.toISOString(),
    sha256,
    diff,
    versionId,
  };
}

export function batchSaveWorkspaceFiles(
  uid: string,
  workspaceId: string,
  files: Array<{ path: string; content: string; expectedSha256?: string }>,
  options?: { correlationId?: string }
): {
  ok: boolean;
  saved: Array<{
    path: string;
    size: number;
    modifiedAt: string;
    sha256: string;
    diff: { added: number; removed: number; preview: string };
    versionId?: string;
  }>;
  error?: string;
} {
  if (!Array.isArray(files) || files.length === 0 || files.length > 50) {
    throw new Error('files must be a non-empty array of up to 50 file entries.');
  }

  // Pre-validate every path, size, and SHA-256 expectation before writing any file
  for (const item of files) {
    if (!item || typeof item.path !== 'string' || typeof item.content !== 'string') {
      throw new Error('Each batch entry must include string path and content.');
    }
    if (Buffer.byteLength(item.content, 'utf-8') > 2 * 1024 * 1024) {
      throw new Error(`File "${item.path}" exceeds 2MB batch limit.`);
    }
    const resolved = resolveSafeWorkspacePath(uid, workspaceId, item.path);
    if (item.expectedSha256) {
      const exists = fs.existsSync(resolved) && !fs.statSync(resolved).isDirectory();
      const prev = exists ? fs.readFileSync(resolved, 'utf-8') : '';
      const currentHash = exists ? crypto.createHash('sha256').update(prev, 'utf-8').digest('hex') : '';
      if (currentHash !== item.expectedSha256) {
        throw new Error(`Concurrent modification conflict on "${item.path}".`);
      }
    }
  }

  const saved = files.map((item) =>
    saveWorkspaceFile(uid, workspaceId, item.path, item.content, {
      expectedSha256: item.expectedSha256,
      correlationId: options?.correlationId,
    })
  );
  return { ok: true, saved };
}

export function listFileHistory(
  uid: string,
  workspaceId: string,
  relPath: string
): FileHistoryVersion[] {
  resolveSafeWorkspacePath(uid, workspaceId, relPath);
  const histDir = getFileHistoryDir(uid, workspaceId, relPath);
  if (!fs.existsSync(histDir)) return [];
  const entries = fs.readdirSync(histDir).filter((f) => f.endsWith('.json')).sort().reverse();
  const out: FileHistoryVersion[] = [];
  for (const name of entries.slice(0, 20)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(histDir, name), 'utf-8'));
      out.push({
        versionId: parsed.versionId,
        path: parsed.path || relPath,
        savedAt: parsed.savedAt,
        size: Number(parsed.size) || 0,
      });
    } catch {}
  }
  return out;
}

export function restoreFileHistoryVersion(
  uid: string,
  workspaceId: string,
  relPath: string,
  versionId: string
): { path: string; content: string; size: number; modifiedAt: string } {
  const safeVer = sanitizeSegment(versionId, '');
  if (!safeVer) throw new Error('Invalid versionId.');
  const histDir = getFileHistoryDir(uid, workspaceId, relPath);
  const snapPath = path.join(histDir, `${safeVer}.json`);
  if (!fs.existsSync(snapPath)) {
    throw new Error('Snapshot version not found.');
  }
  const parsed = JSON.parse(fs.readFileSync(snapPath, 'utf-8'));
  const content = typeof parsed.content === 'string' ? parsed.content : '';
  const saved = saveWorkspaceFile(uid, workspaceId, relPath, content);
  return {
    path: saved.path,
    content,
    size: saved.size,
    modifiedAt: saved.modifiedAt,
  };
}

export function createWorkspaceDirectory(uid: string, workspaceId: string, relPath: string): { path: string } {
  const fullPath = resolveSafeWorkspacePath(uid, workspaceId, relPath);
  fs.mkdirSync(fullPath, { recursive: true });
  return { path: relPath };
}

export function renameWorkspaceEntry(
  uid: string,
  workspaceId: string,
  oldRelPath: string,
  newRelPath: string
): { oldPath: string; newPath: string } {
  const src = resolveSafeWorkspacePath(uid, workspaceId, oldRelPath);
  const dst = resolveSafeWorkspacePath(uid, workspaceId, newRelPath);
  if (!fs.existsSync(src)) {
    throw new Error(`Source "${oldRelPath}" does not exist.`);
  }
  if (fs.existsSync(dst)) {
    throw new Error(`Destination "${newRelPath}" already exists.`);
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.renameSync(src, dst);
  return { oldPath: oldRelPath, newPath: newRelPath };
}

export function deleteWorkspaceEntry(uid: string, workspaceId: string, relPath: string): { deleted: string } {
  const wsRoot = fs.realpathSync(getWorkspaceRootForUser(uid, workspaceId));
  const target = resolveSafeWorkspacePath(uid, workspaceId, relPath);
  if (target === wsRoot) {
    throw new Error('Cannot delete workspace root.');
  }
  if (!fs.existsSync(target)) {
    throw new Error(`Entry "${relPath}" not found.`);
  }
  fs.rmSync(target, { recursive: true, force: true });
  void infraEventBus
    .publish({
      domain: 'workspace.file',
      eventType: 'workspace.file.deleted',
      uid,
      workspaceId,
      payload: { path: relPath },
    })
    .catch(() => {});
  return { deleted: relPath };
}

export function searchWorkspace(
  uid: string,
  workspaceId: string,
  query: string,
  mode: 'files' | 'content' = 'files'
): Array<{ path: string; line?: number; snippet?: string }> {
  const clean = (query || '').trim().toLowerCase();
  if (!clean) return [];
  const entries = listWorkspaceFiles(uid, workspaceId);
  if (mode === 'files') {
    return entries
      .filter((e) => e.path.toLowerCase().includes(clean))
      .slice(0, 50)
      .map((e) => ({ path: e.path }));
  }

  const hits: Array<{ path: string; line?: number; snippet?: string }> = [];
  for (const entry of entries) {
    if (entry.isDirectory || entry.size > 512 * 1024) continue;
    try {
      const full = resolveSafeWorkspacePath(uid, workspaceId, entry.path);
      const raw = fs.readFileSync(full, 'utf-8');
      const lines = raw.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].toLowerCase().includes(clean)) {
          hits.push({
            path: entry.path,
            line: i + 1,
            snippet: lines[i].trim().slice(0, 180),
          });
          if (hits.length >= 80) return hits;
        }
      }
    } catch {}
  }
  return hits;
}

export interface WorkspaceZipInspectionEntry {
  path: string;
  uncompressedSize: number;
  compressedSize: number;
  isBinary: boolean;
  excludedReason?: string;
}

export interface WorkspaceZipInspection {
  fileCount: number;
  importableCount: number;
  totalUncompressedBytes: number;
  totalCompressedBytes: number;
  detectedProjectTypes: string[];
  warnings: string[];
  files: WorkspaceZipInspectionEntry[];
}

export async function inspectWorkspaceZipArchive(base64Zip: string): Promise<WorkspaceZipInspection> {
  const cleanB64 = (base64Zip || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!cleanB64) {
    throw new Error('Empty ZIP archive payload.');
  }
  const buf = Buffer.from(cleanB64, 'base64');
  if (buf.length > 15 * 1024 * 1024) {
    throw new Error('ZIP archive exceeds 15MB upload limit.');
  }

  const zip = await JSZip.loadAsync(buf);
  const files: WorkspaceZipInspectionEntry[] = [];
  const warnings: string[] = [];
  const projectTypes = new Set<string>();
  let totalUncompressedBytes = 0;
  let totalCompressedBytes = 0;
  let importableCount = 0;

  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    const rawOriginalName =
      typeof (entry as any).unsafeOriginalName === 'string'
        ? (entry as any).unsafeOriginalName
        : entryName;
    const cleanRel = entryName.replace(/\\/g, '/').replace(/^\/+/, '');
    const normalizedOrig = rawOriginalName.replace(/\\/g, '/');

    let excludedReason: string | undefined;
    if (
      !cleanRel ||
      cleanRel.includes('..') ||
      cleanRel.includes('\0') ||
      path.isAbsolute(cleanRel) ||
      normalizedOrig.includes('..') ||
      normalizedOrig.includes('\0') ||
      path.isAbsolute(normalizedOrig)
    ) {
      excludedReason = 'unsafe_path';
      warnings.push(`Rejected unsafe ZIP path: ${rawOriginalName}`);
    } else if (cleanRel.startsWith('.git/') || cleanRel.startsWith('node_modules/') || cleanRel.startsWith('__MACOSX/')) {
      excludedReason = 'ignored_directory';
    } else if (isSecretArchivePath(cleanRel)) {
      excludedReason = 'secret_file_excluded';
      warnings.push(`Excluded secret/credential file: ${cleanRel}`);
    }

    const contentBuf = await entry.async('nodebuffer');
    const uncompressedSize = contentBuf.length;
    const compressedSize = Number((entry as any)?._data?.compressedSize ?? uncompressedSize);
    const isBinary =
      /\.(png|jpe?g|webp|gif|glb|gltf|blend|ogg|wav|mp3|ttf|otf|woff2|bin|pck|so|dll|exe)$/i.test(cleanRel) ||
      contentBuf.subarray(0, 512).includes(0);

    if (!excludedReason) {
      totalUncompressedBytes += uncompressedSize;
      totalCompressedBytes += compressedSize;
      importableCount++;
      if (cleanRel === 'project.godot' || cleanRel.endsWith('/project.godot')) projectTypes.add('godot4');
      if (/\.(blend|glb|gltf)$/i.test(cleanRel)) projectTypes.add('blender');
      if (cleanRel === 'package.json') projectTypes.add('node');
      if (cleanRel === 'requirements.txt' || cleanRel === 'pyproject.toml') projectTypes.add('python');
    }

    files.push({
      path: cleanRel || rawOriginalName,
      uncompressedSize,
      compressedSize,
      isBinary,
      ...(excludedReason ? { excludedReason } : {}),
    });
  }

  if (importableCount > 400) {
    warnings.push(`Archive contains ${importableCount} files; extraction is capped at 400 files.`);
  }
  if (totalUncompressedBytes > 35 * 1024 * 1024) {
    warnings.push('Uncompressed archive exceeds 35MB security ceiling.');
  }

  return {
    fileCount: files.length,
    importableCount,
    totalUncompressedBytes,
    totalCompressedBytes,
    detectedProjectTypes: Array.from(projectTypes),
    warnings,
    files: files.slice(0, 450),
  };
}

export async function extractWorkspaceZipArchive(
  uid: string,
  workspaceId: string = 'default',
  base64Zip: string
): Promise<{ importedFiles: string[]; skippedEntries: string[] }> {
  const cleanB64 = (base64Zip || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!cleanB64) {
    throw new Error('Empty ZIP archive payload.');
  }
  const buf = Buffer.from(cleanB64, 'base64');
  if (buf.length > 15 * 1024 * 1024) {
    throw new Error('ZIP archive exceeds 15MB upload limit.');
  }

  const zip = await JSZip.loadAsync(buf);
  const importedFiles: string[] = [];
  const skippedEntries: string[] = [];
  let totalUncompressed = 0;

  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (importedFiles.length >= 400) {
      skippedEntries.push(`${entryName} (file count cap exceeded)`);
      continue;
    }
    const rawOriginalName =
      typeof (entry as any).unsafeOriginalName === 'string'
        ? (entry as any).unsafeOriginalName
        : entryName;
    const cleanRel = entryName.replace(/\\/g, '/').replace(/^\/+/, '');
    const normalizedOrig = rawOriginalName.replace(/\\/g, '/');
    if (
      !cleanRel ||
      cleanRel.includes('..') ||
      cleanRel.includes('\0') ||
      path.isAbsolute(cleanRel) ||
      normalizedOrig.includes('..') ||
      normalizedOrig.includes('\0') ||
      path.isAbsolute(normalizedOrig)
    ) {
      skippedEntries.push(`${rawOriginalName} (unsafe path rejected)`);
      continue;
    }
    if (cleanRel.startsWith('.git/') || cleanRel.startsWith('node_modules/') || cleanRel.startsWith('__MACOSX/')) {
      continue;
    }
    if (isSecretArchivePath(cleanRel)) {
      skippedEntries.push(`${cleanRel} (secret file excluded)`);
      continue;
    }

    if (entry.dir) {
      try {
        const safeDir = resolveSafeWorkspacePath(uid, workspaceId, cleanRel);
        fs.mkdirSync(safeDir, { recursive: true });
      } catch {
        skippedEntries.push(`${entryName} (unsafe path)`);
      }
      continue;
    }

    const contentBuf = await entry.async('nodebuffer');
    totalUncompressed += contentBuf.length;
    if (totalUncompressed > 35 * 1024 * 1024) {
      throw new Error('Uncompressed ZIP contents exceed 35MB security ceiling.');
    }
    try {
      const target = resolveSafeWorkspacePath(uid, workspaceId, cleanRel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, contentBuf);
      importedFiles.push(cleanRel);
    } catch {
      skippedEntries.push(`${entryName} (unsafe path rejected)`);
    }
  }

  return { importedFiles, skippedEntries };
}

export async function exportWorkspaceZipBuffer(
  uid: string,
  workspaceId: string = 'default'
): Promise<{ fileName: string; buffer: Buffer; fileCount: number; excludedSecrets: number }> {
  const entries = listWorkspaceFiles(uid, workspaceId).filter(
    (e) => !e.isDirectory && !e.path.startsWith('.git/') && !e.path.startsWith('node_modules/')
  );
  const zip = new JSZip();
  let count = 0;
  let excludedSecrets = 0;

  for (const item of entries.slice(0, 400)) {
    if (isSecretArchivePath(item.path)) {
      excludedSecrets++;
      continue;
    }
    if (item.size > 5 * 1024 * 1024) continue;
    try {
      const full = resolveSafeWorkspacePath(uid, workspaceId, item.path);
      zip.file(item.path, fs.readFileSync(full));
      count++;
    } catch {}
  }

  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return {
    fileName: `infra-workspace-${sanitizeSegment(workspaceId)}.zip`,
    buffer,
    fileCount: count,
    excludedSecrets,
  };
}

export async function exportWorkspaceZipArchive(
  uid: string,
  workspaceId: string = 'default'
): Promise<{ fileName: string; base64: string; fileCount: number; excludedSecrets: number }> {
  const out = await exportWorkspaceZipBuffer(uid, workspaceId);
  return {
    fileName: out.fileName,
    base64: out.buffer.toString('base64'),
    fileCount: out.fileCount,
    excludedSecrets: out.excludedSecrets,
  };
}

export async function checkBinaryAvailable(bin: string, versionArg = '--version'): Promise<boolean> {
  try {
    await execFileAsync(bin, [versionArg], { timeout: 2500, env: buildSanitizedChildEnv() });
    return true;
  } catch {
    return false;
  }
}

export async function detectWorkspaceProject(
  uid: string,
  workspaceId: string = 'default'
): Promise<WorkspaceProjectInfo> {
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  const exists = (name: string) => fs.existsSync(path.join(wsRoot, name));

  const projectTypes: string[] = [];
  const manifests: string[] = [];
  let scripts: Record<string, string> = {};

  if (exists('package.json')) {
    projectTypes.push('node');
    manifests.push('package.json');
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(wsRoot, 'package.json'), 'utf-8'));
      if (parsed?.scripts && typeof parsed.scripts === 'object') {
        scripts = parsed.scripts;
      }
      if (parsed?.dependencies?.react || parsed?.devDependencies?.react) projectTypes.push('react');
      if (parsed?.devDependencies?.typescript || exists('tsconfig.json')) projectTypes.push('typescript');
    } catch {}
  }
  if (exists('requirements.txt') || exists('pyproject.toml')) {
    projectTypes.push('python');
    if (exists('requirements.txt')) manifests.push('requirements.txt');
    if (exists('pyproject.toml')) manifests.push('pyproject.toml');
  }
  if (exists('composer.json')) {
    projectTypes.push('php');
    manifests.push('composer.json');
  }
  if (exists('Cargo.toml')) {
    projectTypes.push('rust');
    manifests.push('Cargo.toml');
  }
  if (exists('build.gradle') || exists('build.gradle.kts')) {
    projectTypes.push('gradle');
    manifests.push(exists('build.gradle') ? 'build.gradle' : 'build.gradle.kts');
  }
  const hasGitRepo = exists('.git');

  const toolNames = ['node', 'npm', 'pnpm', 'yarn', 'python3', 'pip3', 'uv', 'git', 'composer', 'cargo', 'gradle'];
  const availabilityEntries = await Promise.all(
    toolNames.map(async (t) => [t, await checkBinaryAvailable(t)] as const)
  );
  const availableTools = Object.fromEntries(availabilityEntries);

  return {
    workspaceId,
    projectTypes: Array.from(new Set(projectTypes)),
    manifests,
    scripts,
    availableTools,
    hasGitRepo,
  };
}

export async function installGitHubRepoInWorkspace(params: {
  uid: string;
  workspaceId?: string;
  repoUrl: string;
  signal?: AbortSignal;
}): Promise<{ success: boolean; repoName?: string; filesInstalled?: string[]; logs: string[]; error?: string }> {
  const { uid, workspaceId = 'default', repoUrl, signal } = params;
  const logs: string[] = [];
  const ghMatch = /^https:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?\/?$/i.exec((repoUrl || '').trim());
  if (!ghMatch) {
    return {
      success: false,
      logs: ['[Validation] Only https://github.com/<owner>/<repo> URLs are permitted.'],
      error: 'Invalid GitHub repository URL.',
    };
  }

  const owner = ghMatch[1];
  const repo = ghMatch[2];
  const repoFullName = `${owner}/${repo}`;
  const targetDir = resolveSafeWorkspacePath(uid, workspaceId, `repos/${sanitizeSegment(repo, 'repo')}`);

  if (fs.existsSync(targetDir)) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });

  logs.push(`[Sandbox] Cloning ${repoFullName} into isolated workspace (${workspaceId})...`);

  try {
    await execFileAsync(
      'git',
      ['clone', '--depth', '1', `https://github.com/${owner}/${repo}.git`, targetDir],
      {
        timeout: 45000,
        maxBuffer: 1024 * 1024,
        env: buildSanitizedChildEnv(),
        signal,
      }
    );

    const files = fs
      .readdirSync(targetDir)
      .filter((f) => f !== '.git')
      .slice(0, 40);
    logs.push(`[Success] Cloned ${repoFullName} (${files.length} top-level entries).`);
    return {
      success: true,
      repoName: repoFullName,
      filesInstalled: files,
      logs,
    };
  } catch (err: any) {
    const msg = err?.stderr || err?.message || 'Git clone failed.';
    logs.push(`[Error] ${msg}`);
    return {
      success: false,
      repoName: repoFullName,
      logs,
      error: msg,
    };
  }
}

export async function installPackageInWorkspace(params: {
  uid: string;
  workspaceId?: string;
  packageName: string;
  manager?: 'npm' | 'pnpm' | 'yarn' | 'pip' | 'pip3' | 'uv' | 'composer' | 'cargo' | 'auto';
  signal?: AbortSignal;
}): Promise<{
  success: boolean;
  packageName: string;
  version?: string;
  logs: string[];
  error?: string;
  errorCode?: string;
}> {
  const { uid, workspaceId = 'default', packageName, manager = 'auto', signal } = params;
  const cleanName = (packageName || '').trim();
  const logs: string[] = [];

  if (!/^(@[a-z0-9_.-]+\/)?[a-z0-9_.-]+(@[a-z0-9_.-]+|==[a-z0-9_.-]+)?$/i.test(cleanName)) {
    return {
      success: false,
      packageName: cleanName,
      logs: ['[Validation] Package name contains disallowed characters.'],
      error: 'Invalid package name format.',
      errorCode: 'invalid_package_name',
    };
  }

  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  const resolvedManager =
    manager === 'auto'
      ? fs.existsSync(path.join(wsRoot, 'requirements.txt')) || fs.existsSync(path.join(wsRoot, 'pyproject.toml'))
        ? 'pip3'
        : 'npm'
      : manager;

  const binMap: Record<string, string> = {
    npm: 'npm',
    pnpm: 'pnpm',
    yarn: 'yarn',
    pip: 'pip',
    pip3: 'pip3',
    uv: 'uv',
    composer: 'composer',
    cargo: 'cargo',
  };
  let bin = binMap[resolvedManager] || 'npm';

  if (resolvedManager === 'pip' || resolvedManager === 'pip3') {
    const hasPip3 = await checkBinaryAvailable('pip3');
    const hasPip = hasPip3 ? false : await checkBinaryAvailable('pip');
    if (!hasPip3 && !hasPip) {
      return {
        success: false,
        packageName: cleanName,
        logs: ['[Tooling] pip / pip3 is not installed on the server environment.'],
        error: 'Python package manager (pip/pip3) is unavailable on this host.',
        errorCode: 'tool_unavailable',
      };
    }
    bin = hasPip3 ? 'pip3' : 'pip';
  } else {
    const available = await checkBinaryAvailable(bin);
    if (!available) {
      return {
        success: false,
        packageName: cleanName,
        logs: [`[Tooling] "${bin}" is not installed on the server environment.`],
        error: `Package manager "${bin}" is unavailable on this host.`,
        errorCode: 'tool_unavailable',
      };
    }
  }

  if (bin === 'npm' || bin === 'pnpm' || bin === 'yarn') {
    const pkgJsonPath = path.join(wsRoot, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) {
      fs.writeFileSync(
        pkgJsonPath,
        JSON.stringify({ name: `infra-ws-${sanitizeSegment(workspaceId)}`, private: true, version: '1.0.0' }, null, 2),
        'utf-8'
      );
    }
  }

  let args: string[];
  if (bin === 'npm') {
    args = ['install', '--no-audit', '--no-fund', '--ignore-scripts', cleanName];
  } else if (bin === 'pnpm') {
    args = ['add', '--ignore-scripts', cleanName];
  } else if (bin === 'yarn') {
    args = ['add', '--ignore-scripts', cleanName];
  } else if (bin === 'uv') {
    args = ['pip', 'install', cleanName];
  } else if (bin === 'composer') {
    args = ['require', '--no-scripts', cleanName];
  } else if (bin === 'cargo') {
    args = ['add', cleanName];
  } else {
    args = ['install', '--target', path.join(wsRoot, '.py_packages'), cleanName];
  }

  logs.push(`[Sandbox] Installing "${cleanName}" via ${bin} inside isolated workspace...`);

  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd: wsRoot,
      timeout: 45000,
      maxBuffer: 1024 * 1024,
      env: buildSanitizedChildEnv(),
      signal,
    });
    if (stdout) logs.push(stdout.trim().slice(0, 800));
    if (stderr) logs.push(stderr.trim().slice(0, 500));

    let installedVersion = 'installed';
    const pkgJsonPath = path.join(wsRoot, 'package.json');
    if ((bin === 'npm' || bin === 'pnpm' || bin === 'yarn') && fs.existsSync(pkgJsonPath)) {
      try {
        const updatedPkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));
        const baseName = cleanName.replace(/(?!^)@[^@]+$/, '');
        if (updatedPkg?.dependencies?.[baseName]) {
          installedVersion = String(updatedPkg.dependencies[baseName]);
        }
      } catch {}
    }

    saveWorkspacePackage(uid, workspaceId, {
      name: cleanName,
      version: installedVersion,
      manager: bin === 'pip' || bin === 'pip3' || bin === 'uv' ? 'pip' : 'npm',
      installedAt: new Date().toISOString(),
      workspaceId,
    });

    return { success: true, packageName: cleanName, version: installedVersion, logs };
  } catch (err: any) {
    const msg = err?.stderr || err?.message || `Failed to install ${cleanName}`;
    logs.push(`[Error] ${msg}`);
    return { success: false, packageName: cleanName, logs, error: msg };
  }
}

export async function uninstallPackageFromWorkspace(params: {
  uid: string;
  workspaceId?: string;
  packageName: string;
}): Promise<{ success: boolean; packageName: string; logs: string[]; error?: string }> {
  const { uid, workspaceId = 'default', packageName } = params;
  const cleanName = (packageName || '').trim();
  if (!/^(@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i.test(cleanName)) {
    return { success: false, packageName: cleanName, logs: [], error: 'Invalid package name format.' };
  }
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  const logs: string[] = [];
  if (fs.existsSync(path.join(wsRoot, 'package.json')) && (await checkBinaryAvailable('npm'))) {
    try {
      const { stdout, stderr } = await execFileAsync('npm', ['uninstall', '--ignore-scripts', cleanName], {
        cwd: wsRoot,
        timeout: 30000,
        env: buildSanitizedChildEnv(),
      });
      if (stdout) logs.push(stdout.trim().slice(0, 600));
      if (stderr) logs.push(stderr.trim().slice(0, 400));
      removeWorkspacePackageFromManifest(uid, workspaceId, cleanName);
      return { success: true, packageName: cleanName, logs };
    } catch (err: any) {
      return {
        success: false,
        packageName: cleanName,
        logs,
        error: err?.stderr || err?.message || 'Uninstall failed.',
      };
    }
  }
  removeWorkspacePackageFromManifest(uid, workspaceId, cleanName);
  return { success: true, packageName: cleanName, logs: [`Removed "${cleanName}" from workspace manifest.`] };
}

const ALLOWED_SAFE_BINARIES = new Set([
  'node',
  'npm',
  'npx',
  'git',
  'ls',
  'pwd',
  'echo',
  'cat',
  'python3',
  'pytest',
  'tsc',
]);

const DANGEROUS_COMMAND_FLAGS = new Set([
  '-e',
  '--eval',
  '-p',
  '--print',
  '-r',
  '--require',
  '--import',
  '-c',
  '--exec',
  '-u',
  '--upload-pack',
  '--config',
]);

export function validateSandboxedCommand(
  uid: string,
  workspaceId: string,
  rawCommand: string
): { bin: string; args: string[]; wsRoot: string } {
  const trimmed = (rawCommand || '').trim();
  if (!trimmed || trimmed.length > 512) {
    throw new Error('Command is empty or exceeds permitted length.');
  }
  if (/[;|&$`><\\!\n\r\0]/.test(trimmed)) {
    throw new Error('Command contains disallowed shell metacharacters.');
  }
  const parts = trimmed.split(/\s+/).filter(Boolean);
  const bin = parts[0];
  const args = parts.slice(1);
  if (!bin || !ALLOWED_SAFE_BINARIES.has(bin)) {
    throw new Error(`Command binary "${bin || ''}" is not in the sandboxed allowlist.`);
  }
  if (args.length > 16) {
    throw new Error('Too many command arguments.');
  }

  for (const arg of args) {
    const lowerArg = arg.toLowerCase();
    const flagHead = lowerArg.split('=')[0];
    if (DANGEROUS_COMMAND_FLAGS.has(flagHead) || lowerArg.startsWith('ext::')) {
      throw new Error(`Disallowed command flag or protocol "${arg}" rejected.`);
    }
    if (path.isAbsolute(arg) || arg.includes('..')) {
      throw new Error(`Unsafe path argument "${arg}" outside workspace root rejected.`);
    }
    if (!arg.startsWith('-') && (arg.includes('/') || arg.includes('.'))) {
      resolveSafeWorkspacePath(uid, workspaceId, arg);
    }
  }

  return { bin, args, wsRoot: getWorkspaceRootForUser(uid, workspaceId) };
}

export async function runWorkspaceDevCommand(
  uid: string,
  workspaceId: string,
  rawCommand: string,
  timeoutMs: number = 25000
): Promise<{
  success: boolean;
  bin: string;
  args: string[];
  stdout: string;
  stderr: string;
  exitCode: number;
  error?: string;
}> {
  const { bin, args, wsRoot } = validateSandboxedCommand(uid, workspaceId, rawCommand);
  const available = await checkBinaryAvailable(bin);
  if (!available) {
    return {
      success: false,
      bin,
      args,
      stdout: '',
      stderr: '',
      exitCode: 127,
      error: `Binary "${bin}" is not available on this host.`,
    };
  }
  try {
    const { stdout, stderr } = await execFileAsync(bin, args, {
      cwd: wsRoot,
      timeout: Math.min(45000, Math.max(1000, timeoutMs)),
      maxBuffer: 1024 * 1024,
      env: buildSanitizedChildEnv(),
    });
    return {
      success: true,
      bin,
      args,
      stdout: String(stdout || '').slice(0, 16000),
      stderr: String(stderr || '').slice(0, 8000),
      exitCode: 0,
    };
  } catch (err: any) {
    return {
      success: false,
      bin,
      args,
      stdout: String(err?.stdout || '').slice(0, 16000),
      stderr: String(err?.stderr || '').slice(0, 8000),
      exitCode: typeof err?.code === 'number' ? err.code : 1,
      error: err?.message || 'Command failed.',
    };
  }
}

export async function inspectWorkspaceBuildErrors(
  uid: string,
  workspaceId: string = 'default'
): Promise<{
  ok: boolean;
  checkedCommand: string | null;
  projectTypes: string[];
  errors: Array<{ file?: string; line?: number; message: string }>;
  rawOutput: string;
}> {
  const info = await detectWorkspaceProject(uid, workspaceId);
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);

  let commandToRun: string | null = null;
  if (fs.existsSync(path.join(wsRoot, 'tsconfig.json')) && (await checkBinaryAvailable('npx'))) {
    commandToRun = 'npx tsc --noEmit';
  } else if (info.scripts?.typecheck && info.availableTools?.npm) {
    commandToRun = 'npm run typecheck';
  } else if (info.scripts?.build && info.availableTools?.npm) {
    commandToRun = 'npm run build';
  } else {
    const pyFiles = listWorkspaceFiles(uid, workspaceId).filter((f) => !f.isDirectory && f.path.endsWith('.py'));
    if (pyFiles.length > 0 && info.availableTools?.python3) {
      commandToRun = `python3 -m py_compile ${pyFiles[0].path}`;
    }
  }

  if (!commandToRun) {
    return {
      ok: true,
      checkedCommand: null,
      projectTypes: info.projectTypes,
      errors: [],
      rawOutput: 'No build/typecheck script or compiler configuration detected in workspace.',
    };
  }

  const res = await runWorkspaceDevCommand(uid, workspaceId, commandToRun, 25_000);
  const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
  const parsedErrors: Array<{ file?: string; line?: number; message: string }> = [];
  for (const line of combined.split(/\r?\n/)) {
    const tsMatch = /^([^\s:(]+)\((\d+),\d+\):\s*error\s+(TS\d+:\s*.+)$/.exec(line.trim());
    if (tsMatch) {
      parsedErrors.push({ file: tsMatch[1], line: Number(tsMatch[2]), message: tsMatch[3] });
    } else if (/error\b|SyntaxError|ReferenceError|TypeError/i.test(line) && parsedErrors.length < 25) {
      parsedErrors.push({ message: line.trim().slice(0, 300) });
    }
  }

  return {
    ok: res.success,
    checkedCommand: commandToRun,
    projectTypes: info.projectTypes,
    errors: parsedErrors.slice(0, 30),
    rawOutput: combined.slice(0, 12_000),
  };
}

export async function getGitWorkspaceStatus(
  uid: string,
  workspaceId: string = 'default'
): Promise<GitWorkspaceStatus> {
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  if (!fs.existsSync(path.join(wsRoot, '.git'))) {
    return { isRepo: false, changedFiles: [], diffPreview: '', recentCommits: [] };
  }
  if (!(await checkBinaryAvailable('git'))) {
    return {
      isRepo: true,
      changedFiles: [],
      diffPreview: 'git binary unavailable on host.',
      recentCommits: [],
    };
  }
  const env = buildSanitizedChildEnv();
  const safeGit = async (args: string[]) => {
    try {
      const { stdout } = await execFileAsync('git', args, { cwd: wsRoot, timeout: 6000, env });
      return stdout.trim();
    } catch {
      return '';
    }
  };
  const [branch, statusOut, diffOut, logOut] = await Promise.all([
    safeGit(['rev-parse', '--abbrev-ref', 'HEAD']),
    safeGit(['status', '--short']),
    safeGit(['diff', '--no-color']),
    safeGit(['log', '-n', '10', '--oneline']),
  ]);

  const changedFiles = statusOut
    ? statusOut.split(/\r?\n/).filter(Boolean).map((line) => ({
        status: line.slice(0, 2).trim() || 'M',
        path: line.slice(3).trim(),
      }))
    : [];

  return {
    isRepo: true,
    branch: branch || 'HEAD',
    changedFiles,
    diffPreview: diffOut.slice(0, 12000),
    recentCommits: logOut ? logOut.split(/\r?\n/).filter(Boolean) : [],
  };
}

async function executeTaskInternally(task: InternalTaskRecord): Promise<void> {
  const signal = task.abortController.signal;
  const appendLog = (level: TaskLog['level'], message: string, progress?: number) => {
    if (signal.aborted) return;
    task.logs.push({ timestamp: new Date().toISOString(), level, message });
    if (typeof progress === 'number') task.progress = progress;
    task.updatedAt = new Date().toISOString();
  };

  task.status = 'running';
  task.pendingPermission = undefined;
  appendLog('info', `Executing verified task (${task.taskType}) in isolated workspace...`, 20);

  try {
    const workspaceId = String(task.payload?.workspaceId || 'default');

    if (task.taskType === 'eval_js' && typeof task.payload?.code === 'string') {
      const sandboxRes = await runSandboxedJavaScript(task.payload.code, 2000);
      if (signal.aborted) return;
      sandboxRes.logs.forEach((line) => appendLog('info', line));
      if (!sandboxRes.success) {
        throw new Error(sandboxRes.error || 'Sandboxed JS execution failed.');
      }
      const artifact: TaskArtifact = {
        id: `art_${Date.now()}`,
        name: 'sandbox_output.txt',
        type: 'text',
        content: [...sandboxRes.logs, sandboxRes.result ? `Result: ${sandboxRes.result}` : ''].filter(Boolean).join('\n'),
        previewAvailable: true,
      };
      task.generatedArtifacts.push(artifact);
      appendLog('info', 'Sandboxed JavaScript execution verified and completed.', 100);
      task.status = 'completed';
      return;
    }

    if (task.taskType === 'write_workspace_file') {
      const relPath = String(task.payload?.path || 'output.txt');
      const content = String(task.payload?.content || '');
      const saved = saveWorkspaceFile(task.userId, workspaceId, relPath, content);
      task.generatedArtifacts.push({
        id: `art_${Date.now()}`,
        name: relPath,
        type: 'code',
        content: content.slice(0, 8000),
        previewAvailable: true,
      });
      appendLog('info', `Wrote ${saved.size} bytes to workspace path "${relPath}".`, 100);
      task.status = 'completed';
      return;
    }

    if (task.taskType === 'install_repo' && typeof task.payload?.repoUrl === 'string') {
      const repoRes = await installGitHubRepoInWorkspace({
        uid: task.userId,
        workspaceId,
        repoUrl: task.payload.repoUrl,
        signal,
      });
      repoRes.logs.forEach((l) => appendLog(repoRes.success ? 'info' : 'error', l));
      if (!repoRes.success) throw new Error(repoRes.error || 'Repository install failed.');
      appendLog('info', `Repository ${repoRes.repoName} ready in isolated workspace.`, 100);
      task.status = 'completed';
      return;
    }

    if (task.taskType === 'install_package' && typeof task.payload?.packageName === 'string') {
      const pkgRes = await installPackageInWorkspace({
        uid: task.userId,
        workspaceId,
        packageName: task.payload.packageName,
        manager: task.payload.manager,
        signal,
      });
      pkgRes.logs.forEach((l) => appendLog(pkgRes.success ? 'info' : 'error', l));
      if (!pkgRes.success) throw new Error(pkgRes.error || 'Package install failed.');
      appendLog('info', `Package ${pkgRes.packageName} installed.`, 100);
      task.status = 'completed';
      return;
    }

    if (task.taskType === 'execute_command' && typeof task.payload?.command === 'string') {
      const cmdRes = await runWorkspaceDevCommand(task.userId, workspaceId, task.payload.command, 15000);
      if (!cmdRes.success) {
        throw new Error(cmdRes.error || cmdRes.stderr || 'Command failed.');
      }
      const combined = [cmdRes.stdout, cmdRes.stderr].filter(Boolean).join('\n').trim();
      task.generatedArtifacts.push({
        id: `art_${Date.now()}`,
        name: 'command_output.txt',
        type: 'text',
        content: combined || '(completed with no output)',
        previewAvailable: true,
      });
      appendLog('info', `Executed "${cmdRes.bin}" cleanly inside isolated workspace.`, 100);
      task.status = 'completed';
      return;
    }

    const files = listWorkspaceFiles(task.userId, workspaceId);
    const packages = listWorkspacePackages(task.userId, workspaceId);
    appendLog('info', `Workspace inspection complete: ${files.length} files, ${packages.length} packages.`, 100);
    task.generatedArtifacts.push({
      id: `art_${Date.now()}`,
      name: 'workspace_manifest.json',
      type: 'json',
      content: JSON.stringify({ workspaceId, filesCount: files.length, packages }, null, 2),
      previewAvailable: true,
    });
    task.status = 'completed';
  } catch (err: any) {
    if (!signal.aborted) {
      task.status = 'failed';
      task.error = err?.message || String(err);
      task.updatedAt = new Date().toISOString();
      task.logs.push({
        timestamp: task.updatedAt,
        level: 'error',
        message: `Task execution failed: ${task.error}`,
      });
    }
  }
}

const CONSEQUENTIAL_TASK_TYPES = new Set([
  'execute_command',
  'install_repo',
  'install_package',
  'write_workspace_file',
  'eval_js',
]);

export function sanitizePublicTask(task: InternalTaskRecord): AgentTask {
  const { abortController: _, taskType: _t, payload: _p, ...publicTask } = task;
  return publicTask;
}

export function createPermissionedTask(params: {
  uid: string;
  taskId?: string;
  title?: string;
  conversationId?: string;
  conversationTitle?: string;
  taskType?: string;
  payload?: Record<string, any>;
  attachedFiles?: AgentTask['attachedFiles'];
  approved?: boolean;
}): AgentTask {
  const id = sanitizeSegment(
    params.taskId || `task_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    `task_${Date.now()}`
  );
  const now = new Date().toISOString();
  const taskType = (params.taskType || 'inspect_workspace').trim();
  const requiresApproval = CONSEQUENTIAL_TASK_TYPES.has(taskType) && params.approved !== true;

  const task: InternalTaskRecord = {
    id,
    userId: params.uid || 'anonymous',
    conversationId: params.conversationId || '',
    conversationTitle: params.conversationTitle || 'Agent Task',
    title: params.title || `Workspace Task (${taskType})`,
    status: requiresApproval ? 'waiting_permission' : 'queued',
    progress: requiresApproval ? 10 : 15,
    startedAt: now,
    updatedAt: now,
    logs: [
      {
        timestamp: now,
        level: 'info',
        message: requiresApproval
          ? `Awaiting explicit user permission before executing "${taskType}".`
          : `Initialized task "${taskType}" in isolated workspace.`,
      },
    ],
    attachedFiles: Array.isArray(params.attachedFiles) ? params.attachedFiles : [],
    generatedArtifacts: [],
    pendingPermission: requiresApproval
      ? {
          action: taskType,
          command: String(
            params.payload?.command ||
              params.payload?.repoUrl ||
              params.payload?.packageName ||
              params.payload?.path ||
              taskType
          ),
          reason: `Explicit approval required before modifying or executing inside workspace.`,
        }
      : undefined,
    taskType,
    payload: params.payload || {},
    abortController: new AbortController(),
  };

  taskStore.set(id, task);

  if (!requiresApproval) {
    void executeTaskInternally(task);
  }

  return sanitizePublicTask(task);
}

export async function approveUserTask(uid: string, taskId: string): Promise<AgentTask | null> {
  const task = taskStore.get(taskId);
  if (!task || task.userId !== uid) return null;
  if (task.status !== 'waiting_permission') return sanitizePublicTask(task);
  await executeTaskInternally(task);
  return sanitizePublicTask(task);
}

export function rejectUserTask(uid: string, taskId: string): AgentTask | null {
  const task = taskStore.get(taskId);
  if (!task || task.userId !== uid) return null;
  task.abortController.abort();
  task.status = 'cancelled';
  task.pendingPermission = undefined;
  task.updatedAt = new Date().toISOString();
  task.logs.push({
    timestamp: task.updatedAt,
    level: 'warn',
    message: 'Permission denied by user. Task was not executed.',
  });
  return sanitizePublicTask(task);
}

export function cancelUserTask(uid: string, taskId: string): AgentTask | null {
  const task = taskStore.get(taskId);
  if (!task || task.userId !== uid) return null;
  if (task.status === 'running' || task.status === 'queued' || task.status === 'waiting_permission') {
    task.abortController.abort();
    task.status = 'cancelled';
    task.pendingPermission = undefined;
    task.updatedAt = new Date().toISOString();
    task.logs.push({
      timestamp: task.updatedAt,
      level: 'warn',
      message: 'Task execution stopped by user.',
    });
  }
  return sanitizePublicTask(task);
}

export function listUserTasks(uid: string): AgentTask[] {
  return Array.from(taskStore.values())
    .filter((t) => t.userId === uid)
    .map(sanitizePublicTask)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

export function getUserTask(uid: string, taskId: string): AgentTask | null {
  const task = taskStore.get(taskId);
  if (!task || task.userId !== uid) return null;
  return sanitizePublicTask(task);
}

export function deleteAllUserTasksAndWorkspace(uid: string): void {
  for (const [id, task] of taskStore.entries()) {
    if (task.userId === uid) {
      task.abortController.abort();
      taskStore.delete(id);
    }
  }
  const safeUid = sanitizeSegment(uid, 'anonymous');
  const userDir = path.join(WORKSPACES_ROOT, safeUid);
  if (fs.existsSync(userDir)) {
    try {
      fs.rmSync(userDir, { recursive: true, force: true });
    } catch {}
  }
}
