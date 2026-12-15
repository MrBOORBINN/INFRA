import { EventEmitter } from 'node:events';
import fs from 'node:fs';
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
  resolveSafeWorkspacePath,
  runWorkspaceDevCommand,
  saveWorkspaceFile,
} from './executionEngine';
import { checkUserPermission, PermissionScope } from './permissionService';
import { executeInfraModel, hasAnyProviderKeyConfigured } from './aiProviders';
import { InfraModelMode, ProviderPreference } from './infraConfig';
import { redactSecrets } from './safetyEngine';
import { workspaceDb } from './core/workspaceSchema';
import { analyzeStackTraceInWorkspace, classifyRuntimeError, createMinimalUnifiedDiff } from './engines/debuggerEngine';
import { createPreEditSnapshot } from './engines/gitEngine';
import { validateGodotFilesStatic, validateGodotWorkspaceProject } from './engines/godotEngine';
import { retrieveSemanticProjectContext, syncWorkspaceProjectIndex } from './engines/memoryVaultEngine';
import { checkTypeScriptSyntax, scanProjectArchitecture } from './engines/multiAgentEngine';
import { scanFileContentSecurity } from './engines/securityScannerEngine';
import { compressToolOutput } from './engines/tokenOptimizer';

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
  const matches = rawText.matchAll(/```json\s*\n([\s\S]*?)```/gi);
  for (const m of matches) {
    if (!m[1]) continue;
    try {
      const parsed = JSON.parse(m[1]);
      const edits = Array.isArray(parsed?.edits) ? parsed.edits : Array.isArray(parsed) ? parsed : [];
      for (const e of edits) {
        if (typeof e?.path === 'string' && typeof e?.content === 'string') {
          out.push({ path: e.path.trim(), content: e.content });
        }
      }
    } catch {}
  }
  return out.slice(0, 24);
}

async function runDeterministicVerification(
  run: InternalRunState,
  architecture: Awaited<ReturnType<typeof scanProjectArchitecture>>,
  projectInfo: Awaited<ReturnType<typeof detectWorkspaceProject>>,
  signal: AbortSignal
): Promise<{ passed: boolean; errors: string[]; ran: boolean; summary: string }> {
  const files = listWorkspaceFiles(run.userId, run.workspaceId).filter((f) => !f.isDirectory && f.size < 256 * 1024);
  const loadedCodeFiles: Array<{ relativePath: string; content: string }> = [];

  for (const f of files) {
    if (!/\.(ts|tsx|js|jsx|mjs|cjs|gd|tscn|godot|py|cfg)$/i.test(f.path)) continue;
    try {
      const full = resolveSafeWorkspacePath(run.userId, run.workspaceId, f.path);
      loadedCodeFiles.push({ relativePath: f.path, content: fs.readFileSync(full, 'utf-8') });
    } catch {}
  }

  const collectedErrors: string[] = [];

  // 1. TypeScript/JS AST syntax check
  const tsErrors = checkTypeScriptSyntax(loadedCodeFiles);
  collectedErrors.push(...tsErrors);

  // 2. Security static scan (hardcoded secret / unsafe eval alerts logged)
  for (const lf of loadedCodeFiles) {
    const findings = scanFileContentSecurity(lf.relativePath, lf.content).filter((x) => x.severity === 'critical');
    for (const f of findings) {
      collectedErrors.push(`${lf.relativePath}:${f.line || 1} SecurityError: ${f.message}`);
    }
  }

  // 3. Godot 4 verification if workspace contains project.godot or .gd/.tscn
  if (
    architecture.frameworks.includes('Godot 4') ||
    loadedCodeFiles.some((f) => f.relativePath === 'project.godot' || f.relativePath.endsWith('.gd') || f.relativePath.endsWith('.tscn'))
  ) {
    const hasProjectFile = loadedCodeFiles.some((f) => f.relativePath === 'project.godot');
    if (hasProjectFile) {
      const report = await validateGodotWorkspaceProject(run.userId, run.workspaceId);
      for (const e of report.errors) {
        collectedErrors.push(`${e.file}${e.line ? `:${e.line}` : ''} [${e.code}] ${e.message}`);
      }
      run.executedCommands.push({
        command: report.nativeGodotChecked ? 'godot --headless --quit' : 'godot4-static-validate',
        exitCode: report.ok ? 0 : 1,
        output: report.errors.length ? report.errors.map((e) => e.message).join('\n').slice(0, 2000) : `Checked ${report.checkedFiles} Godot file(s) cleanly.`,
      });
    } else {
      const gdOnly = validateGodotFilesStatic(
        loadedCodeFiles.filter((f) => /\.(gd|tscn)$/i.test(f.relativePath)).map((f) => ({ path: f.relativePath, content: f.content }))
      );
      for (const e of gdOnly.errors) {
        collectedErrors.push(`${e.file}${e.line ? `:${e.line}` : ''} [${e.code}] ${e.message}`);
      }
    }
  }

  // 4. Node.js build/typecheck/test scripts if authorized
  let ranExternalCheck = false;
  if (collectedErrors.length === 0 && (projectInfo.scripts?.typecheck || projectInfo.scripts?.test)) {
    const checkCmd = projectInfo.scripts.typecheck ? 'npm run typecheck' : 'npm test';
    const buildAccess = await ensureScopeAccess(
      run,
      'build_tools',
      checkCmd,
      'Autonomous agent wants to run project verification checks inside isolated sandbox.'
    );
    if (buildAccess === 'granted' && !signal.aborted) {
      ranExternalCheck = true;
      const res = await runWorkspaceDevCommand(run.userId, run.workspaceId, checkCmd, 20_000);
      const output = (res.stdout || res.stderr || res.error || '').slice(0, 2000);
      run.executedCommands.push({
        command: checkCmd,
        exitCode: res.exitCode,
        output,
      });
      if (!res.success) {
        collectedErrors.push(output || `Command "${checkCmd}" failed with exit code ${res.exitCode}`);
      }
    }
  }

  return {
    passed: collectedErrors.length === 0,
    errors: collectedErrors,
    ran: ranExternalCheck || loadedCodeFiles.length > 0,
    summary: collectedErrors.length === 0
      ? `Verified ${loadedCodeFiles.length} file(s) with 0 errors.`
      : `${collectedErrors.length} issue(s) discovered during verification.`,
  };
}

async function runAgentPipeline(
  run: InternalRunState,
  options: { providerPreference?: ProviderPreference; modelMode?: InfraModelMode | string }
) {
  const signal = run.abortController.signal;

  try {
    run.status = 'running';

    // Stage 1: Understand
    setStageStatus(run, 'understand', 'running');
    appendRunLog(run, 'info', `Analyzing goal: "${run.goal.slice(0, 140)}"`, 10);
    setStageStatus(run, 'understand', 'completed', `Goal parsed (${run.goal.length} chars)`);
    if (signal.aborted) return;

    // Stage 2: Inspect Project (Full Architecture Scan + Semantic Index)
    setStageStatus(run, 'inspect_project', 'running');
    const files = listWorkspaceFiles(run.userId, run.workspaceId);
    const projectInfo = await detectWorkspaceProject(run.userId, run.workspaceId);
    const architecture = await scanProjectArchitecture(run.userId, run.workspaceId);
    try {
      await syncWorkspaceProjectIndex({ uid: run.userId, workspaceId: run.workspaceId });
    } catch {}
    const semanticCtx = retrieveSemanticProjectContext({
      uid: run.userId,
      workspaceId: run.workspaceId,
      query: run.goal,
      limit: 8,
    });

    appendRunLog(
      run,
      'info',
      `Scanned ${architecture.fileCount} files (${Object.keys(architecture.languages).join(', ') || 'plain'}); frameworks: ${architecture.frameworks.join(', ') || 'none'}; ${semanticCtx.codeChunks.length} semantic hit(s).`,
      22
    );
    setStageStatus(
      run,
      'inspect_project',
      'completed',
      `${files.length} files, frameworks (${architecture.frameworks.join(', ') || 'none'}), tools (${Object.entries(projectInfo.availableTools).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none'})`
    );
    if (signal.aborted) return;

    // Stage 3: Read Relevant Files BEFORE Planning so Architect/Coder have real code context
    setStageStatus(run, 'read_files', 'running');
    const semanticPaths = semanticCtx.codeChunks.map((c) => c.relativePath);
    const priorityPaths = Array.from(new Set([...architecture.entryPoints, ...semanticPaths]));
    const readableEntries = files
      .filter((f) => !f.isDirectory && f.size < 256_000 && !f.path.startsWith('.git/'))
      .sort((a, b) => {
        const ai = priorityPaths.includes(a.path) ? 0 : 1;
        const bi = priorityPaths.includes(b.path) ? 0 : 1;
        return ai - bi;
      })
      .slice(0, 10);

    const fileContentsDigest: string[] = [];
    if (readableEntries.length > 0) {
      const readAccess = await ensureScopeAccess(
        run,
        'project_files',
        `Read ${readableEntries.map((f) => f.path).slice(0, 5).join(', ')}`,
        'Autonomous agent requests read access to inspect relevant project files.',
        readableEntries[0].path
      );
      if (readAccess === 'denied') {
        setStageStatus(run, 'read_files', 'skipped', 'File read access denied by user.');
      } else {
        for (const f of readableEntries) {
          try {
            const loaded = readWorkspaceFile(run.userId, run.workspaceId, f.path);
            fileContentsDigest.push(`--- ${f.path} (${loaded.size}B) ---\n${loaded.content.slice(0, 2200)}`);
            appendRunLog(run, 'info', `Read "${f.path}" (${loaded.size} bytes).`);
          } catch {}
        }
        setStageStatus(run, 'read_files', 'completed', `Inspected ${readableEntries.length} file(s)`);
      }
    } else {
      setStageStatus(run, 'read_files', 'skipped', 'Empty workspace — ready for greenfield creation.');
    }
    run.progress = 38;
    if (signal.aborted) return;

    // Stage 4: Plan & Multi-File Implementation Proposal (Architect + Coder)
    setStageStatus(run, 'plan', 'running');
    let aiPlanText = '';
    let plannedEdits: Array<{ path: string; content: string }> = [];

    const compressedCodeCtx = compressToolOutput(
      'workspace_context',
      fileContentsDigest.join('\n\n'),
      9000
    ).compressed;

    if (hasAnyProviderKeyConfigured(run.userId)) {
      try {
        const inferredMode: InfraModelMode =
          /\b(blender|bpy|godot|gdscript|\.tscn|3d|mesh|glb)\b/i.test(run.goal) || architecture.frameworks.includes('Godot 4')
            ? 'voxel'
            : 'forge';
        const res = await executeInfraModel({
          uid: run.userId,
          isTeen: false,
          modelMode: options.modelMode || inferredMode,
          providerPreference: options.providerPreference || 'codex',
          allowFallback: true,
          systemInstruction:
            'You are INFRA Senior Engineering Agent (Architect + Coder). Inspect the full project structure and file excerpts, create a concise implementation plan, and output complete production-ready multi-file edits inside ONE ```json block formatted as {"edits":[{"path":"relative/path.ext","content":"full file content"}]}. Never emit placeholders or "..." stubs. Never use Godot 3 syntax for Godot 4 projects.',
          prompt: `Workspace (${run.workspaceId}) Architecture:\nLanguages: ${JSON.stringify(architecture.languages)}\nFrameworks: ${architecture.frameworks.join(', ') || 'none'}\nEntryPoints: ${architecture.entryPoints.join(', ') || 'none'}\nFiles:\n${files.slice(0, 60).map((f) => f.path).join('\n') || '(empty)'}\n\nRelevant File Contents:\n${compressedCodeCtx || '(none)'}\n\nGoal: ${run.goal}`,
          history: [],
          enableNativeTools: false,
          abortSignal: signal,
        });
        aiPlanText = res.reply;
        plannedEdits = parsePlannedEdits(aiPlanText);
        appendRunLog(run, 'info', `Architecture & implementation planned via ${res.provider} (${res.model}): ${plannedEdits.length} edit(s).`, 52);
      } catch (err: any) {
        appendRunLog(run, 'warn', `AI planner unavailable (${redactSecrets(err?.message || 'error')}); continuing with deterministic workspace inspection.`, 52);
      }
    } else {
      appendRunLog(run, 'info', 'No AI model key configured; running deterministic workspace audit plan.', 52);
    }
    setStageStatus(
      run,
      'plan',
      'completed',
      plannedEdits.length > 0 ? `Planned ${plannedEdits.length} file edit(s)` : 'Verification & audit plan prepared'
    );
    if (signal.aborted) return;

    // Stage 5: Edit Files atomically with pre-edit Git snapshot & security guardrails
    setStageStatus(run, 'edit_files', 'running');
    if (plannedEdits.length > 0) {
      const editAccess = await ensureScopeAccess(
        run,
        'file_modification',
        `Write ${plannedEdits.map((e) => e.path).slice(0, 6).join(', ')}`,
        'Autonomous agent proposes modifying/creating workspace files with rollback history snapshots.',
        plannedEdits[0].path
      );
      if (editAccess === 'denied') {
        setStageStatus(run, 'edit_files', 'skipped', 'File edit permission denied or skipped.');
      } else {
        try {
          await createPreEditSnapshot({
            uid: run.userId,
            workspaceId: run.workspaceId,
            reason: `Before autonomous agent edits (${run.id})`,
          });
        } catch {}

        for (const edit of plannedEdits) {
          try {
            const fullPath = resolveSafeWorkspacePath(run.userId, run.workspaceId, edit.path);
            const prevContent = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf-8') : '';
            const criticalFindings = scanFileContentSecurity(edit.path, edit.content).filter(
              (f) => f.category === 'hardcoded_secret' && f.severity === 'critical'
            );
            if (criticalFindings.length > 0) {
              appendRunLog(run, 'warn', `Blocked potential hardcoded secret in "${edit.path}".`);
              continue;
            }
            const saved = saveWorkspaceFile(run.userId, run.workspaceId, edit.path, edit.content);
            const unified = createMinimalUnifiedDiff({
              relativePath: saved.path,
              originalContent: prevContent,
              updatedContent: edit.content,
            });
            const entry = {
              path: saved.path,
              added: saved.diff.added,
              removed: saved.diff.removed,
              diffPreview: unified.unifiedDiff || saved.diff.preview,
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
    run.progress = 80;
    if (signal.aborted) return;

    // Stage 7: Run Verification + Bounded DebuggingAgent Auto-Fix Loop
    setStageStatus(run, 'run_checks', 'running');
    const updatedArch = await scanProjectArchitecture(run.userId, run.workspaceId);
    let checkRes = await runDeterministicVerification(run, updatedArch, projectInfo, signal);

    let fixAttempt = 0;
    while (!checkRes.passed && fixAttempt < 2 && hasAnyProviderKeyConfigured(run.userId) && !signal.aborted) {
      fixAttempt += 1;
      const errBlob = checkRes.errors.join('\n').slice(0, 3500);
      const cls = classifyRuntimeError(errBlob);
      const trace = await analyzeStackTraceInWorkspace({
        uid: run.userId,
        workspaceId: run.workspaceId,
        stackTrace: errBlob,
      }).catch(() => null);
      appendRunLog(
        run,
        'warn',
        `DebuggingAgent pass #${fixAttempt} (${cls.classification}): ${cls.rootCauseHint}`
      );

      try {
        const debugModelRes = await executeInfraModel({
          uid: run.userId,
          isTeen: false,
          modelMode: options.modelMode || 'forge',
          providerPreference: options.providerPreference || 'codex',
          allowFallback: true,
          systemInstruction:
            'You are INFRA DebuggingAgent. Fix ONLY the failing files indicated by the errors/stack trace. Return fixed full file contents inside ONE ```json block: {"edits":[{"path":"relative/path.ext","content":"fixed content"}]}.',
          prompt: `Verification Errors:\n${errBlob}\n\nParsed Snippets:\n${JSON.stringify(trace?.relevantSnippets || []).slice(0, 3500)}\n\nOriginal Goal: ${run.goal}`,
          history: [],
          enableNativeTools: false,
          abortSignal: signal,
        });
        const fixEdits = parsePlannedEdits(debugModelRes.reply);
        if (fixEdits.length === 0) break;
        for (const edit of fixEdits) {
          const saved = saveWorkspaceFile(run.userId, run.workspaceId, edit.path, edit.content);
          run.modifiedFiles.push({
            path: saved.path,
            added: saved.diff.added,
            removed: saved.diff.removed,
            diffPreview: saved.diff.preview,
          });
          appendRunLog(run, 'info', `DebuggingAgent patched "${saved.path}".`);
        }
        checkRes = await runDeterministicVerification(run, updatedArch, projectInfo, signal);
      } catch {
        break;
      }
    }

    if (checkRes.passed) {
      appendRunLog(run, 'info', checkRes.summary);
      setStageStatus(run, 'run_checks', 'completed', checkRes.summary);
    } else {
      appendRunLog(run, 'warn', `${checkRes.summary} ${checkRes.errors[0] || ''}`);
      setStageStatus(run, 'run_checks', 'failed', checkRes.errors[0]?.slice(0, 160) || checkRes.summary);
    }
    run.progress = 94;
    if (signal.aborted) return;

    // Stage 8: Final Report & Persist Task Memory
    setStageStatus(run, 'report', 'running');
    const reportLines = [
      `Goal: ${run.goal}`,
      `Workspace: ${run.workspaceId} (${architecture.fileCount} initial files; frameworks: ${updatedArch.frameworks.join(', ') || 'none'})`,
      `Files modified: ${run.modifiedFiles.length}`,
      `Commands run: ${run.executedCommands.length}`,
      `Verification: ${checkRes.passed ? 'PASSED' : 'FAILED'} (${checkRes.summary})`,
      aiPlanText ? `\nPlan Notes:\n${aiPlanText.slice(0, 1500)}` : '',
    ].filter(Boolean);
    run.finalReport = reportLines.join('\n');
    run.progress = 100;
    run.status = checkRes.passed ? 'completed' : 'failed';
    if (!checkRes.passed) {
      run.error = checkRes.errors[0] || 'Verification failed.';
    }

    workspaceDb.userMemoryEntries.set(`mem_agent_${run.id}`, {
      id: `mem_agent_${run.id}`,
      uid: run.userId,
      domain: 'task_history',
      workspaceId: run.workspaceId,
      title: `Agent Run: ${run.goal.slice(0, 80)}`,
      content: redactSecrets(
        `Status: ${run.status}, Modified: ${run.modifiedFiles.map((f) => f.path).join(', ') || 'none'}, Check: ${checkRes.summary}`
      ),
      tags: ['agent_runner', run.status, ...updatedArch.frameworks],
      relevanceScore: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    setStageStatus(run, 'report', checkRes.passed ? 'completed' : 'failed', checkRes.passed ? 'Autonomous run finished cleanly' : 'Completed with verification errors');
    appendRunLog(run, checkRes.passed ? 'info' : 'warn', `Autonomous workspace agent finished (${run.status}).`, 100);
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
  modelMode?: InfraModelMode | 'atom' | 'volt';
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
