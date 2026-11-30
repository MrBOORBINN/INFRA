import { EventEmitter } from 'node:events';
import {
  AgentRunRecord,
  AgentRunStage,
  AgentRunStageId,
  AgentTask,
  TaskLog,
} from '../src/types';
import {
  detectWorkspaceProject,
  listWorkspaceFiles,
  readWorkspaceFile,
  runWorkspaceDevCommand,
  saveWorkspaceFile,
} from './executionEngine';
import { checkUserPermission, PermissionScope } from './permissionService';
import { executeInfraModel, hasAnyProviderKeyConfigured } from './aiProviders';
import { ProviderPreference } from './infraConfig';
import { redactSecrets } from './safetyEngine';

const STAGE_ORDER: Array<{ id: AgentRunStageId; label: string }> = [
  { id: 'understand', label: 'Understand Goal' },
  { id: 'inspect_project', label: 'Inspect Project' },
  { id: 'plan', label: 'Create Execution Plan' },
  { id: 'read_files', label: 'Read Relevant Files' },
  { id: 'edit_files', label: 'Edit / Create Files' },
  { id: 'install_deps', label: 'Dependencies Check' },
  { id: 'run_checks', label: 'Run Verification Checks' },
  { id: 'report', label: 'Final Report' },
];

interface InternalRunState extends AgentRunRecord {
  abortController: AbortController;
  emitter: EventEmitter;
  pendingApprovalResolver?: (approved: boolean) => void;
}

const runStore = new Map<string, InternalRunState>();

function sanitizeId(raw: string): string {
  return (raw || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || `run_${Date.now()}`;
}

function toPublicRun(run: InternalRunState): AgentRunRecord {
  const {
    abortController: _a,
    emitter: _e,
    pendingApprovalResolver: _p,
    ...rest
  } = run;
  return {
    ...rest,
    stages: rest.stages.map((s) => ({ ...s })),
    logs: [...rest.logs],
    modifiedFiles: [...rest.modifiedFiles],
    executedCommands: [...rest.executedCommands],
  };
}

export function agentRunToAgentTask(run: AgentRunRecord): AgentTask {
  return {
    id: run.id,
    userId: run.userId,
    conversationId: run.workspaceId,
    conversationTitle: 'Autonomous Agent',
    title: run.goal.slice(0, 120),
    status: run.status,
    progress: run.progress,
    startedAt: run.startedAt,
    updatedAt: run.updatedAt,
    logs: run.logs,
    attachedFiles: [],
    generatedArtifacts: run.modifiedFiles.map((f, idx) => ({
      id: `diff_${idx}_${Date.now()}`,
      name: f.path,
      type: 'code',
      content: f.diffPreview || `(+${f.added} / -${f.removed})`,
      previewAvailable: true,
    })),
    pendingPermission: run.pendingPermission,
    error: run.error,
  };
}

function emitEvent(run: InternalRunState, event: Record<string, any>) {
  run.emitter.emit('event', { ...event, runId: run.id, timestamp: new Date().toISOString() });
}

function appendRunLog(
  run: InternalRunState,
  level: TaskLog['level'],
  message: string,
  progress?: number
) {
  const cleanMsg = redactSecrets(message);
  const entry: TaskLog = {
    timestamp: new Date().toISOString(),
    level,
    message: cleanMsg,
  };
  run.logs.push(entry);
  if (typeof progress === 'number') run.progress = progress;
  run.updatedAt = entry.timestamp;
  emitEvent(run, { type: 'log', log: entry, progress: run.progress });
}

function setStageStatus(
  run: InternalRunState,
  stageId: AgentRunStageId,
  status: AgentRunStage['status'],
  summary?: string
) {
  const stage = run.stages.find((s) => s.id === stageId);
  if (!stage) return;
  const now = new Date().toISOString();
  if (status === 'running' && !stage.startedAt) {
    stage.startedAt = now;
  }
  if (status === 'completed' || status === 'failed' || status === 'skipped') {
    stage.completedAt = now;
    if (stage.startedAt) {
      stage.elapsedMs = Math.max(1, new Date(now).getTime() - new Date(stage.startedAt).getTime());
    }
  }
  stage.status = status;
  if (summary) stage.summary = redactSecrets(summary);
  run.currentStage = stageId;
  run.updatedAt = now;
  emitEvent(run, { type: 'stage', stage: { ...stage }, currentStage: stageId, progress: run.progress });
}

async function ensureScopeAccess(
  run: InternalRunState,
  scope: PermissionScope,
  commandLabel: string,
  reason: string,
  relativePath?: string
): Promise<'granted' | 'denied'> {
  if (run.approvedScopes.includes(scope)) {
    return 'granted';
  }
  const check = checkUserPermission(run.userId, scope, {
    relativePath,
    approved: false,
  });
  if (check.allowed) {
    return 'granted';
  }
  if (!check.requiresApproval) {
    appendRunLog(run, 'warn', check.reason || `Scope "${scope}" is denied.`);
    return 'denied';
  }

  run.status = 'waiting_permission';
  run.pendingPermission = {
    action: scope,
    command: commandLabel,
    reason,
  };
  run.updatedAt = new Date().toISOString();
  appendRunLog(run, 'warn', `Paused for user permission (${scope}): ${commandLabel}`);
  emitEvent(run, {
    type: 'permission_required',
    pendingPermission: run.pendingPermission,
    status: run.status,
  });

  const approved = await new Promise<boolean>((resolve) => {
    run.pendingApprovalResolver = resolve;
  });
  run.pendingApprovalResolver = undefined;
  run.pendingPermission = undefined;

  if (!approved || run.abortController.signal.aborted) {
    return 'denied';
  }

  run.approvedScopes.push(scope);
  run.status = 'running';
  run.updatedAt = new Date().toISOString();
  appendRunLog(run, 'info', `User approved scope "${scope}". Resuming agent.`);
  return 'granted';
}

function parsePlannedEdits(rawText: string): Array<{ path: string; content: string }> {
  const out: Array<{ path: string; content: string }> = [];
  const jsonMatch = /```json\s*\n([\s\S]*?)```/i.exec(rawText);
  if (jsonMatch?.[1]) {
    try {
      const parsed = JSON.parse(jsonMatch[1]);
      const edits = Array.isArray(parsed?.edits) ? parsed.edits : Array.isArray(parsed) ? parsed : [];
      for (const e of edits) {
        if (typeof e?.path === 'string' && typeof e?.content === 'string') {
          out.push({ path: e.path.trim(), content: e.content });
        }
      }
    } catch {}
  }
  return out.slice(0, 6);
}

async function runAgentPipeline(
  run: InternalRunState,
  options: { providerPreference?: ProviderPreference; modelMode?: 'atom' | 'volt' }
) {
  const signal = run.abortController.signal;

  try {
    run.status = 'running';

    // Stage 1: Understand
    setStageStatus(run, 'understand', 'running');
    appendRunLog(run, 'info', `Analyzing goal: "${run.goal.slice(0, 140)}"`, 12);
    setStageStatus(run, 'understand', 'completed', `Goal parsed (${run.goal.length} chars)`);
    if (signal.aborted) return;

    // Stage 2: Inspect Project
    setStageStatus(run, 'inspect_project', 'running');
    const files = listWorkspaceFiles(run.userId, run.workspaceId);
    const projectInfo = await detectWorkspaceProject(run.userId, run.workspaceId);
    appendRunLog(
      run,
      'info',
      `Detected ${files.length} workspace entries; project types: ${projectInfo.projectTypes.join(', ') || 'empty/plain'}.`,
      25
    );
    setStageStatus(
      run,
      'inspect_project',
      'completed',
      `${files.length} files, tools checked (${Object.entries(projectInfo.availableTools).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none'})`
    );
    if (signal.aborted) return;

    // Stage 3: Plan
    setStageStatus(run, 'plan', 'running');
    let aiPlanText = '';
    let plannedEdits: Array<{ path: string; content: string }> = [];

    if (hasAnyProviderKeyConfigured(run.userId)) {
      try {
        const res = await executeInfraModel({
          uid: run.userId,
          isTeen: false,
          modelMode: options.modelMode || 'atom',
          providerPreference: options.providerPreference || 'codex',
          allowFallback: true,
          systemInstruction:
            'You are INFRA Workspace Agent. Produce a concise step-by-step plan for the user goal. If file edits in the workspace are directly appropriate, optionally include one ```json block with {"edits":[{"path":"relative/path.ts","content":"..."}]}. Only output valid paths without ".." traversal.',
          prompt: `Workspace (${run.workspaceId}) files:\n${files.slice(0, 40).map((f) => f.path).join('\n') || '(empty workspace)'}\n\nGoal: ${run.goal}`,
          history: [],
          enableNativeTools: false,
          abortSignal: signal,
        });
        aiPlanText = res.reply;
        plannedEdits = parsePlannedEdits(aiPlanText);
        appendRunLog(run, 'info', `Plan generated via ${res.provider} (${res.model}).`, 40);
      } catch (err: any) {
        appendRunLog(run, 'warn', `AI planner unavailable (${redactSecrets(err?.message || 'error')}); continuing with deterministic workspace inspection.`, 40);
      }
    } else {
      appendRunLog(run, 'info', 'No AI model key configured; running deterministic workspace audit plan.', 40);
    }
    setStageStatus(
      run,
      'plan',
      'completed',
      plannedEdits.length > 0 ? `Planned ${plannedEdits.length} file edit(s)` : 'Verification & audit plan prepared'
    );
    if (signal.aborted) return;

    // Stage 4: Read Relevant Files
    setStageStatus(run, 'read_files', 'running');
    const readableFiles = files.filter((f) => !f.isDirectory && f.size < 256_000).slice(0, 3);
    if (readableFiles.length > 0) {
      const readAccess = await ensureScopeAccess(
        run,
        'project_files',
        `Read ${readableFiles.map((f) => f.path).join(', ')}`,
        'Autonomous agent requests read access to inspect relevant project files.',
        readableFiles[0].path
      );
      if (readAccess === 'denied') {
        setStageStatus(run, 'read_files', 'skipped', 'File read access denied by user.');
      } else {
        for (const f of readableFiles) {
          try {
            const loaded = readWorkspaceFile(run.userId, run.workspaceId, f.path);
            appendRunLog(run, 'info', `Read "${f.path}" (${loaded.size} bytes).`);
          } catch {}
        }
        setStageStatus(run, 'read_files', 'completed', `Inspected ${readableFiles.length} file(s)`);
      }
    } else {
      setStageStatus(run, 'read_files', 'skipped', 'No files in workspace to inspect.');
    }
    run.progress = 55;
    if (signal.aborted) return;

    // Stage 5: Edit Files (only if AI produced explicit edits or request involves writing)
    setStageStatus(run, 'edit_files', 'running');
    if (plannedEdits.length > 0) {
      const editAccess = await ensureScopeAccess(
        run,
        'file_modification',
        `Write ${plannedEdits.map((e) => e.path).join(', ')}`,
        'Autonomous agent proposes modifying/creating workspace files with rollback history snapshots.',
        plannedEdits[0].path
      );
      if (editAccess === 'denied') {
        setStageStatus(run, 'edit_files', 'skipped', 'File edit permission denied or skipped.');
      } else {
        for (const edit of plannedEdits) {
          try {
            const saved = saveWorkspaceFile(run.userId, run.workspaceId, edit.path, edit.content);
            const entry = {
              path: saved.path,
              added: saved.diff.added,
              removed: saved.diff.removed,
              diffPreview: saved.diff.preview,
            };
            run.modifiedFiles.push(entry);
            emitEvent(run, { type: 'diff', file: entry });
            appendRunLog(run, 'info', `Saved "${saved.path}" (+${saved.diff.added}/-${saved.diff.removed}).`);
          } catch (err: any) {
            appendRunLog(run, 'warn', `Skipped unsafe edit "${edit.path}": ${err?.message || 'rejected'}`);
          }
        }
        setStageStatus(run, 'edit_files', 'completed', `Applied ${run.modifiedFiles.length} file edit(s)`);
      }
    } else {
      setStageStatus(run, 'edit_files', 'skipped', 'No file modifications required.');
    }
    run.progress = 72;
    if (signal.aborted) return;

    // Stage 6: Dependencies check
    setStageStatus(run, 'install_deps', 'running');
    setStageStatus(
      run,
      'install_deps',
      'skipped',
      projectInfo.manifests.length > 0
        ? `Detected manifests: ${projectInfo.manifests.join(', ')}`
        : 'No package installation requested.'
    );
    run.progress = 82;
    if (signal.aborted) return;

    // Stage 7: Run Checks
    setStageStatus(run, 'run_checks', 'running');
    if (projectInfo.scripts?.test || projectInfo.scripts?.typecheck) {
      const checkCmd = projectInfo.scripts.typecheck ? 'npm run typecheck' : 'npm test';
      const buildAccess = await ensureScopeAccess(
        run,
        'build_tools',
        checkCmd,
        'Autonomous agent wants to run project verification checks inside isolated sandbox.'
      );
      if (buildAccess === 'denied') {
        setStageStatus(run, 'run_checks', 'skipped', 'Build check permission declined.');
      } else {
        const res = await runWorkspaceDevCommand(run.userId, run.workspaceId, checkCmd, 20000);
        run.executedCommands.push({
          command: checkCmd,
          exitCode: res.exitCode,
          output: (res.stdout || res.stderr || res.error || '').slice(0, 2000),
        });
        appendRunLog(run, res.success ? 'info' : 'warn', `Check "${checkCmd}" exited with code ${res.exitCode}.`);
        setStageStatus(run, 'run_checks', res.success ? 'completed' : 'failed', `Exit code ${res.exitCode}`);
      }
    } else {
      setStageStatus(run, 'run_checks', 'skipped', 'No build/test scripts found in workspace.');
    }
    run.progress = 94;
    if (signal.aborted) return;

    // Stage 8: Final Report
    setStageStatus(run, 'report', 'running');
    const reportLines = [
      `Goal: ${run.goal}`,
      `Workspace: ${run.workspaceId} (${files.length} initial files)`,
      `Files modified: ${run.modifiedFiles.length}`,
      `Commands run: ${run.executedCommands.length}`,
      aiPlanText ? `\nPlan Notes:\n${aiPlanText.slice(0, 1500)}` : '',
    ].filter(Boolean);
    run.finalReport = reportLines.join('\n');
    run.progress = 100;
    run.status = 'completed';
    setStageStatus(run, 'report', 'completed', 'Autonomous run finished cleanly');
    appendRunLog(run, 'info', 'Autonomous workspace agent completed.', 100);
    emitEvent(run, { type: 'done', run: toPublicRun(run) });
  } catch (err: any) {
    if (signal.aborted) return;
    run.status = 'failed';
    run.error = redactSecrets(err?.message || 'Agent run failed.');
    appendRunLog(run, 'error', `Agent failed: ${run.error}`);
    emitEvent(run, { type: 'error', message: run.error, run: toPublicRun(run) });
  }
}

export function startAutonomousAgentRun(params: {
  uid: string;
  goal: string;
  workspaceId?: string;
  providerPreference?: ProviderPreference;
  modelMode?: 'atom' | 'volt';
  approvedScopes?: PermissionScope[];
}): AgentRunRecord {
  const id = sanitizeId(`agent_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  const now = new Date().toISOString();

  const run: InternalRunState = {
    id,
    userId: params.uid,
    workspaceId: sanitizeId(params.workspaceId || 'default'),
    goal: (params.goal || '').trim().slice(0, 4000) || 'Inspect workspace',
    status: 'queued',
    currentStage: 'understand',
    progress: 5,
    stages: STAGE_ORDER.map((s) => ({
      id: s.id,
      label: s.label,
      status: 'pending',
    })),
    logs: [
      {
        timestamp: now,
        level: 'info',
        message: 'Queued autonomous workspace agent run.',
      },
    ],
    modifiedFiles: [],
    executedCommands: [],
    approvedScopes: Array.isArray(params.approvedScopes) ? [...params.approvedScopes] : [],
    startedAt: now,
    updatedAt: now,
    abortController: new AbortController(),
    emitter: new EventEmitter(),
  };

  runStore.set(id, run);
  void runAgentPipeline(run, {
    providerPreference: params.providerPreference,
    modelMode: params.modelMode,
  });

  return toPublicRun(run);
}

export function getAutonomousAgentRun(uid: string, runId: string): AgentRunRecord | null {
  const run = runStore.get(runId);
  if (!run || run.userId !== uid) return null;
  return toPublicRun(run);
}

export function listAutonomousAgentRuns(uid: string): AgentRunRecord[] {
  return Array.from(runStore.values())
    .filter((r) => r.userId === uid)
    .map(toPublicRun)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
}

export function approveAutonomousAgentRun(uid: string, runId: string): AgentRunRecord | null {
  const run = runStore.get(runId);
  if (!run || run.userId !== uid) return null;
  if (run.pendingApprovalResolver) {
    run.pendingApprovalResolver(true);
  }
  return toPublicRun(run);
}

export function rejectAutonomousAgentRun(uid: string, runId: string): AgentRunRecord | null {
  const run = runStore.get(runId);
  if (!run || run.userId !== uid) return null;
  if (run.pendingApprovalResolver) {
    run.pendingApprovalResolver(false);
  }
  return toPublicRun(run);
}

export function cancelAutonomousAgentRun(uid: string, runId: string): AgentRunRecord | null {
  const run = runStore.get(runId);
  if (!run || run.userId !== uid) return null;
  run.abortController.abort();
  if (run.pendingApprovalResolver) {
    run.pendingApprovalResolver(false);
  }
  if (run.status === 'running' || run.status === 'queued' || run.status === 'waiting_permission') {
    run.status = 'cancelled';
    run.pendingPermission = undefined;
    appendRunLog(run, 'warn', 'Autonomous agent run cancelled by user.');
    emitEvent(run, { type: 'done', run: toPublicRun(run) });
  }
  return toPublicRun(run);
}

export function subscribeAgentRunEvents(
  uid: string,
  runId: string,
  listener: (event: Record<string, any>) => void
): (() => void) | null {
  const run = runStore.get(runId);
  if (!run || run.userId !== uid) return null;
  run.emitter.on('event', listener);
  return () => {
    run.emitter.off('event', listener);
  };
}
