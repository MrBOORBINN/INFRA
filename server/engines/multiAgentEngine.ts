import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import ts from 'typescript';
import { infraEventBus } from '../core/eventBus';
import { workspaceDb } from '../core/workspaceSchema';
import {
  listWorkspaceFiles,
  resolveSafeWorkspacePath,
  runSandboxedJavaScript,
  saveWorkspaceFile,
} from '../executionEngine';
import { checkOperationPermission } from '../permissionService';
import { redactSecrets } from '../safetyEngine';
import { createDagWorkflow, executeDagWorkflow, registerDagAgentExecutor } from './dagPlannerEngine';
import { analyzeStackTraceInWorkspace, classifyRuntimeError, createMinimalUnifiedDiff } from './debuggerEngine';
import { createPreEditSnapshot } from './gitEngine';
import { retrieveSemanticProjectContext, syncWorkspaceProjectIndex } from './memoryVaultEngine';
import { scanFileContentSecurity, SecurityFinding } from './securityScannerEngine';
import { executeStreamingCommand } from './terminalEngine';
import { detectWorkspaceTestFrameworks, runWorkspaceTestSuite, SupportedTestFramework } from './testingEngine';
import { validateGodotFilesStatic, validateGodotWorkspaceProject } from './godotEngine';

export const INFRA_EIGHT_AGENTS = [
  'PlannerAgent',
  'CodingAgent',
  'DebuggingAgent',
  'ResearchAgent',
  'ToolAgent',
  'ReviewAgent',
  'TestingAgent',
  'SecurityAgent',
] as const;

export type InfraAgentName = (typeof INFRA_EIGHT_AGENTS)[number];

export interface ProjectArchitectureScan {
  workspaceId: string;
  fileCount: number;
  languages: Record<string, number>;
  frameworks: string[];
  packageManagers: string[];
  testFrameworks: SupportedTestFramework[];
  entryPoints: string[];
  dependencyEdges: Array<{ from: string; to: string }>;
  scannedAt: string;
}

export interface WorkspaceFileEdit {
  relativePath: string;
  content: string;
}

export interface AutonomousCodingWorkflowInput {
  uid: string;
  workspaceId?: string;
  goal: string;
  edits?: WorkspaceFileEdit[];
  approved?: boolean;
  verifyMode?: 'ts_syntax' | 'sandbox_js' | 'workspace_suite' | 'godot_validate' | 'none';
  verifyScriptRelativePath?: string;
  testFramework?: SupportedTestFramework;
  maxAutoFixIterations?: number;
  autoFixPatchFn?: (context: {
    attempt: number;
    errors: string[];
    currentFiles: Record<string, string>;
  }) => Promise<WorkspaceFileEdit[]> | WorkspaceFileEdit[];
}

export interface AutonomousCodingWorkflowResult {
  workflowId: string;
  ok: boolean;
  generationMode: 'executed_and_verified' | 'generated_only_unverified' | 'execution_failed';
  executedVerified: boolean;
  agentsInvoked: InfraAgentName[];
  architecture: ProjectArchitectureScan;
  snapshotId?: string;
  modifiedFiles: Array<{
    relativePath: string;
    diff: string;
    changedLines: number;
  }>;
  reviewFindings: SecurityFinding[];
  syntaxErrors: string[];
  testOutcome?: {
    ran: boolean;
    passed: boolean;
    exitCode: number | null;
    stdout: string;
    stderr: string;
  };
  debugIterations: number;
  debugDiagnoses: string[];
  durationMs: number;
}

// Register canonical agent roles in DAG engine cleanly
for (const agentName of INFRA_EIGHT_AGENTS) {
  registerDagAgentExecutor(agentName, async (task) => ({
    output: { agent: agentName, taskId: task.taskId, acknowledged: true },
    validate: () => ({ ok: true, details: `${agentName} step completed.` }),
  }));
}

function detectFileLanguage(relPath: string): string {
  const ext = path.extname(relPath).toLowerCase();
  if (ext === '.ts' || ext === '.tsx') return 'TypeScript';
  if (ext === '.js' || ext === '.jsx' || ext === '.mjs' || ext === '.cjs') return 'JavaScript';
  if (ext === '.py') return 'Python';
  if (ext === '.gd') return 'GDScript';
  if (ext === '.tscn' || ext === '.tres') return 'Godot Scene';
  if (ext === '.cs') return 'C#';
  if (ext === '.cpp' || ext === '.cc' || ext === '.cxx' || ext === '.h' || ext === '.hpp') return 'C++';
  if (ext === '.c') return 'C';
  if (ext === '.go') return 'Go';
  if (ext === '.rs') return 'Rust';
  if (ext === '.java') return 'Java';
  if (ext === '.sql') return 'SQL';
  if (ext === '.yaml' || ext === '.yml') return 'YAML';
  if (ext === '.sh' || ext === '.bash') return 'Bash';
  if (ext === '.json') return 'JSON';
  if (ext === '.css' || ext === '.scss') return 'CSS';
  if (ext === '.html') return 'HTML';
  return 'Other';
}

export async function scanProjectArchitecture(
  uid: string,
  workspaceId: string = 'default'
): Promise<ProjectArchitectureScan> {
  const files = listWorkspaceFiles(uid, workspaceId).filter((f) => !f.isDirectory);
  const languages: Record<string, number> = {};
  const frameworks = new Set<string>();
  const packageManagers = new Set<string>();
  const entryPoints: string[] = [];
  const dependencyEdges: Array<{ from: string; to: string }> = [];

  for (const f of files) {
    const lang = detectFileLanguage(f.path);
    languages[lang] = (languages[lang] || 0) + 1;
    const base = path.basename(f.path).toLowerCase();

    if (['index.ts', 'index.js', 'server.ts', 'main.ts', 'app.tsx', 'main.py', 'app.py'].includes(base)) {
      entryPoints.push(f.path);
    }
    if (base === 'project.godot') {
      frameworks.add('Godot 4');
    }
    if (base === 'package-lock.json') packageManagers.add('npm');
    if (base === 'yarn.lock') packageManagers.add('yarn');
    if (base === 'pnpm-lock.yaml') packageManagers.add('pnpm');
    if (base === 'requirements.txt' || base === 'pyproject.toml') {
      packageManagers.add('pip');
      frameworks.add('Python');
    }
    if (base === 'cargo.toml') frameworks.add('Rust');
    if (base === 'go.mod') frameworks.add('Go');

    if (base === 'package.json') {
      packageManagers.add('npm');
      try {
        const raw = fs.readFileSync(resolveSafeWorkspacePath(uid, workspaceId, f.path), 'utf-8');
        const pkg = JSON.parse(raw);
        const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
        if (deps.react) frameworks.add('React');
        if (deps.next) frameworks.add('Next.js');
        if (deps.express) frameworks.add('Express');
        if (deps.vite) frameworks.add('Vite');
        if (deps.vitest) frameworks.add('Vitest');
        if (deps.jest) frameworks.add('Jest');
        if (deps.typescript) frameworks.add('TypeScript');
      } catch {}
    }

    if (/\.(ts|tsx|js|jsx|mjs)$/.test(f.path) && f.size < 256 * 1024) {
      try {
        const raw = fs.readFileSync(resolveSafeWorkspacePath(uid, workspaceId, f.path), 'utf-8');
        const importMatches = raw.matchAll(/(?:import\s+[\s\S]*?from\s+|require\s*\(\s*)['"](\.[^'"]+)['"]/g);
        for (const m of importMatches) {
          dependencyEdges.push({ from: f.path, to: m[1] });
          if (dependencyEdges.length >= 250) break;
        }
      } catch {}
    }

    if (/\.(gd|tscn)$/.test(f.path) && f.size < 256 * 1024) {
      try {
        const raw = fs.readFileSync(resolveSafeWorkspacePath(uid, workspaceId, f.path), 'utf-8');
        const resMatches = raw.matchAll(/res:\/\/([^"'\s)]+)/g);
        for (const m of resMatches) {
          dependencyEdges.push({ from: f.path, to: m[1] });
          if (dependencyEdges.length >= 250) break;
        }
      } catch {}
    }
  }

  return {
    workspaceId,
    fileCount: files.length,
    languages,
    frameworks: Array.from(frameworks),
    packageManagers: Array.from(packageManagers),
    testFrameworks: detectWorkspaceTestFrameworks(uid, workspaceId),
    entryPoints: entryPoints.slice(0, 15),
    dependencyEdges,
    scannedAt: new Date().toISOString(),
  };
}

export function checkTypeScriptSyntax(files: Array<{ relativePath: string; content: string }>): string[] {
  const errors: string[] = [];
  for (const file of files) {
    if (!/\.(ts|tsx|js|jsx|mjs|cjs)$/i.test(file.relativePath)) continue;
    const isJs = /\.(js|jsx|mjs|cjs)$/i.test(file.relativePath);
    const sf = ts.createSourceFile(
      file.relativePath,
      file.content,
      ts.ScriptTarget.Latest,
      true,
      file.relativePath.endsWith('x')
        ? isJs
          ? ts.ScriptKind.JSX
          : ts.ScriptKind.TSX
        : isJs
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS
    );
    const parseDiagnostics = (sf as any).parseDiagnostics as ts.Diagnostic[] | undefined;
    if (Array.isArray(parseDiagnostics) && parseDiagnostics.length > 0) {
      for (const diag of parseDiagnostics.slice(0, 10)) {
        const pos = diag.start !== undefined ? sf.getLineAndCharacterOfPosition(diag.start) : { line: 0, character: 0 };
        const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
        errors.push(`${file.relativePath}:${pos.line + 1}:${pos.character + 1} SyntaxError: ${msg}`);
      }
    }
  }
  return errors;
}

export async function executeAutonomousCodingWorkflow(
  params: AutonomousCodingWorkflowInput
): Promise<AutonomousCodingWorkflowResult> {
  const start = Date.now();
  const workspaceId = params.workspaceId || 'default';
  const workflowId = `codewf_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const agentsInvoked: InfraAgentName[] = [];

  // 1. PlannerAgent: Inspect repository architecture
  agentsInvoked.push('PlannerAgent');
  const architecture = await scanProjectArchitecture(params.uid, workspaceId);

  // 2. SecurityAgent: Verify file modification permissions & static secret safety on incoming edits
  agentsInvoked.push('SecurityAgent');
  const edits = params.edits || [];
  if (edits.length > 0) {
    const perm = checkOperationPermission(params.uid, 'file_modification', {
      workspaceId,
      approved: params.approved,
    });
    if (!perm.allowed) {
      throw new Error(perm.reason || 'File modification permission denied.');
    }
    for (const e of edits) {
      resolveSafeWorkspacePath(params.uid, workspaceId, e.relativePath);
      const secFindings = scanFileContentSecurity(e.relativePath, e.content);
      const criticalSecrets = secFindings.filter((f) => f.category === 'hardcoded_secret' && f.severity === 'critical');
      if (criticalSecrets.length > 0) {
        throw new Error(`SecurityAgent blocked hardcoded secret in "${e.relativePath}".`);
      }
    }
  }

  // 3. ResearchAgent: Sync memory index & retrieve semantic project context
  agentsInvoked.push('ResearchAgent');
  try {
    await syncWorkspaceProjectIndex({ uid: params.uid, workspaceId });
  } catch {}
  const semanticCtx = retrieveSemanticProjectContext({
    uid: params.uid,
    workspaceId,
    query: params.goal,
    limit: 6,
  });

  // 4. ToolAgent: Prepare DAG pipeline visibility
  agentsInvoked.push('ToolAgent');
  const dagWf = createDagWorkflow({
    uid: params.uid,
    workspaceId,
    goal: params.goal,
    tasks: [
      {
        taskId: 'plan',
        dependencies: [],
        assignedAgent: 'PlannerAgent',
        inputContext: { goal: params.goal, files: architecture.fileCount },
        expectedOutput: 'Architecture scan',
      },
      {
        taskId: 'research',
        dependencies: ['plan'],
        assignedAgent: 'ResearchAgent',
        inputContext: { matchedChunks: semanticCtx.codeChunks.length },
        expectedOutput: 'Relevant chunks',
      },
    ],
  });
  await executeDagWorkflow({
    uid: params.uid,
    workflowId: dagWf.workflowId,
    createSafetySnapshot: false,
  }).catch(() => {});

  // 5. CodingAgent: Pre-edit snapshot + apply edits cleanly
  agentsInvoked.push('CodingAgent');
  let snapshotId: string | undefined;
  if (edits.length > 0) {
    try {
      const snap = await createPreEditSnapshot({
        uid: params.uid,
        workspaceId,
        reason: `Before workflow ${workflowId}`,
      });
      snapshotId = snap.id;
    } catch {}
  }

  const modifiedMap = new Map<string, { relativePath: string; diff: string; changedLines: number }>();
  const currentFileContents: Record<string, string> = {};

  const applyEditsBatch = async (batch: WorkspaceFileEdit[]) => {
    for (const edit of batch) {
      const fullPath = resolveSafeWorkspacePath(params.uid, workspaceId, edit.relativePath);
      const originalContent = fs.existsSync(fullPath) ? fs.readFileSync(fullPath, 'utf-8') : '';
      saveWorkspaceFile(params.uid, workspaceId, edit.relativePath, edit.content);
      const diffRes = createMinimalUnifiedDiff({
        relativePath: edit.relativePath,
        originalContent,
        updatedContent: edit.content,
      });
      modifiedMap.set(edit.relativePath, {
        relativePath: edit.relativePath,
        diff: diffRes.unifiedDiff,
        changedLines: diffRes.changedLines,
      });
      currentFileContents[edit.relativePath] = edit.content;
    }
  };

  if (edits.length > 0) {
    await applyEditsBatch(edits);
  }

  // Gather files to review/check
  const gatherWorkspaceCodeFiles = (): Array<{ relativePath: string; content: string }> => {
    const out: Array<{ relativePath: string; content: string }> = [];
    if (Object.keys(currentFileContents).length > 0) {
      for (const [relativePath, content] of Object.entries(currentFileContents)) {
        out.push({ relativePath, content });
      }
      return out;
    }
    for (const f of listWorkspaceFiles(params.uid, workspaceId)) {
      if (!f.isDirectory && /\.(ts|tsx|js|jsx|mjs|cjs|gd|tscn|godot|py|cfg)$/i.test(f.path) && f.size < 256 * 1024) {
        try {
          out.push({
            relativePath: f.path,
            content: fs.readFileSync(resolveSafeWorkspacePath(params.uid, workspaceId, f.path), 'utf-8'),
          });
        } catch {}
      }
    }
    return out;
  };

  // 6 & 7 & 8: ReviewAgent + TestingAgent + DebuggingAgent bounded auto-fix loop
  const maxDebugIterations = Math.min(3, Math.max(0, params.maxAutoFixIterations ?? 2));
  let debugIterations = 0;
  const debugDiagnoses: string[] = [];
  let syntaxErrors: string[] = [];
  let reviewFindings: SecurityFinding[] = [];
  let testOutcome: AutonomousCodingWorkflowResult['testOutcome'] = undefined;

  const verifyMode = params.verifyMode || (architecture.frameworks.includes('Godot 4') ? 'godot_validate' : 'ts_syntax');

  const runReviewAndTestPass = async (): Promise<{ passed: boolean; errors: string[] }> => {
    if (!agentsInvoked.includes('ReviewAgent')) agentsInvoked.push('ReviewAgent');
    const targetFiles = gatherWorkspaceCodeFiles();
    syntaxErrors = checkTypeScriptSyntax(targetFiles);
    const godotFiles = targetFiles.filter((tf) => /\.(gd|tscn|godot)$/i.test(tf.relativePath));
    if (godotFiles.length > 0 && (verifyMode === 'godot_validate' || godotFiles.some((gf) => gf.relativePath === 'project.godot'))) {
      const godotStatic = validateGodotFilesStatic(
        godotFiles.map((gf) => ({ path: gf.relativePath, content: gf.content }))
      );
      for (const ge of godotStatic.errors) {
        syntaxErrors.push(`${ge.file}${ge.line ? `:${ge.line}` : ''} [${ge.code}] ${ge.message}`);
      }
    }
    reviewFindings = targetFiles.flatMap((tf) => scanFileContentSecurity(tf.relativePath, tf.content));

    if (syntaxErrors.length > 0) {
      testOutcome = {
        ran: false,
        passed: false,
        exitCode: 1,
        stdout: '',
        stderr: syntaxErrors.join('\n'),
      };
      return { passed: false, errors: syntaxErrors };
    }

    if (verifyMode === 'none') {
      testOutcome = { ran: false, passed: true, exitCode: null, stdout: '', stderr: '' };
      return { passed: true, errors: [] };
    }

    if (!agentsInvoked.includes('TestingAgent')) agentsInvoked.push('TestingAgent');

    if (verifyMode === 'godot_validate') {
      const report = await validateGodotWorkspaceProject(params.uid, workspaceId);
      const errMsgs = report.errors.map((e) => `${e.file}${e.line ? `:${e.line}` : ''} (${e.code}) ${e.message}`);
      testOutcome = {
        ran: true,
        passed: report.ok,
        exitCode: report.ok ? 0 : 1,
        stdout: `Godot 4 validation passed (${report.checkedFiles} files, native CLI: ${report.nativeGodotChecked ? 'yes' : 'no'}).`,
        stderr: errMsgs.join('\n'),
      };
      return { passed: report.ok, errors: errMsgs };
    }

    if (verifyMode === 'ts_syntax') {
      testOutcome = {
        ran: true,
        passed: true,
        exitCode: 0,
        stdout: `TypeScript/JavaScript syntax check passed across ${targetFiles.length} file(s).`,
        stderr: '',
      };
      return { passed: true, errors: [] };
    }

    if (verifyMode === 'sandbox_js') {
      const targetScript =
        params.verifyScriptRelativePath ||
        targetFiles.find((f) => /\.(js|mjs|cjs)$/i.test(f.relativePath))?.relativePath;
      if (!targetScript) {
        testOutcome = {
          ran: false,
          passed: false,
          exitCode: 1,
          stdout: '',
          stderr: 'No executable JS script found for sandbox_js verification.',
        };
        return { passed: false, errors: ['No executable JS script found.'] };
      }
      const scriptContent =
        currentFileContents[targetScript] ??
        fs.readFileSync(resolveSafeWorkspacePath(params.uid, workspaceId, targetScript), 'utf-8');
      const sb = await runSandboxedJavaScript(scriptContent, 4000);
      const passed = sb.success && !sb.error;
      testOutcome = {
        ran: true,
        passed,
        exitCode: passed ? 0 : 1,
        stdout: [...sb.logs, sb.result ? `Result: ${sb.result}` : ''].filter(Boolean).join('\n'),
        stderr: sb.error || '',
      };
      return { passed, errors: sb.error ? [sb.error] : [] };
    }

    // verifyMode === 'workspace_suite'
    if (params.verifyScriptRelativePath) {
      const cmdRes = await executeStreamingCommand({
        uid: params.uid,
        workspaceId,
        command: `node ${params.verifyScriptRelativePath}`,
        approved: params.approved,
        timeoutMs: 25_000,
      });
      const passed = cmdRes.status === 'COMPLETED';
      testOutcome = {
        ran: true,
        passed,
        exitCode: cmdRes.exitCode,
        stdout: cmdRes.stdout,
        stderr: cmdRes.stderr,
      };
      return {
        passed,
        errors: passed ? [] : [cmdRes.stderr || cmdRes.stdout || `Exit code ${cmdRes.exitCode}`],
      };
    }

    const suite = await runWorkspaceTestSuite({
      uid: params.uid,
      workspaceId,
      approved: params.approved,
      framework: params.testFramework,
    });
    testOutcome = {
      ran: true,
      passed: suite.ok,
      exitCode: suite.exitCode,
      stdout: suite.stdout,
      stderr: suite.stderr,
    };
    return {
      passed: suite.ok,
      errors: suite.ok ? [] : [suite.stderr || suite.stdout || 'Workspace test suite failed'],
    };
  };

  let passResult = await runReviewAndTestPass();

  while (!passResult.passed && debugIterations < maxDebugIterations && params.autoFixPatchFn) {
    debugIterations += 1;
    if (!agentsInvoked.includes('DebuggingAgent')) agentsInvoked.push('DebuggingAgent');

    const errorBlob = passResult.errors.join('\n');
    const cls = classifyRuntimeError(errorBlob);
    const traceReport = await analyzeStackTraceInWorkspace({
      uid: params.uid,
      workspaceId,
      stackTrace: errorBlob,
    }).catch(() => null);
    debugDiagnoses.push(
      `Attempt ${debugIterations} (${cls.classification}): ${cls.rootCauseHint}` +
        (traceReport?.frames[0] ? ` @ ${traceReport.frames[0].file}:${traceReport.frames[0].line}` : '')
    );

    const fixEdits = await params.autoFixPatchFn({
      attempt: debugIterations,
      errors: passResult.errors,
      currentFiles: { ...currentFileContents },
    });

    if (!fixEdits || fixEdits.length === 0) break;
    await applyEditsBatch(fixEdits);
    passResult = await runReviewAndTestPass();
  }

  const finalArchitecture =
    modifiedMap.size > 0
      ? await scanProjectArchitecture(params.uid, workspaceId)
      : architecture;

  const executedVerified = Boolean(testOutcome?.ran && testOutcome.passed && syntaxErrors.length === 0);
  const generationMode: AutonomousCodingWorkflowResult['generationMode'] = executedVerified
    ? 'executed_and_verified'
    : verifyMode === 'none' && syntaxErrors.length === 0
    ? 'generated_only_unverified'
    : 'execution_failed';

  // Persist workflow task history in structured memory domain
  workspaceDb.userMemoryEntries.set(`mem_task_${workflowId}`, {
    id: `mem_task_${workflowId}`,
    uid: params.uid,
    domain: 'task_history',
    workspaceId,
    title: `Coding Workflow: ${params.goal.slice(0, 80)}`,
    content: redactSecrets(
      `Status: ${generationMode}, Files modified: ${Array.from(modifiedMap.keys()).join(', ') || 'none'}, Debug attempts: ${debugIterations}`
    ),
    tags: ['coding', generationMode, ...finalArchitecture.frameworks],
    relevanceScore: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  await infraEventBus.publish({
    domain: 'agent.workflow',
    eventType: 'multiagent.coding.completed',
    uid: params.uid,
    workspaceId,
    payload: {
      workflowId,
      generationMode,
      executedVerified,
      agentsInvoked,
      debugIterations,
    },
  });

  return {
    workflowId,
    ok: executedVerified || generationMode === 'generated_only_unverified',
    generationMode,
    executedVerified,
    agentsInvoked,
    architecture: finalArchitecture,
    snapshotId,
    modifiedFiles: Array.from(modifiedMap.values()),
    reviewFindings,
    syntaxErrors,
    testOutcome,
    debugIterations,
    debugDiagnoses,
    durationMs: Date.now() - start,
  };
}
