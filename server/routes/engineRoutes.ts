import express from 'express';
import { infraEventBus } from '../core/eventBus';
import { workspaceDb } from '../core/workspaceSchema';
import { buildInfraOpenApiSpec, validateRequiredStringFields } from '../engines/apiEngine';
import { createWorkspaceBackup, pruneBackupsForUser, restoreWorkspaceBackup, verifyWorkspaceBackup } from '../engines/backupEngine';
import { generateSafeMigrationPlan, introspectWorkspaceDatabase } from '../engines/databaseIntelligenceEngine';
import { analyzeStackTraceInWorkspace, createMinimalUnifiedDiff } from '../engines/debuggerEngine';
import { createDagWorkflow, executeDagWorkflow, getDagWorkflow, listDagWorkflows } from '../engines/dagPlannerEngine';
import {
  analyzeCommitHistory,
  commitWorkspaceChanges,
  createPreEditSnapshot,
  detectMergeConflicts,
  listBranches,
  rollbackToSnapshot,
  switchOrCreateBranch,
  validateUnifiedPatch,
} from '../engines/gitEngine';
import { generateLeastPrivilegeIacArtifacts } from '../engines/iacEngine';
import { runCrossEngineIntegrationCheck } from '../engines/integrationValidator';
import { persistentJobQueue } from '../engines/jobEngine';
import { generateProjectKnowledgeGraph } from '../engines/knowledgeEngine';
import {
  pruneProjectMemory,
  retrieveSemanticProjectContext,
  syncWorkspaceProjectIndex,
  upsertProjectMemoryRecord,
} from '../engines/memoryVaultEngine';
import { observabilityEngine } from '../engines/observabilityEngine';
import { runWorkspaceSecurityScan } from '../engines/securityScannerEngine';
import { cancelManagedProcess, executeStreamingCommand, listManagedProcesses } from '../engines/terminalEngine';
import { runWorkspaceTestSuite, synthesizeUnitTestsForFile } from '../engines/testingEngine';
import { toolRuntimeEngine } from '../engines/toolRuntimeEngine';
import {
  connectMcpServer,
  disconnectMcpServer,
  invokeMcpTool,
  listDiscoveredMcpToolsForUser,
  listUserMcpServers,
  pingMcpServer,
} from '../engines/mcpEngine';
import {
  authorizePlugin,
  disconnectPlugin,
  discoverPlugins,
  executeUniversalPlugin,
  initializePlugin,
  installPlugin,
  monitorPlugins,
  refreshIntegrationToken,
  testPluginConnection,
} from '../engines/pluginManager';
import {
  executeAutonomousCodingWorkflow,
  scanProjectArchitecture,
} from '../engines/multiAgentEngine';
import { getTokenOptimizerMetrics } from '../engines/tokenOptimizer';
import {
  CANONICAL_MEMORY_DOMAINS,
  deleteUserMemoryDomainEntry,
  infraCore,
  listUserMemoryByDomain,
  MemoryDomainType,
  saveUserMemoryDomainEntry,
} from '../infraCore';
import {
  estimateTaskTokenCost,
  getAdminUsageOverview,
  getAgentTokenUsageSummary,
  getContinuousRefillState,
  getInfraUsageSummary,
  getUserRefillHistory,
  getUserTokenTransactions,
} from '../infraUsageService';
import {
  batchSaveWorkspaceFiles,
  deleteWorkspaceEntry,
  inspectWorkspaceBuildErrors,
  renameWorkspaceEntry,
} from '../executionEngine';
import {
  detectAvailablePackageManagers,
  detectDependencyConflicts,
  executeManagedPackageOperation,
  inspectPackageVersion,
  inspectWorkspaceLockfiles,
  searchPackageRegistry,
} from '../engines/packageManagerEngine';
import {
  browserDownloadToWorkspace,
  browserGoBack,
  browserNavigateLink,
  browserOpenUrl,
  browserSaveResearchToMemory,
  browserSearchWeb,
  browserSubmitForm,
  closeBrowserSession,
  detectHeadlessBrowserRuntime,
  listUserBrowserSessions,
} from '../engines/browserEngine';
import {
  createOrUpdateWorkspaceSession,
  delegateToOsAgent,
  executeOsMultiAgentDag,
  getWorkspaceSession,
  listWorkspaceSessions,
  OS_EIGHT_AGENT_PROFILES,
  pauseWorkspaceSession,
  resumeWorkspaceSession,
} from '../engines/osAgentCoordinator';
import {
  createAutomationWorkflow,
  deleteAutomationWorkflow,
  enqueueAutomationWorkflowJob,
  getAutomationWorkflow,
  listAutomationLogs,
  listAutomationWorkflows,
  pauseAutomationWorkflow,
  resumeAutomationWorkflow,
  runAutomationWorkflowOnce,
  tickDueScheduledAutomations,
} from '../engines/automationEngine';
import {
  applyOsTemplateToWorkspace,
  getOsTemplate,
  listOsTemplates,
} from '../engines/osTemplatesEngine';
import {
  buildGodotProjectFiles,
  exportGodotProjectZip,
  GodotGenre,
  inspectGodotWorkspaceProject,
  repairGodotSceneReferences,
  scaffoldGodotProjectToWorkspace,
  updateGodotProjectConfig,
  validateGodotWorkspaceProject,
} from '../engines/godotEngine';
import {
  BlenderTaskMode,
  detectBlenderBinary,
  executeBlenderTask,
  inspectBlenderProject,
} from '../engines/blenderEngine';
import {
  commitGitHubFiles,
  createGitHubBranch,
  createGitHubPullRequest,
  inspectGitHubFailedRunLogs,
  inspectGitHubRepository,
  listGitHubBranches,
  listGitHubWorkflowRuns,
  readGitHubFile,
  searchGitHubCode,
} from '../engines/gitHubApiEngine';
import { getProviderAvailability } from '../aiProviders';
import { VerifiedFirebaseUser } from '../firebaseAdmin';
import { checkRateLimit, isVerifiedOwner } from '../httpSecurity';
import {
  CANONICAL_LEVEL_SCOPES,
  checkOperationPermission,
  createSensitiveConfirmationToken,
  getPermissionAuditLog,
  getUserAuthorizationHistory,
  grantTemporaryPermission,
  PermissionScope,
  verifyAndConsumeConfirmationToken,
} from '../permissionService';
import { getWorkspaceResourceBudget } from '../quotaManager';
import { redactSecrets } from '../safetyEngine';

export interface EngineRouteDeps {
  requireAuth: (req: express.Request, res: express.Response) => Promise<VerifiedFirebaseUser | null>;
  requireVerifiedAccount: (user: VerifiedFirebaseUser, res: express.Response) => boolean;
  largeBodyParser: express.RequestHandler;
}

export function registerEngineJobHandlers(): void {
  persistentJobQueue.registerHandler('workspace_reindex', async (job) => {
    return await syncWorkspaceProjectIndex({
      uid: job.uid,
      workspaceId: job.workspaceId,
      forceReindex: Boolean(job.payload?.forceReindex),
    });
  });

  persistentJobQueue.registerHandler('security_scan', async (job) => {
    return await runWorkspaceSecurityScan({
      uid: job.uid,
      workspaceId: job.workspaceId,
    });
  });

  persistentJobQueue.registerHandler('workspace_backup', async (job) => {
    return await createWorkspaceBackup({
      uid: job.uid,
      workspaceId: job.workspaceId,
    });
  });

  persistentJobQueue.recoverInterruptedJobs();
}

export function registerEngineRoutes(app: express.Express, deps: EngineRouteDeps): void {
  registerEngineJobHandlers();

  const { requireAuth, requireVerifiedAccount, largeBodyParser } = deps;

  const enforceOpPerm = (
    uid: string,
    scope: PermissionScope,
    res: express.Response,
    opts?: { workspaceId?: string; relativePath?: string; approved?: boolean }
  ): boolean => {
    const check = checkOperationPermission(uid, scope, opts);
    if (check.allowed) return true;
    if (check.requiresApproval) {
      res.status(409).json({
        success: false,
        requiresApproval: true,
        scope,
        riskTier: check.riskTier,
        code: 'APPROVAL_REQUIRED',
        error: check.reason || `Approval required for "${scope}".`,
      });
      return false;
    }
    res.status(403).json({
      success: false,
      scope,
      riskTier: check.riskTier,
      code: 'PERMISSION_DENIED',
      error: check.reason || `Permission "${scope}" denied.`,
    });
    return false;
  };

  // Engine 12: OpenAPI 3.1 Specification
  app.get('/api/v1/engine/openapi.json', (req, res) => {
    const host = req.get('host');
    const origin = host ? `${req.protocol}://${host}` : undefined;
    res.json(buildInfraOpenApiSpec(origin));
  });

  // Engine 15 & Core EventBus Observability
  app.get('/api/v1/engine/observability/metrics', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : 'default';
    res.json({
      success: true,
      metrics: observabilityEngine.getMetricsSnapshot(),
      schema: workspaceDb.getDiagnostics(),
      workspaceBudget: getWorkspaceResourceBudget(authUser.uid, workspaceId),
    });
  });

  app.get('/api/v1/engine/observability/traces', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({
      success: true,
      traces: observabilityEngine.getRecentTraces(authUser.uid, 50),
      events: infraEventBus.getRecentEvents(authUser.uid, 50),
      deadLetters: infraEventBus.getDeadLetters(authUser.uid),
    });
  });

  // Engine 14 Extended Permission TTL & Audit Log
  app.post('/api/v1/engine/permissions/grant-ttl', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['scope'], res)) return;
    const grant = grantTemporaryPermission({
      uid: authUser.uid,
      scope: req.body.scope as PermissionScope,
      ttlMs: typeof req.body.ttlMs === 'number' ? req.body.ttlMs : undefined,
      workspaceId: typeof req.body.workspaceId === 'string' ? req.body.workspaceId : undefined,
    });
    res.json({ success: true, grant });
  });

  app.get('/api/v1/engine/permissions/audit', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({ success: true, entries: getPermissionAuditLog(authUser.uid, 50) });
  });

  // Engine 01: Persistent Project Memory & Vector Context Vault
  app.post('/api/v1/engine/memory/sync', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'project_files', res, { workspaceId, approved: true })) return;
    const out = await observabilityEngine.measureOperation(
      { operation: 'memory.sync', uid: authUser.uid, workspaceId },
      () => syncWorkspaceProjectIndex({ uid: authUser.uid, workspaceId, forceReindex: Boolean(req.body?.forceReindex) })
    );
    res.json({ success: true, ...out });
  });

  app.post('/api/v1/engine/memory/search', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    const query = typeof req.body?.query === 'string' ? req.body.query : '';
    const limit = typeof req.body?.limit === 'number' ? req.body.limit : 8;
    const results = retrieveSemanticProjectContext({ uid: authUser.uid, workspaceId, query, limit });
    res.json({ success: true, ...results });
  });

  app.post('/api/v1/engine/memory/record', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['title', 'content'], res)) return;
    const out = upsertProjectMemoryRecord({
      uid: authUser.uid,
      workspaceId: typeof req.body.workspaceId === 'string' ? req.body.workspaceId : 'default',
      scope: req.body.scope || 'project',
      title: req.body.title,
      content: req.body.content,
      tags: Array.isArray(req.body.tags) ? req.body.tags : [],
      ttlDays: typeof req.body.ttlDays === 'number' ? req.body.ttlDays : undefined,
    });
    res.json({ success: true, ...out });
  });

  app.post('/api/v1/engine/memory/prune', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    const out = pruneProjectMemory({ uid: authUser.uid, workspaceId, maxRecords: req.body?.maxRecords });
    res.json({ success: true, ...out });
  });

  // Engine 11: Git Intelligence
  app.post('/api/v1/engine/git/snapshot', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'git_operations', res, { workspaceId, approved: req.body?.approved === true })) return;
    const snapshot = await createPreEditSnapshot({
      uid: authUser.uid,
      workspaceId,
      reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined,
    });
    res.json({ success: true, snapshot });
  });

  app.get('/api/v1/engine/git/branches', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : 'default';
    res.json({ success: true, ...(await listBranches(authUser.uid, workspaceId)) });
  });

  app.post('/api/v1/engine/git/branch', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['branchName'], res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'git_operations', res, { workspaceId, approved: req.body?.approved === true })) return;
    try {
      const out = await switchOrCreateBranch({
        uid: authUser.uid,
        workspaceId,
        branchName: req.body.branchName,
        create: Boolean(req.body.create),
      });
      res.status(out.ok ? 200 : 400).json({ success: out.ok, ...out });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Branch operation failed.') });
    }
  });

  app.post('/api/v1/engine/git/commit', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'git_operations', res, { workspaceId, approved: req.body?.approved === true })) return;
    const out = await commitWorkspaceChanges({
      uid: authUser.uid,
      workspaceId,
      message: typeof req.body?.message === 'string' ? req.body.message : 'INFRA VOLT commit',
    });
    res.status(out.ok ? 200 : 400).json({ success: out.ok, ...out });
  });

  app.post('/api/v1/engine/git/patch/validate', largeBodyParser, async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['patchText'], res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    const out = await validateUnifiedPatch({ uid: authUser.uid, workspaceId, patchText: req.body.patchText });
    res.json({ success: true, ...out });
  });

  app.get('/api/v1/engine/git/conflicts', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : 'default';
    res.json({ success: true, ...(await detectMergeConflicts(authUser.uid, workspaceId)) });
  });

  app.get('/api/v1/engine/git/history', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : 'default';
    res.json({ success: true, ...(await analyzeCommitHistory(authUser.uid, workspaceId)) });
  });

  app.post('/api/v1/engine/git/rollback', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['snapshotId'], res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'git_operations', res, { workspaceId, approved: req.body?.approved === true })) return;
    const out = await rollbackToSnapshot({ uid: authUser.uid, workspaceId, snapshotId: req.body.snapshotId });
    res.status(out.ok ? 200 : 400).json({ success: out.ok, ...out });
  });

  // Engine 02: Secure Streaming Terminal Execution
  app.post('/api/v1/engine/terminal/execute', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!checkRateLimit(`term:${authUser.uid}`, 40, 60_000)) {
      return res.status(429).json({ error: 'Too many terminal execution requests.' });
    }
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'terminal_access', res, { workspaceId, approved: req.body?.approved === true })) return;
    try {
      const proc = await observabilityEngine.measureOperation(
        { operation: 'terminal.execute', uid: authUser.uid, workspaceId },
        () =>
          executeStreamingCommand({
            uid: authUser.uid,
            workspaceId,
            command: typeof req.body?.command === 'string' ? req.body.command : undefined,
            bin: typeof req.body?.bin === 'string' ? req.body.bin : undefined,
            args: Array.isArray(req.body?.args) ? req.body.args : undefined,
            timeoutMs: typeof req.body?.timeoutMs === 'number' ? req.body.timeoutMs : undefined,
            approved: Boolean(req.body?.approved),
            allowNetwork: Boolean(req.body?.allowNetwork),
          })
      );
      res.status(proc.status === 'COMPLETED' ? 200 : 400).json({ success: proc.status === 'COMPLETED', process: proc });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Command failed policy.') });
    }
  });

  app.post('/api/v1/engine/terminal/:processId/cancel', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const cancelled = cancelManagedProcess(authUser.uid, req.params.processId);
    res.json({ success: cancelled, cancelled });
  });

  app.get('/api/v1/engine/terminal/processes', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({ success: true, processes: listManagedProcesses(authUser.uid) });
  });

  // Engine 16: Persistent Background Job Queue
  app.get('/api/v1/engine/jobs', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : undefined;
    res.json({ success: true, jobs: persistentJobQueue.listJobs(authUser.uid, workspaceId), stats: persistentJobQueue.getStats() });
  });

  app.post('/api/v1/engine/jobs', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['jobType'], res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'background_tasks', res, { workspaceId, approved: req.body?.approved === true })) return;
    try {
      const enqueued = persistentJobQueue.enqueue({
        uid: authUser.uid,
        workspaceId,
        jobType: req.body.jobType,
        payload: req.body.payload || {},
        priority: req.body.priority,
        maxAttempts: req.body.maxAttempts,
        idempotencyKey: req.body.idempotencyKey,
      });
      res.json({ success: true, ...enqueued });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Failed to enqueue job.') });
    }
  });

  app.post('/api/v1/engine/jobs/:jobId/cancel', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const job = persistentJobQueue.cancelJob(authUser.uid, req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Job not found.' });
    res.json({ success: true, job });
  });

  // Engine 03: DAG Workflow Planner
  app.get('/api/v1/engine/dag', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({ success: true, workflows: listDagWorkflows(authUser.uid) });
  });

  app.post('/api/v1/engine/dag/execute', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['goal'], res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'background_tasks', res, { workspaceId, approved: req.body?.approved === true })) return;
    if (!Array.isArray(req.body?.tasks) || req.body.tasks.length === 0) {
      return res.status(400).json({ error: 'tasks array is required for DAG execution.' });
    }
    try {
      const wf = createDagWorkflow({
        uid: authUser.uid,
        workspaceId,
        goal: req.body.goal,
        tasks: req.body.tasks,
      });
      const result = await executeDagWorkflow({
        uid: authUser.uid,
        workflowId: wf.workflowId,
        createSafetySnapshot: Boolean(req.body.createSafetySnapshot),
      });
      res.json({ success: true, workflow: result });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'DAG execution failed.') });
    }
  });

  app.get('/api/v1/engine/dag/:workflowId', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const wf = getDagWorkflow(authUser.uid, req.params.workflowId);
    if (!wf) return res.status(404).json({ error: 'Workflow not found.' });
    res.json({ success: true, workflow: wf });
  });

  // Engine 10: Tool Runtime
  app.get('/api/v1/engine/tools', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({ success: true, tools: toolRuntimeEngine.listTools() });
  });

  app.post('/api/v1/engine/tools/invoke', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['toolId'], res)) return;
    const out = await toolRuntimeEngine.invoke({
      toolId: req.body.toolId,
      uid: authUser.uid,
      workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
      args: req.body?.args || {},
      approved: Boolean(req.body?.approved),
    });
    res.status(out.ok ? 200 : 400).json({ success: out.ok, ...out });
  });

  // Engine 04: Debugger & Diff Generator
  app.post('/api/v1/engine/debugger/analyze', largeBodyParser, async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['stackTrace'], res)) return;
    const report = await analyzeStackTraceInWorkspace({
      uid: authUser.uid,
      workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
      stackTrace: req.body.stackTrace,
    });
    res.json({ success: true, report });
  });

  app.post('/api/v1/engine/debugger/diff', largeBodyParser, async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['relativePath', 'originalContent', 'updatedContent'], res)) return;
    const diff = createMinimalUnifiedDiff({
      relativePath: req.body.relativePath,
      originalContent: req.body.originalContent,
      updatedContent: req.body.updatedContent,
    });
    res.json({ success: true, ...diff });
  });

  // Engine 05: Continuous Secret & Security Scanner
  app.post('/api/v1/engine/security/scan', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    const scan = await observabilityEngine.measureOperation(
      { operation: 'security.scan', uid: authUser.uid, workspaceId },
      () => runWorkspaceSecurityScan({ uid: authUser.uid, workspaceId })
    );
    res.json({ success: true, ...scan });
  });

  // Engine 07: Database Intelligence & Safe Migrations
  app.post('/api/v1/engine/db/introspect', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    res.json({ success: true, analysis: introspectWorkspaceDatabase(authUser.uid, workspaceId) });
  });

  app.post('/api/v1/engine/db/migration/plan', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['tableName', 'action'], res)) return;
    try {
      const plan = await generateSafeMigrationPlan({
        uid: authUser.uid,
        workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
        tableName: req.body.tableName,
        action: req.body.action,
        dialect: req.body.dialect,
        columnName: req.body.columnName,
        columnType: req.body.columnType,
        nullable: req.body.nullable,
      });
      res.json({ success: true, plan });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Failed to plan migration.') });
    }
  });

  // Engine 08: Testing & Mock Synthesis
  app.post('/api/v1/engine/testing/synthesize', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['relativePath'], res)) return;
    try {
      const synthesized = synthesizeUnitTestsForFile({
        uid: authUser.uid,
        workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
        relativePath: req.body.relativePath,
        framework: req.body.framework,
      });
      res.json({ success: true, ...synthesized });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Test synthesis failed.') });
    }
  });

  app.post('/api/v1/engine/testing/run', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'terminal_access', res, { workspaceId, approved: req.body?.approved === true })) return;
    const result = await runWorkspaceTestSuite({
      uid: authUser.uid,
      workspaceId,
      approved: Boolean(req.body?.approved),
      framework: req.body?.framework,
    });
    res.status(result.ok ? 200 : 400).json({ success: result.ok, ...result });
  });

  // Engine 19: Project Knowledge & Docs
  app.get('/api/v1/engine/knowledge/graph', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : 'default';
    const graph = await generateProjectKnowledgeGraph(authUser.uid, workspaceId);
    res.json({ success: true, graph });
  });

  // Engine 06: Infrastructure-as-Code Generation
  app.post('/api/v1/engine/iac/generate', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const artifacts = await generateLeastPrivilegeIacArtifacts({
      uid: authUser.uid,
      workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
      appName: typeof req.body?.appName === 'string' ? req.body.appName : undefined,
      port: typeof req.body?.port === 'number' ? req.body.port : undefined,
    });
    res.json({ success: true, artifacts });
  });

  // Engine 18: Backup & Disaster Recovery
  app.post('/api/v1/engine/backup/create', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    const record = await createWorkspaceBackup({ uid: authUser.uid, workspaceId });
    res.json({ success: true, backup: record });
  });

  app.post('/api/v1/engine/backup/verify', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['backupId'], res)) return;
    const out = verifyWorkspaceBackup(authUser.uid, req.body.backupId);
    res.status(out.valid ? 200 : 400).json({ success: out.valid, ...out });
  });

  app.post('/api/v1/engine/backup/restore', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['backupId'], res)) return;
    const targetWorkspaceId = typeof req.body?.targetWorkspaceId === 'string' ? req.body.targetWorkspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'file_modification', res, { workspaceId: targetWorkspaceId, approved: req.body?.approved === true })) return;
    const out = await restoreWorkspaceBackup({
      uid: authUser.uid,
      backupId: req.body.backupId,
      targetWorkspaceId,
    });
    res.status(out.ok ? 200 : 400).json({ success: out.ok, ...out });
  });

  app.post('/api/v1/engine/backup/prune', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const out = pruneBackupsForUser(authUser.uid, req.body?.retainLatest);
    res.json({ success: true, ...out });
  });

  // Engine 20: Cross-Engine Integration Validation
  app.get('/api/v1/engine/integration/validate', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const report = await runCrossEngineIntegrationCheck(authUser.uid);
    res.json({ success: true, report });
  });

  // =========================================================================
  // INFRA v5.1 CORE, TOKEN ECONOMY, PLUGINS, MCP, 8-AGENT CODING & MONITORING
  // =========================================================================

  app.get('/api/v1/engine/core/status', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({ success: true, status: infraCore.getUnifiedStatus(authUser.uid) });
  });

  app.get('/api/v1/engine/tokens/transactions', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50) || 50));
    const summary = getInfraUsageSummary(authUser.uid, { email: authUser.email });
    const transactions = getUserTokenTransactions(authUser.uid, limit);
    res.json({
      success: true,
      creditsRemaining: summary.creditsRemaining,
      creditsAllocated: summary.creditsAllocated,
      transactions,
    });
  });

  // Universal Plugins Ecosystem
  app.get('/api/v1/engine/plugins', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({
      success: true,
      plugins: discoverPlugins(authUser.uid),
      monitor: monitorPlugins(authUser.uid),
    });
  });

  app.post('/api/v1/engine/plugins/install', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const result = installPlugin(authUser.uid, req.body?.manifest, {
      approvePermissions: req.body?.approvePermissions !== false,
    });
    res.status(result.ok ? 200 : 400).json({ success: result.ok, ...result });
  });

  app.post('/api/v1/engine/plugins/:pluginId/authorize', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const result = authorizePlugin(authUser.uid, req.params.pluginId, {
      apiKey: typeof req.body?.apiKey === 'string' ? req.body.apiKey : undefined,
      accessToken: typeof req.body?.accessToken === 'string' ? req.body.accessToken : undefined,
      metadata: req.body?.metadata && typeof req.body.metadata === 'object' ? req.body.metadata : undefined,
    });
    res.status(result.ok ? 200 : 400).json({ success: result.ok, ...result });
  });

  app.post('/api/v1/engine/plugins/:pluginId/initialize', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const result = initializePlugin(authUser.uid, req.params.pluginId);
    res.status(result.ok ? 200 : 400).json({ success: result.ok, ...result });
  });

  app.post('/api/v1/engine/plugins/:pluginId/execute', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const result = await executeUniversalPlugin({
      uid: authUser.uid,
      pluginId: req.params.pluginId,
      operation: typeof req.body?.operation === 'string' ? req.body.operation : 'run',
      args: req.body?.args && typeof req.body.args === 'object' ? req.body.args : {},
      approved: Boolean(req.body?.approved),
    });
    res.status(result.ok ? 200 : 400).json({ success: result.ok, ...result });
  });

  app.post('/api/v1/engine/plugins/:pluginId/disconnect', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const result = disconnectPlugin(authUser.uid, req.params.pluginId);
    res.status(result.ok ? 200 : 404).json({ success: result.ok, ...result });
  });

  // Universal MCP Integration Engine
  app.get('/api/v1/engine/mcp/servers', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({
      success: true,
      servers: listUserMcpServers(authUser.uid),
      tools: listDiscoveredMcpToolsForUser(authUser.uid),
    });
  });

  app.post('/api/v1/engine/mcp/connect', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['name', 'endpointUrl'], res)) return;
    try {
      const server = await connectMcpServer(authUser.uid, {
        serverId: typeof req.body?.serverId === 'string' ? req.body.serverId : undefined,
        name: req.body.name,
        endpointUrl: req.body.endpointUrl,
        transport: req.body?.transport,
        authType: req.body?.authType,
        authToken: typeof req.body?.authToken === 'string' ? req.body.authToken : undefined,
        headerName: typeof req.body?.headerName === 'string' ? req.body.headerName : undefined,
      });
      res.json({ success: true, server });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Failed to connect MCP server.') });
    }
  });

  app.post('/api/v1/engine/mcp/:serverId/ping', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const status = await pingMcpServer(authUser.uid, req.params.serverId);
    res.status(status.ok ? 200 : 400).json({ success: status.ok, ...status });
  });

  app.post('/api/v1/engine/mcp/:serverId/tools/call', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['toolName'], res)) return;
    const out = await invokeMcpTool({
      uid: authUser.uid,
      serverId: req.params.serverId,
      toolName: req.body.toolName,
      args: req.body?.args && typeof req.body.args === 'object' ? req.body.args : {},
      approved: Boolean(req.body?.approved),
    });
    res.status(out.ok ? 200 : 400).json({ success: out.ok, ...out });
  });

  app.delete('/api/v1/engine/mcp/:serverId', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const out = disconnectMcpServer(authUser.uid, req.params.serverId);
    res.status(out.removed ? 200 : 404).json({ success: out.removed, ...out });
  });

  // Canonical Permissions, Authorization History & Sensitive Confirmation Tokens
  app.get('/api/v1/engine/permissions/canonical', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({ success: true, levels: CANONICAL_LEVEL_SCOPES });
  });

  app.get('/api/v1/engine/permissions/history', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50) || 50));
    res.json({ success: true, history: getUserAuthorizationHistory(authUser.uid, limit) });
  });

  app.post('/api/v1/engine/permissions/confirm', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['action', 'targetId'], res)) return;
    const issued = createSensitiveConfirmationToken({
      uid: authUser.uid,
      action: req.body.action,
      targetId: req.body.targetId,
    });
    res.json({ success: true, ...issued });
  });

  // 8-Agent Autonomous Coding Workflows
  app.get('/api/v1/engine/coding/scan', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : 'default';
    const architecture = await scanProjectArchitecture(authUser.uid, workspaceId);
    res.json({ success: true, architecture });
  });

  app.post('/api/v1/engine/coding/execute', largeBodyParser, async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['goal'], res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    try {
      const result = await executeAutonomousCodingWorkflow({
        uid: authUser.uid,
        workspaceId,
        goal: req.body.goal,
        edits: Array.isArray(req.body?.edits) ? req.body.edits : undefined,
        approved: Boolean(req.body?.approved),
        verifyMode: req.body?.verifyMode,
        verifyScriptRelativePath: typeof req.body?.verifyScriptRelativePath === 'string' ? req.body.verifyScriptRelativePath : undefined,
        maxAutoFixIterations: typeof req.body?.maxAutoFixIterations === 'number' ? req.body.maxAutoFixIterations : undefined,
      });
      res.status(result.ok ? 200 : 400).json({ success: result.ok, ...result });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Coding workflow failed.') });
    }
  });

  // Structured 5-Domain Memory API
  app.get('/api/v1/engine/memory/domains', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const domainParam = typeof req.query.domain === 'string' ? (req.query.domain as MemoryDomainType) : undefined;
    const validDomain = domainParam && CANONICAL_MEMORY_DOMAINS.includes(domainParam) ? domainParam : undefined;
    res.json({
      success: true,
      domains: CANONICAL_MEMORY_DOMAINS,
      entries: listUserMemoryByDomain(authUser.uid, validDomain),
    });
  });

  app.post('/api/v1/engine/memory/domains', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['domain', 'title', 'content'], res)) return;
    const domain = req.body.domain as MemoryDomainType;
    if (!CANONICAL_MEMORY_DOMAINS.includes(domain)) {
      return res.status(400).json({ success: false, error: `Invalid memory domain "${req.body.domain}".` });
    }
    const entry = saveUserMemoryDomainEntry({
      uid: authUser.uid,
      domain,
      workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
      title: req.body.title,
      content: req.body.content,
      tags: Array.isArray(req.body?.tags) ? req.body.tags : [],
    });
    res.json({ success: true, entry });
  });

  app.delete('/api/v1/engine/memory/domains/:id', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const deleted = deleteUserMemoryDomainEntry(authUser.uid, req.params.id);
    res.status(deleted ? 200 : 404).json({ success: deleted });
  });

  // Owner-Guarded System Monitoring Overview
  app.get('/api/v1/monitoring/overview', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!isVerifiedOwner(authUser)) {
      return res.status(403).json({
        success: false,
        code: 'OWNER_ONLY',
        error: 'System monitoring overview requires verified owner privileges.',
      });
    }
    const usageOverview = getAdminUsageOverview();
    const providers = getProviderAvailability();
    const dbDiag = workspaceDb.getDiagnostics();
    const obs = observabilityEngine.getMetricsSnapshot();
    const optimizer = getTokenOptimizerMetrics();

    res.json({
      success: true,
      timestamp: new Date().toISOString(),
      tokens: usageOverview.totals,
      providers: {
        gemini: Boolean(providers.gemini?.available),
        chatgpt: Boolean(providers.chatgpt?.available),
        claude: Boolean(providers.claude?.available),
      },
      collections: dbDiag.collections,
      observability: {
        uptimeSec: obs.uptimeSec,
        processMemoryMb: obs.processMemoryMb,
        recentAlertsCount: obs.alerts?.length || 0,
      },
      tokenOptimizer: optimizer,
    });
  });

  // =========================================================================
  // INFRA OS v5.2: SMART TOKENS, FULL FS, PACKAGE MANAGER, BROWSER,
  // 8-AGENT COORDINATOR, AUTOMATION, CONNECTOR REFRESH/TEST & TEMPLATES
  // =========================================================================

  // Smart Token Engine (Continuous 6h Recovery, Agent Budgets, Pre-flight Cost)
  app.get('/api/v1/engine/tokens/refill-status', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50) || 50));
    const status = getContinuousRefillState(authUser.uid, {
      email: authUser.email,
      isAnonymous: authUser.isAnonymous,
    });
    const history = getUserRefillHistory(authUser.uid, limit);
    res.json({ success: true, status, history });
  });

  app.get('/api/v1/engine/tokens/agents', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({ success: true, agents: getAgentTokenUsageSummary(authUser.uid) });
  });

  app.post('/api/v1/engine/tokens/estimate', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const estimate = estimateTaskTokenCost({
      provider: typeof req.body?.provider === 'string' ? (req.body.provider as any) : undefined,
      modelId: typeof req.body?.modelId === 'string' ? req.body.modelId : undefined,
      promptChars: typeof req.body?.promptChars === 'number' ? req.body.promptChars : undefined,
      estimatedOutputTokens: typeof req.body?.estimatedOutputTokens === 'number' ? req.body.estimatedOutputTokens : undefined,
      toolsUsed: Array.isArray(req.body?.toolsUsed) ? req.body.toolsUsed.map(String) : undefined,
      stepCount: typeof req.body?.stepCount === 'number' ? req.body.stepCount : undefined,
    });
    res.json({ success: true, estimate });
  });

  // Full File System Permissions with Confirmation-Gated Destructive Ops
  app.post('/api/v1/engine/fs/rename', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['oldPath', 'newPath'], res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'file_modification', res, { workspaceId, relativePath: req.body.oldPath, approved: req.body?.approved === true })) return;
    try {
      const result = renameWorkspaceEntry(authUser.uid, workspaceId, req.body.oldPath, req.body.newPath);
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Rename failed.') });
    }
  });

  app.post('/api/v1/engine/fs/batch-edit', largeBodyParser, async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'file_modification', res, { workspaceId, approved: req.body?.approved === true })) return;
    try {
      const result = batchSaveWorkspaceFiles(authUser.uid, workspaceId, req.body?.files);
      res.json({ ...result });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Batch edit failed.') });
    }
  });

  app.post('/api/v1/engine/fs/delete', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['path'], res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    const relPath = String(req.body.path);
    const hasToken = typeof req.body?.confirmationToken === 'string' && Boolean(req.body.confirmationToken.trim());
    if (!enforceOpPerm(authUser.uid, 'file_deletion', res, { workspaceId, relativePath: relPath, approved: req.body?.approved === true || hasToken })) return;

    const action = 'fs.delete';
    const targetId = `${workspaceId}:${relPath}`;
    if (!hasToken) {
      const issued = createSensitiveConfirmationToken({ uid: authUser.uid, action, targetId, ttlMs: 5 * 60_000 });
      return res.status(409).json({
        success: false,
        requiresConfirmation: true,
        confirmationToken: issued.token,
        expiresAt: issued.expiresAt,
        confirmationAction: action,
        confirmationTargetId: targetId,
        error: `Single-use confirmation token required to delete "${relPath}".`,
      });
    }
    const verified = verifyAndConsumeConfirmationToken({
      uid: authUser.uid,
      token: String(req.body.confirmationToken),
      action,
      targetId,
    });
    if (!verified.valid) {
      return res.status(403).json({ success: false, code: 'CONFIRMATION_INVALID', error: verified.reason || 'Invalid confirmation token.' });
    }
    try {
      const removed = deleteWorkspaceEntry(authUser.uid, workspaceId, relPath);
      res.json({ success: true, ...removed });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Delete failed.') });
    }
  });

  app.post('/api/v1/engine/fs/build-check', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'build_tools', res, { workspaceId, approved: req.body?.approved === true })) return;
    const report = await inspectWorkspaceBuildErrors(authUser.uid, workspaceId);
    res.json({ success: report.ok, ...report });
  });

  // Real Package Manager Engine
  app.get('/api/v1/engine/packages/managers', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({ success: true, managers: await detectAvailablePackageManagers() });
  });

  app.get('/api/v1/engine/packages/search', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const manager = req.query.manager === 'pip' ? 'pip' : 'npm';
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 10;
    const out = await searchPackageRegistry(q, manager, limit);
    res.status(out.ok ? 200 : 400).json({ success: out.ok, ...out });
  });

  app.get('/api/v1/engine/packages/inspect', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const name = typeof req.query.name === 'string' ? req.query.name : '';
    const manager = req.query.manager === 'pip' ? 'pip' : 'npm';
    const out = await inspectPackageVersion(name, manager);
    res.status(out.ok ? 200 : 400).json({ success: out.ok, ...out });
  });

  app.get('/api/v1/engine/packages/lockfiles', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : 'default';
    res.json({ success: true, ...inspectWorkspaceLockfiles(authUser.uid, workspaceId) });
  });

  app.post('/api/v1/engine/packages/conflicts', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['packageName'], res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    const manager = req.body?.manager || 'npm';
    const report = detectDependencyConflicts(authUser.uid, workspaceId, req.body.packageName, manager);
    res.json({ success: true, report });
  });

  app.post('/api/v1/engine/packages/action', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['action', 'packageName'], res)) return;
    const action = req.body.action;
    if (!['install', 'update', 'remove'].includes(action)) {
      return res.status(400).json({ success: false, error: 'action must be install, update, or remove.' });
    }
    const result = await executeManagedPackageOperation({
      uid: authUser.uid,
      workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
      action,
      packageName: req.body.packageName,
      manager: req.body?.manager,
      confirmationToken: typeof req.body?.confirmationToken === 'string' ? req.body.confirmationToken : undefined,
      allowScripts: Boolean(req.body?.allowScripts),
      ignoreConflicts: Boolean(req.body?.ignoreConflicts),
    });
    const code = result.success ? 200 : result.status === 'confirmation_required' || result.status === 'conflict' ? 409 : 400;
    res.status(code).json({ ...result });
  });

  // Headless-Capable Browser Engine
  app.get('/api/v1/engine/browser/runtime', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({ success: true, ...(await detectHeadlessBrowserRuntime()) });
  });

  app.get('/api/v1/engine/browser/sessions', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({ success: true, sessions: listUserBrowserSessions(authUser.uid) });
  });

  app.delete('/api/v1/engine/browser/sessions/:sessionId', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const closed = closeBrowserSession(authUser.uid, req.params.sessionId);
    res.status(closed ? 200 : 404).json({ success: closed });
  });

  app.post('/api/v1/engine/browser/search', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['query'], res)) return;
    const out = await browserSearchWeb(authUser.uid, req.body.query, req.body?.count);
    res.status(out.ok ? 200 : 400).json({ ...out });
  });

  app.post('/api/v1/engine/browser/open', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['url'], res)) return;
    const out = await browserOpenUrl({
      uid: authUser.uid,
      url: req.body.url,
      sessionId: typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined,
      workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
    });
    res.status(out.ok ? 200 : 400).json({ ...out });
  });

  app.post('/api/v1/engine/browser/navigate', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['sessionId'], res)) return;
    const out = await browserNavigateLink({
      uid: authUser.uid,
      sessionId: req.body.sessionId,
      linkIndex: typeof req.body?.linkIndex === 'number' ? req.body.linkIndex : undefined,
      targetUrl: typeof req.body?.targetUrl === 'string' ? req.body.targetUrl : undefined,
    });
    res.status(out.ok ? 200 : 400).json({ ...out });
  });

  app.post('/api/v1/engine/browser/back', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['sessionId'], res)) return;
    const out = await browserGoBack(authUser.uid, req.body.sessionId);
    res.status(out.ok ? 200 : 400).json({ ...out });
  });

  app.post('/api/v1/engine/browser/submit-form', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['sessionId'], res)) return;
    const out = await browserSubmitForm({
      uid: authUser.uid,
      sessionId: req.body.sessionId,
      formIndex: typeof req.body?.formIndex === 'number' ? req.body.formIndex : undefined,
      fields: req.body?.fields && typeof req.body.fields === 'object' ? req.body.fields : {},
      confirmationToken: typeof req.body?.confirmationToken === 'string' ? req.body.confirmationToken : undefined,
    });
    res.status(out.ok ? 200 : out.status === 'confirmation_required' ? 409 : 400).json({ ...out });
  });

  app.post('/api/v1/engine/browser/download', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['url'], res)) return;
    const out = await browserDownloadToWorkspace({
      uid: authUser.uid,
      url: req.body.url,
      workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
      targetPath: typeof req.body?.targetPath === 'string' ? req.body.targetPath : undefined,
      sessionId: typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined,
      confirmationToken: typeof req.body?.confirmationToken === 'string' ? req.body.confirmationToken : undefined,
    });
    res.status(out.ok ? 200 : out.status === 'confirmation_required' ? 409 : 400).json({ ...out });
  });

  app.post('/api/v1/engine/browser/save-memory', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const out = browserSaveResearchToMemory({
      uid: authUser.uid,
      sessionId: typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined,
      title: typeof req.body?.title === 'string' ? req.body.title : undefined,
      url: typeof req.body?.url === 'string' ? req.body.url : undefined,
      summaryNote: typeof req.body?.summaryNote === 'string' ? req.body.summaryNote : undefined,
      workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
    });
    res.status(out.ok ? 200 : 400).json({ ...out });
  });

  // 8-Agent OS Coordinator & Resumable Workspace Sessions
  app.get('/api/v1/engine/os/agents', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({ success: true, agents: OS_EIGHT_AGENT_PROFILES });
  });

  app.post('/api/v1/engine/os/delegate', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['agent', 'action'], res)) return;
    const result = await delegateToOsAgent({
      uid: authUser.uid,
      workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
      task: {
        agent: req.body.agent,
        action: req.body.action,
        input: req.body?.input && typeof req.body.input === 'object' ? req.body.input : {},
        approved: Boolean(req.body?.approved),
      },
      deductTokens: req.body?.deductTokens !== false,
    });
    const code = result.status === 'completed' ? 200 : result.status === 'blocked_permission' || result.status === 'blocked_budget' ? 403 : 400;
    res.status(code).json({ success: result.status === 'completed', result });
  });

  app.post('/api/v1/engine/os/dag', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['goal'], res)) return;
    if (!Array.isArray(req.body?.steps) || req.body.steps.length === 0) {
      return res.status(400).json({ success: false, error: 'steps array is required.' });
    }
    const result = await executeOsMultiAgentDag({
      uid: authUser.uid,
      workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
      goal: req.body.goal,
      steps: req.body.steps,
      deductTokens: req.body?.deductTokens !== false,
    });
    res.status(result.ok ? 200 : 400).json({ success: result.ok, ...result });
  });

  app.get('/api/v1/engine/os/sessions', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : undefined;
    res.json({ success: true, sessions: listWorkspaceSessions(authUser.uid, workspaceId) });
  });

  app.post('/api/v1/engine/os/sessions', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    try {
      const session = createOrUpdateWorkspaceSession({
        uid: authUser.uid,
        sessionId: typeof req.body?.sessionId === 'string' ? req.body.sessionId : undefined,
        workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
        title: typeof req.body?.title === 'string' ? req.body.title : undefined,
        activeTool: typeof req.body?.activeTool === 'string' ? req.body.activeTool : undefined,
        openFiles: Array.isArray(req.body?.openFiles) ? req.body.openFiles : undefined,
        browserSessionId: typeof req.body?.browserSessionId === 'string' ? req.body.browserSessionId : undefined,
        sharedContextDigest: typeof req.body?.sharedContextDigest === 'string' ? req.body.sharedContextDigest : undefined,
        pendingTaskIds: Array.isArray(req.body?.pendingTaskIds) ? req.body.pendingTaskIds : undefined,
        checkpointData: req.body?.checkpointData && typeof req.body.checkpointData === 'object' ? req.body.checkpointData : undefined,
        status: req.body?.status,
      });
      res.json({ success: true, session });
    } catch (err: any) {
      res.status(403).json({ success: false, error: redactSecrets(err?.message || 'Session error.') });
    }
  });

  app.get('/api/v1/engine/os/sessions/:sessionId', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const session = getWorkspaceSession(authUser.uid, req.params.sessionId);
    if (!session) return res.status(404).json({ success: false, error: 'Workspace session not found.' });
    res.json({ success: true, session });
  });

  app.post('/api/v1/engine/os/sessions/:sessionId/pause', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const session = pauseWorkspaceSession(authUser.uid, req.params.sessionId);
    if (!session) return res.status(404).json({ success: false, error: 'Workspace session not found.' });
    res.json({ success: true, session });
  });

  app.post('/api/v1/engine/os/sessions/:sessionId/resume', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const session = resumeWorkspaceSession(authUser.uid, req.params.sessionId);
    if (!session) return res.status(404).json({ success: false, error: 'Workspace session not found.' });
    res.json({ success: true, session });
  });

  // Conditional & Scheduled Automation Engine
  app.get('/api/v1/engine/automation/workflows', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.query.workspaceId === 'string' ? req.query.workspaceId : undefined;
    res.json({ success: true, workflows: listAutomationWorkflows(authUser.uid, workspaceId) });
  });

  app.post('/api/v1/engine/automation/workflows', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['name'], res)) return;
    if (!Array.isArray(req.body?.steps) || req.body.steps.length === 0) {
      return res.status(400).json({ success: false, error: 'steps array is required.' });
    }
    try {
      const workflow = createAutomationWorkflow({
        uid: authUser.uid,
        workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
        name: req.body.name,
        description: typeof req.body?.description === 'string' ? req.body.description : undefined,
        steps: req.body.steps,
        variables: req.body?.variables,
        scheduleIntervalMs: typeof req.body?.scheduleIntervalMs === 'number' ? req.body.scheduleIntervalMs : undefined,
        cronExpression: typeof req.body?.cronExpression === 'string' ? req.body.cronExpression : undefined,
        maxRetries: typeof req.body?.maxRetries === 'number' ? req.body.maxRetries : undefined,
        backoffMs: typeof req.body?.backoffMs === 'number' ? req.body.backoffMs : undefined,
      });
      res.json({ success: true, workflow });
    } catch (err: any) {
      res.status(403).json({ success: false, error: redactSecrets(err?.message || 'Failed to create workflow.') });
    }
  });

  app.post('/api/v1/engine/automation/workflows/:workflowId/run', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const out = await runAutomationWorkflowOnce({
      uid: authUser.uid,
      workflowId: req.params.workflowId,
      variablesOverride: req.body?.variablesOverride,
      confirmationToken: typeof req.body?.confirmationToken === 'string' ? req.body.confirmationToken : undefined,
      reapproveSensitive: Boolean(req.body?.reapproveSensitive),
    });
    const code = out.ok ? 200 : out.status === 'confirmation_required' || out.status === 'skipped_sensitive' ? 409 : 400;
    res.status(code).json({ ...out });
  });

  app.post('/api/v1/engine/automation/workflows/:workflowId/enqueue', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    try {
      const enqueued = enqueueAutomationWorkflowJob({
        uid: authUser.uid,
        workflowId: req.params.workflowId,
        confirmationToken: typeof req.body?.confirmationToken === 'string' ? req.body.confirmationToken : undefined,
      });
      res.json({ success: true, ...enqueued });
    } catch (err: any) {
      res.status(404).json({ success: false, error: redactSecrets(err?.message || 'Workflow enqueue failed.') });
    }
  });

  app.post('/api/v1/engine/automation/workflows/:workflowId/pause', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const wf = pauseAutomationWorkflow(authUser.uid, req.params.workflowId);
    if (!wf) return res.status(404).json({ success: false, error: 'Automation workflow not found.' });
    res.json({ success: true, workflow: wf });
  });

  app.post('/api/v1/engine/automation/workflows/:workflowId/resume', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const wf = resumeAutomationWorkflow(authUser.uid, req.params.workflowId);
    if (!wf) return res.status(404).json({ success: false, error: 'Automation workflow not found.' });
    res.json({ success: true, workflow: wf });
  });

  app.delete('/api/v1/engine/automation/workflows/:workflowId', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const existing = getAutomationWorkflow(authUser.uid, req.params.workflowId);
    if (!existing) return res.status(404).json({ success: false, error: 'Automation workflow not found.' });
    const removed = deleteAutomationWorkflow(authUser.uid, req.params.workflowId);
    res.json({ success: removed });
  });

  app.get('/api/v1/engine/automation/workflows/:workflowId/logs', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50) || 50));
    res.json({ success: true, logs: listAutomationLogs(authUser.uid, req.params.workflowId, limit) });
  });

  app.post('/api/v1/engine/automation/tick', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const out = await tickDueScheduledAutomations(authUser.uid);
    res.json({ success: true, ...out });
  });

  // Universal Connector Live Health Test & OAuth Token Refresh
  app.post('/api/v1/engine/connectors/:id/test', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const result = await testPluginConnection(authUser.uid, req.params.id);
    res.status(result.ok ? 200 : 400).json({ success: result.ok, ...result });
  });

  app.post('/api/v1/engine/connectors/:id/refresh', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const result = await refreshIntegrationToken(authUser.uid, req.params.id as any);
    res.status(result.refreshed ? 200 : 400).json({ success: result.refreshed, ...result });
  });

  // Built-in OS Developer Templates (FSM & GDD)
  app.get('/api/v1/engine/templates', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    res.json({ success: true, templates: listOsTemplates() });
  });

  app.get('/api/v1/engine/templates/:templateId', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const template = getOsTemplate(req.params.templateId);
    if (!template) return res.status(404).json({ success: false, error: 'Template not found.' });
    res.json({ success: true, template });
  });

  app.post('/api/v1/engine/templates/:templateId/apply', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'file_creation', res, { workspaceId, approved: req.body?.approved === true })) return;
    try {
      const out = applyOsTemplateToWorkspace({
        uid: authUser.uid,
        workspaceId,
        templateId: req.params.templateId,
        targetPath: typeof req.body?.targetPath === 'string' ? req.body.targetPath : undefined,
      });
      res.status(out.ok ? 200 : 404).json({ ...out });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Failed to apply template.') });
    }
  });

  // Godot 4.x Game Development Engine
  app.post('/api/v1/engine/godot/preview', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const genre = (req.body?.genre as GodotGenre) || 'platformer_2d';
    const projectName = typeof req.body?.projectName === 'string' ? req.body.projectName : 'INFRA Godot Game';
    const preview = buildGodotProjectFiles({
      projectName,
      genre,
      includeMultiplayer: Boolean(req.body?.includeMultiplayer),
      includeMobileControls: Boolean(req.body?.includeMobileControls),
      includeEnemyAi: req.body?.includeEnemyAi !== false,
    });
    res.json({ success: true, ...preview });
  });

  app.post('/api/v1/engine/godot/scaffold', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'file_creation', res, { workspaceId, approved: req.body?.approved === true })) return;
    try {
      const result = await scaffoldGodotProjectToWorkspace({
        uid: authUser.uid,
        workspaceId,
        projectName: typeof req.body?.projectName === 'string' ? req.body.projectName : 'INFRA Godot Game',
        genre: (req.body?.genre as GodotGenre) || 'platformer_2d',
        includeMultiplayer: Boolean(req.body?.includeMultiplayer),
        includeMobileControls: Boolean(req.body?.includeMobileControls),
        includeEnemyAi: req.body?.includeEnemyAi !== false,
        approved: req.body?.approved === true,
      });
      res.status(result.ok ? 200 : 422).json({ success: result.ok, ...result });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Godot project scaffold failed.') });
    }
  });

  app.post('/api/v1/engine/godot/validate', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    const report = await validateGodotWorkspaceProject(authUser.uid, workspaceId);
    res.status(report.ok ? 200 : 422).json({ success: report.ok, report });
  });

  app.post('/api/v1/engine/godot/export-zip', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    try {
      const exported = await exportGodotProjectZip({
        uid: authUser.uid,
        workspaceId: typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default',
        projectName: typeof req.body?.projectName === 'string' ? req.body.projectName : undefined,
      });
      res.json({
        success: true,
        metadata: exported.metadata,
        downloadUrl: `/api/projects/export/${exported.metadata.exportId}`,
      });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Godot ZIP export failed.') });
    }
  });

  app.post('/api/v1/engine/godot/inspect', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    try {
      const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
      const inspection = await inspectGodotWorkspaceProject(authUser.uid, workspaceId);
      res.json({ success: true, inspection });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Godot project inspection failed.') });
    }
  });

  app.post('/api/v1/engine/godot/config', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    if (!enforceOpPerm(authUser.uid, 'file_modification', res, { workspaceId, relativePath: 'project.godot', approved: req.body?.approved === true })) return;
    try {
      const out = await updateGodotProjectConfig({
        uid: authUser.uid,
        workspaceId,
        projectName: typeof req.body?.projectName === 'string' ? req.body.projectName : undefined,
        mainScene: typeof req.body?.mainScene === 'string' ? req.body.mainScene : undefined,
        settings: req.body?.settings && typeof req.body.settings === 'object' ? req.body.settings : undefined,
        autoloads: req.body?.autoloads && typeof req.body.autoloads === 'object' ? req.body.autoloads : undefined,
        inputActions: Array.isArray(req.body?.inputActions) ? req.body.inputActions : undefined,
        androidExport: req.body?.androidExport && typeof req.body.androidExport === 'object' ? req.body.androidExport : undefined,
        approved: req.body?.approved === true,
      });
      res.status(out.ok ? 200 : 422).json({ success: out.ok, ...out });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Godot config update failed.') });
    }
  });

  app.post('/api/v1/engine/godot/repair', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    const dryRun = Boolean(req.body?.dryRun);
    if (!dryRun && !enforceOpPerm(authUser.uid, 'file_modification', res, { workspaceId, approved: req.body?.approved === true })) return;
    try {
      const out = await repairGodotSceneReferences({
        uid: authUser.uid,
        workspaceId,
        scenePath: typeof req.body?.scenePath === 'string' ? req.body.scenePath : undefined,
        dryRun,
        approved: req.body?.approved === true,
      });
      res.status(out.ok ? 200 : 422).json({ success: out.ok, ...out });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Godot scene repair failed.') });
    }
  });

  // Blender 3D Workspace Engine (VOXEL)
  app.get('/api/v1/engine/blender/status', async (_req, res) => {
    try {
      const status = await detectBlenderBinary();
      res.json({ success: true, ...status });
    } catch (err: any) {
      res.status(500).json({ success: false, available: false, error: redactSecrets(err?.message || 'Failed checking Blender runtime.') });
    }
  });

  app.post('/api/v1/engine/blender/execute', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
    const approved = req.body?.approved === true;
    if (!enforceOpPerm(authUser.uid, 'file_creation', res, { workspaceId, approved })) return;
    if (!enforceOpPerm(authUser.uid, 'terminal_access', res, { workspaceId, approved })) return;
    try {
      const result = await executeBlenderTask({
        uid: authUser.uid,
        workspaceId,
        taskPrompt: typeof req.body?.taskPrompt === 'string' ? req.body.taskPrompt : undefined,
        bpyScript: typeof req.body?.bpyScript === 'string' ? req.body.bpyScript : undefined,
        mode: (typeof req.body?.mode === 'string' ? req.body.mode : 'asset') as BlenderTaskMode,
        assetName: typeof req.body?.assetName === 'string' ? req.body.assetName : undefined,
        optimizeLowPoly: Boolean(req.body?.optimizeLowPoly),
        blendOutputPath: typeof req.body?.blendOutputPath === 'string' ? req.body.blendOutputPath : undefined,
        exportGltfPath: typeof req.body?.exportGltfPath === 'string' ? req.body.exportGltfPath : undefined,
        objects: Array.isArray(req.body?.objects) ? req.body.objects : undefined,
        approved,
      });
      const statusCode = result.ok ? 200 : result.code === 'BLENDER_BINARY_MISSING' ? 424 : 422;
      res.status(statusCode).json({ success: result.ok, ...result });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Blender execution failed.') });
    }
  });

  app.post('/api/v1/engine/blender/inspect', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['relativePath'], res)) return;
    try {
      const workspaceId = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : 'default';
      const inspection = await inspectBlenderProject({
        uid: authUser.uid,
        workspaceId,
        relativePath: req.body.relativePath,
      });
      const statusCode = inspection.ok ? 200 : inspection.code === 'BLENDER_BINARY_MISSING' ? 424 : 422;
      res.status(statusCode).json({ success: inspection.ok, ...inspection });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Blender asset inspection failed.') });
    }
  });

  // Real GitHub REST API Engineering Engine
  app.post('/api/v1/engine/github/inspect', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['repo'], res)) return;
    try {
      const out = await inspectGitHubRepository({
        uid: authUser.uid,
        repo: req.body.repo,
        ref: typeof req.body?.ref === 'string' ? req.body.ref : undefined,
      });
      res.status(out.ok ? 200 : out.status || 400).json({ success: out.ok, ...out });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'GitHub inspect failed.') });
    }
  });

  app.post('/api/v1/engine/github/branches', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['repo'], res)) return;
    try {
      const out = await listGitHubBranches({ uid: authUser.uid, repo: req.body.repo });
      res.status(out.ok ? 200 : 400).json({ success: out.ok, ...out });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Failed listing branches.') });
    }
  });

  app.post('/api/v1/engine/github/file', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['repo', 'filePath'], res)) return;
    try {
      const out = await readGitHubFile({
        uid: authUser.uid,
        repo: req.body.repo,
        filePath: req.body.filePath,
        ref: typeof req.body?.ref === 'string' ? req.body.ref : undefined,
      });
      res.status(out.ok ? 200 : 404).json({ success: out.ok, ...out });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Failed reading file.') });
    }
  });

  app.post('/api/v1/engine/github/search', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['repo', 'query'], res)) return;
    try {
      const out = await searchGitHubCode({
        uid: authUser.uid,
        repo: req.body.repo,
        query: req.body.query,
        limit: typeof req.body?.limit === 'number' ? req.body.limit : undefined,
      });
      res.status(out.ok ? 200 : 400).json({ success: out.ok, ...out });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'GitHub code search failed.') });
    }
  });

  app.post('/api/v1/engine/github/branch', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['repo', 'newBranch'], res)) return;
    try {
      const out = await createGitHubBranch({
        uid: authUser.uid,
        repo: req.body.repo,
        newBranch: req.body.newBranch,
        fromBranch: typeof req.body?.fromBranch === 'string' ? req.body.fromBranch : undefined,
      });
      res.status(out.ok ? 200 : out.errorCode === 'GITHUB_AUTH_REQUIRED' ? 401 : out.errorCode === 'GITHUB_READ_ONLY' ? 403 : 400).json({
        success: out.ok,
        ...out,
      });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Branch creation failed.') });
    }
  });

  app.post('/api/v1/engine/github/commit', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['repo', 'branch', 'message'], res)) return;
    try {
      const out = await commitGitHubFiles({
        uid: authUser.uid,
        repo: req.body.repo,
        branch: req.body.branch,
        message: req.body.message,
        files: Array.isArray(req.body?.files) ? req.body.files : [],
      });
      res.status(out.ok ? 200 : out.errorCode === 'GITHUB_AUTH_REQUIRED' ? 401 : out.errorCode === 'GITHUB_READ_ONLY' ? 403 : 400).json({
        success: out.ok,
        ...out,
      });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'GitHub commit failed.') });
    }
  });

  app.post('/api/v1/engine/github/pr', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['repo', 'title', 'head', 'base'], res)) return;
    try {
      const out = await createGitHubPullRequest({
        uid: authUser.uid,
        repo: req.body.repo,
        title: req.body.title,
        body: typeof req.body?.body === 'string' ? req.body.body : undefined,
        head: req.body.head,
        base: req.body.base,
        draft: Boolean(req.body?.draft),
      });
      res.status(out.ok ? 200 : out.errorCode === 'GITHUB_AUTH_REQUIRED' ? 401 : out.errorCode === 'GITHUB_READ_ONLY' ? 403 : 400).json({
        success: out.ok,
        ...out,
      });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Pull request creation failed.') });
    }
  });

  app.post('/api/v1/engine/github/workflows', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['repo'], res)) return;
    try {
      const out = await listGitHubWorkflowRuns({
        uid: authUser.uid,
        repo: req.body.repo,
        branch: typeof req.body?.branch === 'string' ? req.body.branch : undefined,
        limit: typeof req.body?.limit === 'number' ? req.body.limit : undefined,
      });
      res.status(out.ok ? 200 : 400).json({ success: out.ok, ...out });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Workflow listing failed.') });
    }
  });

  app.post('/api/v1/engine/github/workflows/:runId/diagnose', async (req, res) => {
    const authUser = await requireAuth(req, res);
    if (!authUser || !requireVerifiedAccount(authUser, res)) return;
    if (!validateRequiredStringFields(req.body, ['repo'], res)) return;
    try {
      const out = await inspectGitHubFailedRunLogs({
        uid: authUser.uid,
        repo: req.body.repo,
        runId: req.params.runId,
      });
      res.status(out.ok ? 200 : 400).json({ success: out.ok, ...out });
    } catch (err: any) {
      res.status(400).json({ success: false, error: redactSecrets(err?.message || 'Workflow log diagnosis failed.') });
    }
  });
}
