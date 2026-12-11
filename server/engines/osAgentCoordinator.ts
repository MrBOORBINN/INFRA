import crypto from 'node:crypto';
import {
  checkOperationPermission,
  PermissionScope,
} from '../permissionService';
import {
  checkAgentTokenBudget,
  estimateTaskTokenCost,
  recordAgentTokenUsage,
} from '../infraUsageService';
import {
  detectWorkspaceProject,
  listWorkspaceFiles,
  listWorkspacePackages,
  readWorkspaceFile,
  runSandboxedJavaScript,
  runWorkspaceDevCommand,
  searchWorkspace,
} from '../executionEngine';
import { compressToolOutput, estimateTokenCount } from './tokenOptimizer';
import { browserOpenUrl, browserSearchWeb, browserSaveResearchToMemory } from './browserEngine';
import { workspaceDb, WorkspaceSessionEntity } from '../core/workspaceSchema';
import { infraEventBus } from '../core/eventBus';
import { redactSecrets } from '../safetyEngine';

export type OsAgentRole =
  | 'ResearchAgent'
  | 'CodingAgent'
  | 'DebuggingAgent'
  | 'BrowserAgent'
  | 'FileManagerAgent'
  | 'ProjectManagerAgent'
  | 'AutomationAgent'
  | 'SecurityAgent';

export interface OsAgentProfile {
  name: OsAgentRole;
  domain: string;
  requiredScopes: PermissionScope[];
  defaultEstimatedCredits: number;
  description: string;
}

export const OS_EIGHT_AGENT_PROFILES: OsAgentProfile[] = [
  {
    name: 'ResearchAgent',
    domain: 'research',
    requiredScopes: ['network_access'],
    defaultEstimatedCredits: 2,
    description: 'Searches documentation, indexes workspace knowledge, and persists structured research findings.',
  },
  {
    name: 'CodingAgent',
    domain: 'coding',
    requiredScopes: ['project_files'],
    defaultEstimatedCredits: 2,
    description: 'Inspects workspace structure, reads symbols, and verifies code changes cleanly.',
  },
  {
    name: 'DebuggingAgent',
    domain: 'debugging',
    requiredScopes: ['project_files', 'project_execution'],
    defaultEstimatedCredits: 2,
    description: 'Diagnoses build/test/runtime errors via isolated sandbox execution and log analysis.',
  },
  {
    name: 'BrowserAgent',
    domain: 'browser',
    requiredScopes: ['browser_access', 'network_access'],
    defaultEstimatedCredits: 2,
    description: 'Executes stateful SSRF-safe web navigation, DOM/form/link extraction, and workspace downloads.',
  },
  {
    name: 'FileManagerAgent',
    domain: 'filesystem',
    requiredScopes: ['project_files'],
    defaultEstimatedCredits: 1,
    description: 'Lists, searches, inspects, and organizes workspace-confined files and version snapshots.',
  },
  {
    name: 'ProjectManagerAgent',
    domain: 'project',
    requiredScopes: ['project_files'],
    defaultEstimatedCredits: 1,
    description: 'Detects project stacks, tracks dependencies, coordinates multi-step plans, and manages checkpoints.',
  },
  {
    name: 'AutomationAgent',
    domain: 'automation',
    requiredScopes: ['background_tasks'],
    defaultEstimatedCredits: 1,
    description: 'Manages conditional/scheduled workflows, pause/resume checkpoints, and background job queues.',
  },
  {
    name: 'SecurityAgent',
    domain: 'security',
    requiredScopes: ['project_files'],
    defaultEstimatedCredits: 1,
    description: 'Audits workspace files for secret leaks, unsafe patterns, permission boundaries, and verification.',
  },
];

export interface OsAgentTaskRequest {
  stepId?: string;
  agent: OsAgentRole;
  action: string;
  input: Record<string, any>;
  dependsOn?: string[];
  approved?: boolean;
  dailyBudgetOverride?: number;
}

export interface OsAgentStepResult {
  stepId: string;
  agent: OsAgentRole;
  action: string;
  status: 'completed' | 'blocked_permission' | 'blocked_budget' | 'failed';
  output?: any;
  summary: string;
  tokensUsed: number;
  creditsSpent: number;
  verified: boolean;
  error?: string;
  durationMs: number;
}

export function getOsAgentProfile(agent: OsAgentRole): OsAgentProfile {
  return OS_EIGHT_AGENT_PROFILES.find((a) => a.name === agent) || OS_EIGHT_AGENT_PROFILES[0];
}

export function buildCompressedSharedContext(entries: Array<{ label: string; text: string }>, maxChars = 2400): {
  digest: string;
  originalTokens: number;
  compressedTokens: number;
} {
  const seen = new Set<string>();
  const uniqueBlocks: string[] = [];
  let rawText = '';

  for (const item of entries) {
    const clean = (item.text || '').trim();
    if (!clean) continue;
    rawText += clean + '\n';
    const hash = crypto.createHash('sha256').update(clean).digest('hex').slice(0, 12);
    if (seen.has(hash)) continue;
    seen.add(hash);
    const compacted = compressToolOutput(item.label, clean, Math.max(300, Math.floor(maxChars / Math.max(1, entries.length))));
    uniqueBlocks.push(`[${item.label}] ${compacted.compressed}`);
  }

  const digest = uniqueBlocks.join('\n').slice(0, maxChars);
  return {
    digest,
    originalTokens: estimateTokenCount(rawText),
    compressedTokens: estimateTokenCount(digest),
  };
}

export async function delegateToOsAgent(params: {
  uid: string;
  workspaceId?: string;
  task: OsAgentTaskRequest;
  sharedContextDigest?: string;
  deductTokens?: boolean;
}): Promise<OsAgentStepResult> {
  const startedAt = Date.now();
  const { uid, workspaceId = 'default', task, sharedContextDigest = '', deductTokens = true } = params;
  const profile = getOsAgentProfile(task.agent);
  const stepId = task.stepId || `step_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;

  // 1. Permission boundary enforcement per agent
  for (const scope of profile.requiredScopes) {
    const perm = checkOperationPermission(uid, scope, {
      workspaceId,
      approved: task.approved,
      relativePath: typeof task.input?.path === 'string' ? task.input.path : undefined,
    });
    if (!perm.allowed) {
      return {
        stepId,
        agent: task.agent,
        action: task.action,
        status: 'blocked_permission',
        summary: perm.reason || `Permission scope "${scope}" blocked for ${task.agent}.`,
        tokensUsed: 0,
        creditsSpent: 0,
        verified: false,
        error: perm.reason,
        durationMs: Date.now() - startedAt,
      };
    }
  }

  // 2. Per-agent & user token budget pre-check
  const est = estimateTaskTokenCost({
    promptChars: JSON.stringify(task.input || {}).length + sharedContextDigest.length,
    estimatedOutputTokens: 250,
    toolsUsed: [task.action],
    stepCount: 1,
  });
  const creditNeed = Math.max(1, Math.min(10, profile.defaultEstimatedCredits));
  const budget = checkAgentTokenBudget(uid, task.agent, creditNeed, {
    customDailyLimit: task.dailyBudgetOverride,
  });
  if (budget.allowed === false) {
    return {
      stepId,
      agent: task.agent,
      action: task.action,
      status: 'blocked_budget',
      summary: budget.reason,
      tokensUsed: 0,
      creditsSpent: 0,
      verified: false,
      error: budget.reason,
      durationMs: Date.now() - startedAt,
    };
  }

  try {
    let output: any = null;
    let summary = '';
    let verified = true;

    switch (task.agent) {
      case 'FileManagerAgent': {
        if (task.action === 'read' && typeof task.input?.path === 'string') {
          output = readWorkspaceFile(uid, workspaceId, task.input.path);
          summary = `Read ${output.path} (${output.size} bytes).`;
        } else if (task.action === 'search' && typeof task.input?.query === 'string') {
          const hits = searchWorkspace(uid, workspaceId, task.input.query, task.input?.mode === 'content' ? 'content' : 'files');
          output = { hits };
          summary = `Found ${hits.length} workspace matches for "${task.input.query}".`;
        } else {
          const files = listWorkspaceFiles(uid, workspaceId);
          output = { filesCount: files.length, files: files.slice(0, 50) };
          summary = `Listed ${files.length} workspace entries.`;
        }
        break;
      }

      case 'ProjectManagerAgent': {
        const info = await detectWorkspaceProject(uid, workspaceId);
        const pkgs = listWorkspacePackages(uid, workspaceId);
        output = { project: info, packages: pkgs };
        summary = `Detected stacks [${info.projectTypes.join(', ') || 'generic'}] with ${pkgs.length} tracked packages.`;
        break;
      }

      case 'BrowserAgent':
      case 'ResearchAgent': {
        if (typeof task.input?.url === 'string') {
          const nav = await browserOpenUrl({
            uid,
            url: task.input.url,
            sessionId: task.input?.sessionId,
            workspaceId,
          });
          if (!nav.ok) {
            throw new Error(nav.error || 'Browser open URL failed.');
          }
          if (task.input?.saveToMemory) {
            browserSaveResearchToMemory({
              uid,
              sessionId: nav.session.sessionId,
              workspaceId,
              summaryNote: typeof task.input?.note === 'string' ? task.input.note : undefined,
            });
          }
          output = {
            sessionId: nav.session.sessionId,
            title: nav.snapshot?.title,
            finalUrl: nav.snapshot?.finalUrl,
            linksCount: nav.snapshot?.links.length || 0,
            textPreview: nav.snapshot?.textPreview.slice(0, 800),
          };
          summary = `Extracted "${nav.snapshot?.title}" (${nav.snapshot?.links.length || 0} links).`;
        } else {
          const query = String(task.input?.query || 'developer documentation');
          const searchRes = await browserSearchWeb(uid, query, 5);
          if (!searchRes.ok) throw new Error(searchRes.error || 'Search failed.');
          output = searchRes;
          summary = `Retrieved ${searchRes.results.length} web results via ${searchRes.provider || 'web'}.`;
        }
        break;
      }

      case 'DebuggingAgent': {
        if (typeof task.input?.code === 'string') {
          const evalRes = await runSandboxedJavaScript(task.input.code, 2000);
          verified = evalRes.success;
          output = evalRes;
          summary = evalRes.success
            ? `Sandbox check passed (${evalRes.logs.length} logs).`
            : `Sandbox error detected: ${evalRes.error || 'execution failed'}.`;
        } else if (typeof task.input?.command === 'string') {
          const cmdRes = await runWorkspaceDevCommand(uid, workspaceId, task.input.command, 15_000);
          verified = cmdRes.success;
          output = cmdRes;
          summary = cmdRes.success
            ? `Command "${cmdRes.bin}" exited 0.`
            : `Command "${cmdRes.bin}" failed with exitCode=${cmdRes.exitCode}.`;
        } else {
          const files = listWorkspaceFiles(uid, workspaceId);
          output = { inspectedFiles: files.length };
          summary = `Scanned ${files.length} files for diagnostics.`;
        }
        break;
      }

      case 'SecurityAgent': {
        const files = listWorkspaceFiles(uid, workspaceId).filter((f) => !f.isDirectory && f.size <= 256 * 1024);
        const findings: Array<{ path: string; issue: string }> = [];
        for (const f of files.slice(0, 40)) {
          try {
            const read = readWorkspaceFile(uid, workspaceId, f.path);
            if (/(?:AIzaSy[a-zA-Z0-9_-]{20,}|sk-[a-zA-Z0-9_-]{20,}|sk-ant-[a-zA-Z0-9_-]{20,})/.test(read.content)) {
              findings.push({ path: f.path, issue: 'Potential plaintext API secret detected' });
            }
            if (/\beval\s*\(/.test(read.content) || /child_process\s*['"]\)\s*\.exec\b/.test(read.content)) {
              findings.push({ path: f.path, issue: 'Dynamic eval/shell pattern flagged' });
            }
          } catch {}
        }
        verified = findings.length === 0;
        output = { filesScanned: Math.min(40, files.length), findings };
        summary =
          findings.length === 0
            ? `Security audit clean across ${Math.min(40, files.length)} files.`
            : `Security audit flagged ${findings.length} potential issue(s).`;
        break;
      }

      case 'CodingAgent':
      case 'AutomationAgent':
      default: {
        const files = listWorkspaceFiles(uid, workspaceId);
        const project = await detectWorkspaceProject(uid, workspaceId);
        output = {
          agent: task.agent,
          action: task.action,
          projectTypes: project.projectTypes,
          filesCount: files.length,
          contextAppliedChars: sharedContextDigest.length,
        };
        summary = `${task.agent} completed "${task.action}" (${files.length} workspace files inspected).`;
        break;
      }
    }

    const totalTokens = est.estimatedInputTokens + 180;
    recordAgentTokenUsage(uid, task.agent, {
      tokensUsed: totalTokens,
      creditsSpent: creditNeed,
      dailyLimit: task.dailyBudgetOverride,
      deductFromUser: deductTokens,
    });

    void infraEventBus
      .publish({
        domain: 'agent.os',
        eventType: 'os_agent.step.completed',
        uid,
        workspaceId,
        payload: { stepId, agent: task.agent, action: task.action, verified, creditsSpent: creditNeed },
      })
      .catch(() => {});

    return {
      stepId,
      agent: task.agent,
      action: task.action,
      status: 'completed',
      output,
      summary: redactSecrets(summary),
      tokensUsed: totalTokens,
      creditsSpent: creditNeed,
      verified,
      durationMs: Date.now() - startedAt,
    };
  } catch (err: any) {
    const errMsg = redactSecrets(err?.message || String(err));
    return {
      stepId,
      agent: task.agent,
      action: task.action,
      status: 'failed',
      summary: `Agent ${task.agent} failed: ${errMsg}`,
      tokensUsed: 0,
      creditsSpent: 0,
      verified: false,
      error: errMsg,
      durationMs: Date.now() - startedAt,
    };
  }
}

export async function executeOsMultiAgentDag(params: {
  uid: string;
  workspaceId?: string;
  goal: string;
  steps: OsAgentTaskRequest[];
  deductTokens?: boolean;
}): Promise<{
  ok: boolean;
  goal: string;
  workspaceId: string;
  wavesExecuted: number;
  results: OsAgentStepResult[];
  sharedContextStats: { originalTokens: number; compressedTokens: number };
}> {
  const { uid, workspaceId = 'default', goal, steps, deductTokens = true } = params;
  const remaining = steps.map((s, idx) => ({
    ...s,
    stepId: s.stepId || `dag_${idx + 1}`,
    dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn : [],
  }));
  const completedIds = new Set<string>();
  const results: OsAgentStepResult[] = [];
  const contextEntries: Array<{ label: string; text: string }> = [{ label: 'goal', text: goal }];
  let wavesExecuted = 0;

  while (remaining.length > 0 && wavesExecuted < 15) {
    const readyIdx: number[] = [];
    for (let i = 0; i < remaining.length; i++) {
      if (remaining[i].dependsOn.every((dep) => completedIds.has(dep))) {
        readyIdx.push(i);
      }
    }
    if (readyIdx.length === 0) break;

    const waveTasks = readyIdx.map((idx) => remaining[idx]);
    // Remove descending to keep indices accurate
    for (let i = readyIdx.length - 1; i >= 0; i--) {
      remaining.splice(readyIdx[i], 1);
    }

    const compressedCtx = buildCompressedSharedContext(contextEntries, 2200);
    const waveResults = await Promise.all(
      waveTasks.map((t) =>
        delegateToOsAgent({
          uid,
          workspaceId,
          task: t,
          sharedContextDigest: compressedCtx.digest,
          deductTokens,
        })
      )
    );

    wavesExecuted += 1;
    for (const r of waveResults) {
      results.push(r);
      completedIds.add(r.stepId);
      contextEntries.push({ label: `${r.agent}:${r.stepId}`, text: r.summary });
    }
  }

  const finalCtx = buildCompressedSharedContext(contextEntries, 2400);
  const allOk = results.length === steps.length && results.every((r) => r.status === 'completed');

  return {
    ok: allOk,
    goal,
    workspaceId,
    wavesExecuted,
    results,
    sharedContextStats: {
      originalTokens: finalCtx.originalTokens,
      compressedTokens: finalCtx.compressedTokens,
    },
  };
}

export function createOrUpdateWorkspaceSession(params: {
  uid: string;
  sessionId?: string;
  workspaceId?: string;
  title?: string;
  activeTool?: string;
  openFiles?: string[];
  browserSessionId?: string;
  sharedContextDigest?: string;
  pendingTaskIds?: string[];
  checkpointData?: Record<string, any>;
  status?: 'active' | 'paused' | 'completed';
}): WorkspaceSessionEntity {
  const safeUid = (params.uid || 'anonymous').trim() || 'anonymous';
  const now = new Date().toISOString();
  const existing = params.sessionId ? workspaceDb.workspaceSessions.get(params.sessionId) : undefined;
  if (existing && existing.uid !== safeUid) {
    throw new Error('Workspace session belongs to another user.');
  }

  const id = existing?.id || params.sessionId || `wss_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const updated: WorkspaceSessionEntity = {
    id,
    uid: safeUid,
    workspaceId: params.workspaceId || existing?.workspaceId || 'default',
    title: params.title || existing?.title || 'INFRA Workspace Session',
    status: params.status || existing?.status || 'active',
    activeTool: params.activeTool ?? existing?.activeTool,
    openFiles: Array.isArray(params.openFiles) ? params.openFiles.slice(0, 40) : existing?.openFiles || [],
    browserSessionId: params.browserSessionId ?? existing?.browserSessionId,
    sharedContextDigest:
      typeof params.sharedContextDigest === 'string'
        ? params.sharedContextDigest.slice(0, 4000)
        : existing?.sharedContextDigest || '',
    pendingTaskIds: Array.isArray(params.pendingTaskIds)
      ? params.pendingTaskIds.slice(0, 30)
      : existing?.pendingTaskIds || [],
    checkpointData:
      params.checkpointData !== undefined
        ? { ...(existing?.checkpointData || {}), ...params.checkpointData }
        : existing?.checkpointData || {},
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  workspaceDb.workspaceSessions.set(id, updated);
  return updated;
}

export function getWorkspaceSession(uid: string, sessionId: string): WorkspaceSessionEntity | null {
  const rec = workspaceDb.workspaceSessions.get(sessionId);
  if (!rec || rec.uid !== uid) return null;
  return rec;
}

export function listWorkspaceSessions(uid: string, workspaceId?: string): WorkspaceSessionEntity[] {
  const all = workspaceId
    ? workspaceDb.listByWorkspace(workspaceDb.workspaceSessions, uid, workspaceId, 100)
    : workspaceDb.listByUser(workspaceDb.workspaceSessions, uid, 100);
  return all.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function pauseWorkspaceSession(uid: string, sessionId: string): WorkspaceSessionEntity | null {
  const rec = getWorkspaceSession(uid, sessionId);
  if (!rec) return null;
  rec.status = 'paused';
  rec.updatedAt = new Date().toISOString();
  workspaceDb.workspaceSessions.set(rec.id, rec);
  return rec;
}

export function resumeWorkspaceSession(uid: string, sessionId: string): WorkspaceSessionEntity | null {
  const rec = getWorkspaceSession(uid, sessionId);
  if (!rec) return null;
  rec.status = 'active';
  rec.updatedAt = new Date().toISOString();
  workspaceDb.workspaceSessions.set(rec.id, rec);
  return rec;
}
