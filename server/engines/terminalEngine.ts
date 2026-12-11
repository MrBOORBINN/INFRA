import { ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import path from 'node:path';
import { infraEventBus } from '../core/eventBus';
import { workspaceDb } from '../core/workspaceSchema';
import { buildSanitizedChildEnv, getWorkspaceRootForUser, resolveSafeWorkspacePath } from '../executionEngine';
import { checkOperationPermission } from '../permissionService';
import { checkAndConsumeWorkspaceBudget } from '../quotaManager';
import { redactSecrets } from '../safetyEngine';

export type TerminalProcessStatus = 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'TIMED_OUT';

export interface CommandPolicySpec {
  binary: string;
  allowedSubcommands: string[] | '*';
  disallowedSubcommands: Set<string>;
  disallowedFlags: Set<string>;
  allowNetworkDefault: boolean;
  maxTimeoutMs: number;
}

const STRUCTURED_COMMAND_POLICIES: Record<string, CommandPolicySpec> = {
  node: {
    binary: 'node',
    allowedSubcommands: '*',
    disallowedSubcommands: new Set(),
    disallowedFlags: new Set(['-e', '--eval', '-p', '--print', '-r', '--require', '--import', '--inspect', '--inspect-brk']),
    allowNetworkDefault: false,
    maxTimeoutMs: 45_000,
  },
  npm: {
    binary: 'npm',
    allowedSubcommands: ['test', 'run', 'run-script', 'install', 'ci', 'list', 'ls', 'audit', '--version', '-v'],
    disallowedSubcommands: new Set(['publish', 'adduser', 'login', 'token', 'owner', 'exec', 'explore']),
    disallowedFlags: new Set(['--registry', '--userconfig']),
    allowNetworkDefault: false,
    maxTimeoutMs: 60_000,
  },
  npx: {
    binary: 'npx',
    allowedSubcommands: ['tsc', 'vitest', 'jest', 'tsx', 'eslint', 'prettier', '--no-install'],
    disallowedSubcommands: new Set(),
    disallowedFlags: new Set(['-y', '--yes', '-p', '--package', '-c', '--call']),
    allowNetworkDefault: false,
    maxTimeoutMs: 45_000,
  },
  git: {
    binary: 'git',
    allowedSubcommands: ['status', 'diff', 'log', 'branch', 'show', 'rev-parse', 'ls-files', '--version'],
    disallowedSubcommands: new Set(['push', 'remote', 'config', 'filter-branch', 'gc', 'credential']),
    disallowedFlags: new Set(['--upload-pack', '--exec', '-c', '--config', '--work-tree', '--git-dir']),
    allowNetworkDefault: false,
    maxTimeoutMs: 15_000,
  },
  python3: {
    binary: 'python3',
    allowedSubcommands: '*',
    disallowedSubcommands: new Set(),
    disallowedFlags: new Set(['-c', '-m', '--version'].filter((f) => f === '-c')),
    allowNetworkDefault: false,
    maxTimeoutMs: 45_000,
  },
  pytest: {
    binary: 'pytest',
    allowedSubcommands: '*',
    disallowedSubcommands: new Set(),
    disallowedFlags: new Set(['-o', '--override-ini']),
    allowNetworkDefault: false,
    maxTimeoutMs: 45_000,
  },
  tsc: {
    binary: 'tsc',
    allowedSubcommands: '*',
    disallowedSubcommands: new Set(),
    disallowedFlags: new Set(),
    allowNetworkDefault: false,
    maxTimeoutMs: 45_000,
  },
  ls: {
    binary: 'ls',
    allowedSubcommands: '*',
    disallowedSubcommands: new Set(),
    disallowedFlags: new Set(),
    allowNetworkDefault: false,
    maxTimeoutMs: 8_000,
  },
  pwd: {
    binary: 'pwd',
    allowedSubcommands: '*',
    disallowedSubcommands: new Set(),
    disallowedFlags: new Set(),
    allowNetworkDefault: false,
    maxTimeoutMs: 5_000,
  },
  echo: {
    binary: 'echo',
    allowedSubcommands: '*',
    disallowedSubcommands: new Set(),
    disallowedFlags: new Set(),
    allowNetworkDefault: false,
    maxTimeoutMs: 5_000,
  },
  cat: {
    binary: 'cat',
    allowedSubcommands: '*',
    disallowedSubcommands: new Set(),
    disallowedFlags: new Set(),
    allowNetworkDefault: false,
    maxTimeoutMs: 5_000,
  },
};

export interface ManagedProcessRecord {
  processId: string;
  uid: string;
  workspaceId: string;
  bin: string;
  args: string[];
  status: TerminalProcessStatus;
  pid?: number;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  error?: string;
}

interface InternalProcessEntry {
  record: ManagedProcessRecord;
  child?: ChildProcess;
  emitter: EventEmitter;
  cancelled: boolean;
}

const activeProcessMap = new Map<string, InternalProcessEntry>();

export function tokenizeCommandArgs(rawCommand: string): string[] {
  const trimmed = (rawCommand || '').trim();
  if (!trimmed || trimmed.length > 512) {
    throw new Error('Command is empty or exceeds maximum length (512).');
  }
  if (/[;|&$`><\\\n\r\0]/.test(trimmed)) {
    throw new Error('Command contains disallowed shell control characters.');
  }
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (quote) throw new Error('Unterminated quote in command.');
  if (current) tokens.push(current);
  return tokens;
}

export function evaluateCommandPolicy(params: {
  uid: string;
  workspaceId: string;
  bin: string;
  args: string[];
}): { allowed: boolean; policy?: CommandPolicySpec; reason?: string } {
  const bin = params.bin.trim();
  const policy = STRUCTURED_COMMAND_POLICIES[bin];
  if (!policy) {
    return { allowed: false, reason: `Binary "${bin}" is not authorized in structured command policy.` };
  }
  if (params.args.length > 20) {
    return { allowed: false, reason: 'Argument count exceeds policy ceiling (20).' };
  }

  const firstArg = params.args[0] || '';
  if (policy.disallowedSubcommands.has(firstArg)) {
    return { allowed: false, reason: `Subcommand "${bin} ${firstArg}" is prohibited by security policy.` };
  }
  if (Array.isArray(policy.allowedSubcommands) && firstArg && !policy.allowedSubcommands.includes(firstArg)) {
    return { allowed: false, reason: `Subcommand "${bin} ${firstArg}" is not in allowlisted subcommands.` };
  }

  for (const arg of params.args) {
    const lower = arg.toLowerCase();
    const flagHead = lower.split('=')[0];
    if (policy.disallowedFlags.has(flagHead) || lower.startsWith('ext::') || lower.includes('..')) {
      return { allowed: false, reason: `Disallowed flag or traversal argument "${arg}" blocked by policy.` };
    }
    if (path.isAbsolute(arg)) {
      return { allowed: false, reason: `Absolute path "${arg}" outside workspace blocked.` };
    }
    if (!arg.startsWith('-') && (arg.includes('/') || /\.[a-z0-9]{1,8}$/i.test(arg))) {
      resolveSafeWorkspacePath(params.uid, params.workspaceId, arg);
    }
  }

  return { allowed: true, policy };
}

export async function executeStreamingCommand(params: {
  uid: string;
  workspaceId?: string;
  command?: string;
  bin?: string;
  args?: string[];
  timeoutMs?: number;
  approved?: boolean;
  allowNetwork?: boolean;
  scopedSecrets?: Record<string, string>;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}): Promise<ManagedProcessRecord> {
  const workspaceId = params.workspaceId || 'default';
  const perm = checkOperationPermission(params.uid, 'terminal_access', {
    approved: params.approved,
    workspaceId,
  });
  if (!perm.allowed) {
    throw new Error(perm.reason || 'Terminal execution requires explicit permission.');
  }

  const budget = checkAndConsumeWorkspaceBudget(params.uid, workspaceId, 'command');
  if (!budget.allowed) {
    throw new Error(budget.reason || 'Workspace command budget exceeded.');
  }

  let bin = params.bin || '';
  let args = Array.isArray(params.args) ? params.args.map(String) : [];
  if (params.command) {
    const tokens = tokenizeCommandArgs(params.command);
    bin = tokens[0] || '';
    args = tokens.slice(1);
  }

  const policyEval = evaluateCommandPolicy({ uid: params.uid, workspaceId, bin, args });
  if (!policyEval.allowed || !policyEval.policy) {
    workspaceDb.recordAuditEvent({
      uid: params.uid,
      workspaceId,
      category: 'terminal',
      action: `${bin} ${args.join(' ')}`,
      decision: 'blocked_by_policy',
      riskTier: 'destructive',
      details: policyEval.reason || 'Policy rejected command.',
    });
    throw new Error(policyEval.reason || 'Command rejected by policy.');
  }

  const wsRoot = getWorkspaceRootForUser(params.uid, workspaceId);
  const timeoutMs = Math.min(policyEval.policy.maxTimeoutMs, Math.max(1000, params.timeoutMs ?? 20_000));
  const processId = `proc_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

  const childEnv: Record<string, string> = {
    ...buildSanitizedChildEnv(),
    INFRA_PROCESS_ID: processId,
    INFRA_NETWORK_MODE: params.allowNetwork ? 'restricted' : 'isolated_off',
  };
  if (!params.allowNetwork) {
    childEnv.HTTP_PROXY = 'http://127.0.0.1:0';
    childEnv.HTTPS_PROXY = 'http://127.0.0.1:0';
    childEnv.NO_PROXY = 'localhost,127.0.0.1';
  }
  if (params.scopedSecrets) {
    for (const [k, v] of Object.entries(params.scopedSecrets)) {
      if (/^[A-Z0-9_]{2,48}$/.test(k) && typeof v === 'string') {
        childEnv[k] = v;
      }
    }
  }

  const maskScopedSecrets = (text: string): string => {
    let out = redactSecrets(text);
    if (params.scopedSecrets) {
      for (const v of Object.values(params.scopedSecrets)) {
        if (v && v.length >= 6) out = out.split(v).join('[REDACTED_SCOPED_SECRET]');
      }
    }
    return out;
  };

  const record: ManagedProcessRecord = {
    processId,
    uid: params.uid,
    workspaceId,
    bin,
    args,
    status: 'RUNNING',
    exitCode: null,
    stdout: '',
    stderr: '',
    startedAt: new Date().toISOString(),
  };

  const entry: InternalProcessEntry = {
    record,
    emitter: new EventEmitter(),
    cancelled: false,
  };
  activeProcessMap.set(processId, entry);

  workspaceDb.recordAuditEvent({
    uid: params.uid,
    workspaceId,
    category: 'terminal',
    action: `${bin} ${args.join(' ')}`.slice(0, 200),
    decision: 'started',
    riskTier: 'destructive',
    details: `processId=${processId} timeoutMs=${timeoutMs} network=${params.allowNetwork ? 'restricted' : 'off'}`,
  });

  await infraEventBus.publish({
    domain: 'terminal.process',
    eventType: 'terminal.process.started',
    uid: params.uid,
    workspaceId,
    payload: { processId, bin, args },
  });

  const maxOutputBytes = 64 * 1024;
  const startMs = Date.now();

  return await new Promise<ManagedProcessRecord>((resolve) => {
    let settled = false;
    let timedOut = false;

    let child: ChildProcess;
    try {
      child = spawn(bin, args, {
        cwd: wsRoot,
        env: childEnv,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      entry.child = child;
      record.pid = child.pid;
    } catch (err: any) {
      record.status = 'FAILED';
      record.exitCode = 127;
      record.error = maskScopedSecrets(err?.message || 'Failed to spawn process');
      record.finishedAt = new Date().toISOString();
      record.durationMs = Date.now() - startMs;
      settled = true;
      resolve({ ...record });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
        setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {}
        }, 500);
      } catch {}
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      const cleaned = maskScopedSecrets(chunk.toString('utf-8'));
      if (record.stdout.length < maxOutputBytes) {
        record.stdout += cleaned.slice(0, maxOutputBytes - record.stdout.length);
      }
      params.onStdout?.(cleaned);
      entry.emitter.emit('stdout', cleaned);
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const cleaned = maskScopedSecrets(chunk.toString('utf-8'));
      if (record.stderr.length < maxOutputBytes) {
        record.stderr += cleaned.slice(0, maxOutputBytes - record.stderr.length);
      }
      params.onStderr?.(cleaned);
      entry.emitter.emit('stderr', cleaned);
    });

    const finalize = (code: number | null, errMsg?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      record.exitCode = code;
      record.finishedAt = new Date().toISOString();
      record.durationMs = Math.max(1, Date.now() - startMs);
      if (entry.cancelled) {
        record.status = 'CANCELLED';
      } else if (timedOut) {
        record.status = 'TIMED_OUT';
        record.error = `Process exceeded timeout of ${timeoutMs}ms`;
      } else if (code === 0 && !errMsg) {
        record.status = 'COMPLETED';
      } else {
        record.status = 'FAILED';
        record.error = maskScopedSecrets(errMsg || `Exited with status ${code}`);
      }

      void infraEventBus
        .publish({
          domain: 'terminal.process',
          eventType: 'terminal.process.finished',
          uid: params.uid,
          workspaceId,
          payload: {
            processId,
            bin,
            status: record.status,
            exitCode: record.exitCode,
            durationMs: record.durationMs,
          },
        })
        .catch(() => {});

      resolve({ ...record });
    };

    child.on('error', (err) => finalize(127, err?.message));
    child.on('close', (code) => finalize(code));
  });
}

export function cancelManagedProcess(uid: string, processId: string): boolean {
  const entry = activeProcessMap.get(processId);
  if (!entry || entry.record.uid !== uid || entry.record.status !== 'RUNNING') {
    return false;
  }
  entry.cancelled = true;
  try {
    entry.child?.kill('SIGTERM');
    setTimeout(() => {
      try {
        entry.child?.kill('SIGKILL');
      } catch {}
    }, 350);
  } catch {}
  return true;
}

export function listManagedProcesses(uid: string, limit = 30): ManagedProcessRecord[] {
  return Array.from(activeProcessMap.values())
    .map((e) => ({ ...e.record }))
    .filter((r) => r.uid === uid)
    .slice(-Math.min(100, Math.max(1, limit)))
    .reverse();
}
