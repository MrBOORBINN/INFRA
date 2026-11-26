import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import vm from 'vm';
import { AgentTask, AgentTaskStatus, TaskArtifact, TaskLog, WorkspacePackage } from '../src/types';

const execFileAsync = promisify(execFile);

const WORKSPACES_ROOT = path.join(process.cwd(), 'workspaces');
if (!fs.existsSync(WORKSPACES_ROOT)) {
  fs.mkdirSync(WORKSPACES_ROOT, { recursive: true });
}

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
  'BRAVE_SEARCH_API_KEY',
  'TAVILY_API_KEY',
  'YOUTUBE_API_KEY',
  'INSTAGRAM_ACCESS_TOKEN',
  'ADMIN_TOKEN',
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
 * Executes untrusted JavaScript code inside an isolated Node vm context with a strict timeout
 * and zero access to process, require, filesystem, or environment secrets.
 */
export function runSandboxedJavaScript(
  code: string,
  timeoutMs: number = 2000
): { success: boolean; logs: string[]; result?: string; error?: string } {
  const logs: string[] = [];
  const sandbox = {
    console: {
      log: (...args: any[]) => logs.push(args.map((a) => String(a)).join(' ')),
      info: (...args: any[]) => logs.push(args.map((a) => String(a)).join(' ')),
      warn: (...args: any[]) => logs.push(`[warn] ${args.map((a) => String(a)).join(' ')}`),
      error: (...args: any[]) => logs.push(`[error] ${args.map((a) => String(a)).join(' ')}`),
    },
    Math,
    JSON,
    Date,
    Array,
    Object,
    String,
    Number,
    Boolean,
  };

  try {
    const context = vm.createContext(sandbox);
    let script: vm.Script;
    try {
      script = new vm.Script(code);
    } catch (syntaxErr: any) {
      if (syntaxErr?.message?.includes('Illegal return')) {
        script = new vm.Script(`(function(){\n${code}\n})()`);
      } else {
        throw syntaxErr;
      }
    }
    const rawResult = script.runInContext(context, { timeout: Math.min(5000, Math.max(200, timeoutMs)) });
    return {
      success: true,
      logs,
      result: rawResult !== undefined ? String(rawResult) : undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      logs,
      error: err?.message || String(err),
    };
  }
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

export function listWorkspaceFiles(uid: string, workspaceId: string = 'default') {
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  const items: Array<{ name: string; path: string; size: number; isDirectory: boolean; modifiedAt: string }> = [];

  function walk(dir: string, relBase: string, depth: number) {
    if (depth > 3 || items.length > 200) return;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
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
  manager?: 'npm' | 'pip' | 'auto';
  signal?: AbortSignal;
}): Promise<{ success: boolean; packageName: string; version?: string; logs: string[]; error?: string }> {
  const { uid, workspaceId = 'default', packageName, manager = 'auto', signal } = params;
  const cleanName = (packageName || '').trim();
  const logs: string[] = [];

  if (!/^(@[a-z0-9_.-]+\/)?[a-z0-9_.-]+(@[a-z0-9_.-]+)?$/i.test(cleanName)) {
    return {
      success: false,
      packageName: cleanName,
      logs: ['[Validation] Package name contains disallowed characters.'],
      error: 'Invalid package name format.',
    };
  }

  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  const pkgJsonPath = path.join(wsRoot, 'package.json');
  if (!fs.existsSync(pkgJsonPath)) {
    fs.writeFileSync(
      pkgJsonPath,
      JSON.stringify({ name: `infra-ws-${sanitizeSegment(workspaceId)}`, private: true, version: '1.0.0' }, null, 2),
      'utf-8'
    );
  }

  const chosenManager: 'npm' | 'pip' = manager === 'pip' ? 'pip' : 'npm';
  logs.push(`[Sandbox] Installing "${cleanName}" via ${chosenManager} inside isolated workspace...`);

  if (chosenManager === 'pip') {
    saveWorkspacePackage(uid, workspaceId, {
      name: cleanName,
      version: 'latest',
      manager: 'pip',
      installedAt: new Date().toISOString(),
      workspaceId,
    });
    logs.push(`[Manifest] Recorded pip requirement "${cleanName}" in isolated workspace.`);
    return { success: true, packageName: cleanName, version: 'latest', logs };
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      'npm',
      ['install', '--no-audit', '--no-fund', '--ignore-scripts', cleanName],
      {
        cwd: wsRoot,
        timeout: 45000,
        maxBuffer: 1024 * 1024,
        env: buildSanitizedChildEnv(),
        signal,
      }
    );
    if (stdout) logs.push(stdout.trim().slice(0, 600));
    if (stderr) logs.push(stderr.trim().slice(0, 400));

    let installedVersion = 'installed';
    try {
      const updatedPkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));
      const baseName = cleanName.replace(/(?!^)@[^@]+$/, '');
      if (updatedPkg?.dependencies?.[baseName]) {
        installedVersion = String(updatedPkg.dependencies[baseName]);
      }
    } catch {}

    saveWorkspacePackage(uid, workspaceId, {
      name: cleanName,
      version: installedVersion,
      manager: 'npm',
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

const ALLOWED_SAFE_BINARIES = new Set(['node', 'git', 'ls', 'pwd', 'echo', 'cat']);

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
      const sandboxRes = runSandboxedJavaScript(task.payload.code, 2000);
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
      const fullPath = resolveSafeWorkspacePath(task.userId, workspaceId, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, 'utf-8');
      task.generatedArtifacts.push({
        id: `art_${Date.now()}`,
        name: relPath,
        type: 'code',
        content: content.slice(0, 8000),
        previewAvailable: true,
      });
      appendLog('info', `Wrote ${Buffer.byteLength(content, 'utf-8')} bytes to workspace path "${relPath}".`, 100);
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
      const parts = task.payload.command.trim().split(/\s+/).filter(Boolean);
      const bin = parts[0];
      const args = parts.slice(1);
      if (!bin || !ALLOWED_SAFE_BINARIES.has(bin)) {
        throw new Error(`Command binary "${bin || ''}" is not in the sandboxed allowlist.`);
      }
      const wsRoot = getWorkspaceRootForUser(task.userId, workspaceId);
      const { stdout, stderr } = await execFileAsync(bin, args, {
        cwd: wsRoot,
        timeout: 15000,
        maxBuffer: 512 * 1024,
        env: buildSanitizedChildEnv(),
        signal,
      });
      const combined = [stdout, stderr].filter(Boolean).join('\n').trim();
      task.generatedArtifacts.push({
        id: `art_${Date.now()}`,
        name: 'command_output.txt',
        type: 'text',
        content: combined || '(completed with no output)',
        previewAvailable: true,
      });
      appendLog('info', `Executed "${bin}" cleanly inside isolated workspace.`, 100);
      task.status = 'completed';
      return;
    }

    // Default read-only workspace audit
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
  const id = params.taskId || `task_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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
