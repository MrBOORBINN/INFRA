import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { infraEventBus } from '../core/eventBus';
import { GitSnapshotEntity, workspaceDb } from '../core/workspaceSchema';
import { buildSanitizedChildEnv, getWorkspaceRootForUser } from '../executionEngine';
import { redactSecrets } from '../safetyEngine';

const execFileAsync = promisify(execFile);

async function runGit(wsRoot: string, args: string[], timeoutMs = 8000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd: wsRoot,
      timeout: timeoutMs,
      maxBuffer: 2 * 1024 * 1024,
      env: {
        ...buildSanitizedChildEnv(),
        GIT_TERMINAL_PROMPT: '0',
      },
    });
    return { ok: true, stdout: String(stdout || '').trim(), stderr: String(stderr || '').trim() };
  } catch (err: any) {
    return {
      ok: false,
      stdout: String(err?.stdout || '').trim(),
      stderr: redactSecrets(String(err?.stderr || err?.message || 'Git command failed')).trim(),
    };
  }
}

function assertSafeRefName(name: string, label = 'ref'): string {
  const clean = (name || '').trim();
  if (!clean || !/^[a-zA-Z0-9/_.-]{1,100}$/.test(clean) || clean.includes('..') || clean.startsWith('-')) {
    throw new Error(`Invalid ${label} name "${name}".`);
  }
  return clean;
}

export async function ensureGitRepo(uid: string, workspaceId: string = 'default'): Promise<{ initialized: boolean; branch: string }> {
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  const gitDir = path.join(wsRoot, '.git');
  if (!fs.existsSync(gitDir)) {
    const init = await runGit(wsRoot, ['init', '-b', 'main']);
    if (!init.ok) {
      await runGit(wsRoot, ['init']);
    }
    await runGit(wsRoot, ['config', 'user.name', 'INFRA VOLT Engine']);
    await runGit(wsRoot, ['config', 'user.email', 'infra-volt@local.workspace']);
    await infraEventBus.publish({
      domain: 'git.operation',
      eventType: 'git.repo.initialized',
      uid,
      workspaceId,
      payload: { branch: 'main' },
    });
    return { initialized: true, branch: 'main' };
  }
  const head = await runGit(wsRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return { initialized: false, branch: head.stdout || 'main' };
}

export async function createPreEditSnapshot(params: {
  uid: string;
  workspaceId?: string;
  reason?: string;
}): Promise<GitSnapshotEntity> {
  const workspaceId = params.workspaceId || 'default';
  const wsRoot = getWorkspaceRootForUser(params.uid, workspaceId);
  const repoInfo = await ensureGitRepo(params.uid, workspaceId);

  const headHashRes = await runGit(wsRoot, ['rev-parse', 'HEAD']);
  let commitHash = headHashRes.ok ? headHashRes.stdout : '';

  // Create lightweight git stash/tag snapshot if working tree has changes or no commits yet
  const statusRes = await runGit(wsRoot, ['status', '--porcelain']);
  let snapshotRef = '';
  if (!commitHash || statusRes.stdout.length > 0) {
    await runGit(wsRoot, ['add', '-A']);
    const treeWrite = await runGit(wsRoot, ['write-tree']);
    if (treeWrite.ok && treeWrite.stdout) {
      snapshotRef = treeWrite.stdout;
      if (!commitHash) {
        const commitMsg = `infra snapshot: ${params.reason || 'baseline'}`;
        const commitRes = await runGit(wsRoot, ['commit', '--allow-empty', '-m', commitMsg]);
        if (commitRes.ok) {
          const rev = await runGit(wsRoot, ['rev-parse', 'HEAD']);
          commitHash = rev.stdout || commitHash;
        }
      }
    }
  } else {
    const stashCreate = await runGit(wsRoot, ['stash', 'create']);
    snapshotRef = stashCreate.stdout || commitHash;
  }

  const snapshot: GitSnapshotEntity = {
    id: `gsnap_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    uid: params.uid,
    workspaceId,
    branch: repoInfo.branch,
    commitHash: commitHash || 'HEAD',
    snapshotRef: snapshotRef || commitHash || 'HEAD',
    reason: (params.reason || 'Pre-edit safety snapshot').slice(0, 200),
    createdAt: new Date().toISOString(),
  };

  workspaceDb.gitSnapshots.set(snapshot.id, snapshot);
  await infraEventBus.publish({
    domain: 'git.snapshot',
    eventType: 'git.snapshot.created',
    uid: params.uid,
    workspaceId,
    payload: { snapshotId: snapshot.id, commitHash: snapshot.commitHash, branch: snapshot.branch },
  });
  return snapshot;
}

export async function listBranches(uid: string, workspaceId: string = 'default'): Promise<{
  currentBranch: string;
  branches: string[];
}> {
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  if (!fs.existsSync(path.join(wsRoot, '.git'))) {
    return { currentBranch: '', branches: [] };
  }
  const [cur, list] = await Promise.all([
    runGit(wsRoot, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(wsRoot, ['branch', '--format=%(refname:short)']),
  ]);
  const branches = list.stdout ? list.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
  return { currentBranch: cur.stdout || 'main', branches };
}

export async function switchOrCreateBranch(params: {
  uid: string;
  workspaceId?: string;
  branchName: string;
  create?: boolean;
}): Promise<{ ok: boolean; branch: string; message: string }> {
  const workspaceId = params.workspaceId || 'default';
  const branch = assertSafeRefName(params.branchName, 'branch');
  const wsRoot = getWorkspaceRootForUser(params.uid, workspaceId);
  await ensureGitRepo(params.uid, workspaceId);

  const args = params.create ? ['checkout', '-B', branch] : ['checkout', branch];
  const res = await runGit(wsRoot, args);
  if (res.ok) {
    await infraEventBus.publish({
      domain: 'git.operation',
      eventType: 'git.branch.switched',
      uid: params.uid,
      workspaceId,
      payload: { branch, created: Boolean(params.create) },
    });
  }
  return {
    ok: res.ok,
    branch,
    message: res.ok ? `Active branch is "${branch}".` : res.stderr || 'Failed to switch branch.',
  };
}

export async function commitWorkspaceChanges(params: {
  uid: string;
  workspaceId?: string;
  message: string;
}): Promise<{ ok: boolean; commitHash?: string; summary: string }> {
  const workspaceId = params.workspaceId || 'default';
  const wsRoot = getWorkspaceRootForUser(params.uid, workspaceId);
  await ensureGitRepo(params.uid, workspaceId);

  const safeMsg = (params.message || 'INFRA VOLT automated commit').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  await runGit(wsRoot, ['add', '-A']);
  const status = await runGit(wsRoot, ['status', '--porcelain']);
  if (!status.stdout) {
    const rev = await runGit(wsRoot, ['rev-parse', 'HEAD']);
    return { ok: true, commitHash: rev.stdout || undefined, summary: 'Working tree clean; nothing to commit.' };
  }
  const committed = await runGit(wsRoot, ['commit', '-m', safeMsg]);
  if (!committed.ok) {
    return { ok: false, summary: committed.stderr || 'Commit failed.' };
  }
  const rev = await runGit(wsRoot, ['rev-parse', 'HEAD']);
  await infraEventBus.publish({
    domain: 'git.operation',
    eventType: 'git.commit.created',
    uid: params.uid,
    workspaceId,
    payload: { commitHash: rev.stdout, message: safeMsg },
  });
  return { ok: true, commitHash: rev.stdout, summary: committed.stdout || safeMsg };
}

export async function validateUnifiedPatch(params: {
  uid: string;
  workspaceId?: string;
  patchText: string;
}): Promise<{ applicable: boolean; conflicts: string[]; error?: string }> {
  const workspaceId = params.workspaceId || 'default';
  const wsRoot = getWorkspaceRootForUser(params.uid, workspaceId);
  if (!params.patchText || !params.patchText.trim()) {
    return { applicable: false, conflicts: [], error: 'Patch text is empty.' };
  }
  const tmpPatch = path.join(wsRoot, `.infra-patch-${crypto.randomBytes(4).toString('hex')}.diff`);
  try {
    fs.writeFileSync(tmpPatch, params.patchText, 'utf-8');
    const check = await runGit(wsRoot, ['apply', '--check', path.basename(tmpPatch)]);
    if (check.ok) {
      return { applicable: true, conflicts: [] };
    }
    const conflicts = check.stderr
      .split(/\r?\n/)
      .filter((l) => /error:|patch failed|does not match/i.test(l));
    return { applicable: false, conflicts, error: check.stderr };
  } finally {
    try {
      if (fs.existsSync(tmpPatch)) fs.unlinkSync(tmpPatch);
    } catch {}
  }
}

export async function detectMergeConflicts(uid: string, workspaceId: string = 'default'): Promise<{
  hasConflicts: boolean;
  conflictedFiles: string[];
}> {
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  const res = await runGit(wsRoot, ['diff', '--name-only', '--diff-filter=U']);
  const conflictedFiles = res.stdout ? res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
  return { hasConflicts: conflictedFiles.length > 0, conflictedFiles };
}

export async function analyzeCommitHistory(uid: string, workspaceId: string = 'default', limit = 15): Promise<{
  commits: Array<{ hash: string; author: string; date: string; message: string }>;
}> {
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  if (!fs.existsSync(path.join(wsRoot, '.git'))) {
    return { commits: [] };
  }
  const bounded = Math.min(50, Math.max(1, limit));
  const res = await runGit(wsRoot, ['log', `-n`, String(bounded), '--pretty=format:%h|%an|%ad|%s', '--date=iso']);
  if (!res.ok || !res.stdout) return { commits: [] };
  const commits = res.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash = '', author = '', date = '', ...rest] = line.split('|');
      return { hash, author, date, message: rest.join('|') };
    });
  return { commits };
}

export async function rollbackToSnapshot(params: {
  uid: string;
  workspaceId?: string;
  snapshotId: string;
}): Promise<{ ok: boolean; restoredCommit?: string; message: string }> {
  const workspaceId = params.workspaceId || 'default';
  const snap = workspaceDb.gitSnapshots.get(params.snapshotId);
  if (!snap || snap.uid !== params.uid || snap.workspaceId !== workspaceId) {
    return { ok: false, message: 'Git snapshot not found for this workspace.' };
  }
  const wsRoot = getWorkspaceRootForUser(params.uid, workspaceId);
  const targetRef = assertSafeRefName(snap.commitHash || 'HEAD', 'commit');
  const res = await runGit(wsRoot, ['reset', '--hard', targetRef]);
  if (res.ok) {
    await infraEventBus.publish({
      domain: 'git.snapshot',
      eventType: 'git.snapshot.restored',
      uid: params.uid,
      workspaceId,
      payload: { snapshotId: snap.id, commitHash: targetRef },
    });
  }
  return {
    ok: res.ok,
    restoredCommit: targetRef,
    message: res.ok ? `Workspace rolled back to snapshot ${snap.id} (${targetRef}).` : res.stderr || 'Rollback failed.',
  };
}
