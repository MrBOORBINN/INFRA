import crypto from 'node:crypto';
import {
  AutomationLogEntity,
  AutomationWorkflowEntity,
  workspaceDb,
} from '../core/workspaceSchema';
import { persistentJobQueue } from './jobEngine';
import {
  checkOperationPermission,
  createSensitiveConfirmationToken,
  verifyAndConsumeConfirmationToken,
} from '../permissionService';
import { delegateToOsAgent, OsAgentRole } from './osAgentCoordinator';
import { saveUserMemoryDomainEntry } from '../infraCore';
import { runWorkspaceDevCommand } from '../executionEngine';
import { browserOpenUrl } from './browserEngine';
import { infraEventBus } from '../core/eventBus';
import { redactSecrets } from '../safetyEngine';

export type AutomationStep = AutomationWorkflowEntity['steps'][number];

export function evaluateStepCondition(
  condition: AutomationStep['condition'],
  variables: Record<string, any>
): boolean {
  if (!condition || !condition.variable) return true;
  const actual = variables[condition.variable];
  if (condition.equals !== undefined) {
    return actual === condition.equals;
  }
  if (condition.truthy !== undefined) {
    return condition.truthy ? Boolean(actual) : !Boolean(actual);
  }
  return Boolean(actual);
}

export function parseScheduleIntervalMs(cronOrInterval?: string | number): number | undefined {
  if (typeof cronOrInterval === 'number' && Number.isFinite(cronOrInterval) && cronOrInterval >= 1000) {
    return Math.round(cronOrInterval);
  }
  if (typeof cronOrInterval !== 'string' || !cronOrInterval.trim()) return undefined;
  const trimmed = cronOrInterval.trim();
  const everyMatch = /^@?every\s+(\d+)\s*(ms|s|m|h|d)$/i.exec(trimmed);
  if (everyMatch) {
    const val = Number(everyMatch[1]);
    const unit = everyMatch[2].toLowerCase();
    const mult = unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000;
    return Math.max(1000, val * mult);
  }
  // Basic 5-field cron parsing (`*/N * * * *` -> N minutes, `0 * * * *` -> 1h)
  const parts = trimmed.split(/\s+/);
  if (parts.length === 5) {
    const minField = parts[0];
    if (minField.startsWith('*/')) {
      const mins = Math.max(1, Number(minField.slice(2)) || 5);
      return mins * 60_000;
    }
    if (/^\d+$/.test(minField) && parts[1] === '*') return 60 * 60_000;
    return 24 * 60 * 60_000;
  }
  return undefined;
}

export function createAutomationWorkflow(params: {
  uid: string;
  workspaceId?: string;
  name: string;
  description?: string;
  steps: AutomationStep[];
  variables?: Record<string, any>;
  scheduleIntervalMs?: number;
  cronExpression?: string;
  maxRetries?: number;
  backoffMs?: number;
}): AutomationWorkflowEntity {
  const safeUid = (params.uid || 'anonymous').trim() || 'anonymous';
  const perm = checkOperationPermission(safeUid, 'background_tasks', { workspaceId: params.workspaceId || 'default', approved: true });
  if (!perm.allowed && perm.state === 'denied') {
    throw new Error(perm.reason || 'Background automation tasks denied by user permissions.');
  }

  const id = `wf_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();
  const intervalMs = parseScheduleIntervalMs(params.scheduleIntervalMs || params.cronExpression);
  const normalizedSteps: AutomationStep[] = (Array.isArray(params.steps) ? params.steps : []).slice(0, 30).map((s, idx) => ({
    stepId: s.stepId || `step_${idx + 1}`,
    name: s.name || `Step ${idx + 1}`,
    actionType: s.actionType,
    sensitive: Boolean(s.sensitive || s.actionType === 'sensitive_mutation'),
    condition: s.condition,
    payload: s.payload || {},
  }));

  const entity: AutomationWorkflowEntity = {
    id,
    uid: safeUid,
    workspaceId: params.workspaceId || 'default',
    name: String(params.name || 'INFRA Workflow').slice(0, 120),
    description: params.description?.slice(0, 500),
    status: 'active',
    scheduleIntervalMs: intervalMs,
    cronExpression: params.cronExpression,
    nextRunAt: intervalMs ? Date.now() + intervalMs : undefined,
    retryPolicy: {
      maxRetries: Math.min(5, Math.max(0, Math.round(params.maxRetries ?? 2))),
      backoffMs: Math.min(30_000, Math.max(100, Math.round(params.backoffMs ?? 500))),
    },
    steps: normalizedSteps,
    variables: params.variables && typeof params.variables === 'object' ? { ...params.variables } : {},
    executedSensitiveStepIds: [],
    runCount: 0,
    createdAt: now,
    updatedAt: now,
  };

  workspaceDb.automationWorkflows.set(id, entity);
  return entity;
}

export function getAutomationWorkflow(uid: string, workflowId: string): AutomationWorkflowEntity | null {
  const wf = workspaceDb.automationWorkflows.get(workflowId);
  if (!wf || wf.uid !== uid) return null;
  return wf;
}

export function listAutomationWorkflows(uid: string, workspaceId?: string): AutomationWorkflowEntity[] {
  const all = workspaceId
    ? workspaceDb.listByWorkspace(workspaceDb.automationWorkflows, uid, workspaceId, 100)
    : workspaceDb.listByUser(workspaceDb.automationWorkflows, uid, 100);
  return all.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function listAutomationLogs(uid: string, workflowId?: string, limit: number = 50): AutomationLogEntity[] {
  return workspaceDb
    .listByUser(workspaceDb.automationLogs, uid, 200)
    .filter((l) => (!workflowId ? true : l.workflowId === workflowId))
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(0, Math.min(100, Math.max(1, limit)));
}

export function pauseAutomationWorkflow(uid: string, workflowId: string): AutomationWorkflowEntity | null {
  const wf = getAutomationWorkflow(uid, workflowId);
  if (!wf) return null;
  wf.status = 'paused';
  wf.updatedAt = new Date().toISOString();
  workspaceDb.automationWorkflows.set(wf.id, wf);
  return wf;
}

export function resumeAutomationWorkflow(uid: string, workflowId: string): AutomationWorkflowEntity | null {
  const wf = getAutomationWorkflow(uid, workflowId);
  if (!wf) return null;
  wf.status = 'active';
  if (wf.scheduleIntervalMs) {
    wf.nextRunAt = Date.now() + wf.scheduleIntervalMs;
  }
  wf.updatedAt = new Date().toISOString();
  workspaceDb.automationWorkflows.set(wf.id, wf);
  return wf;
}

export function deleteAutomationWorkflow(uid: string, workflowId: string): boolean {
  const wf = getAutomationWorkflow(uid, workflowId);
  if (!wf) return false;
  return workspaceDb.automationWorkflows.delete(wf.id);
}

export async function runAutomationWorkflowOnce(params: {
  uid: string;
  workflowId: string;
  variablesOverride?: Record<string, any>;
  confirmationToken?: string;
  reapproveSensitive?: boolean;
}): Promise<{
  ok: boolean;
  status: 'completed' | 'paused' | 'confirmation_required' | 'skipped_sensitive' | 'failed';
  requiresConfirmation?: boolean;
  confirmationToken?: string;
  confirmationAction?: string;
  confirmationTargetId?: string;
  log?: AutomationLogEntity;
  error?: string;
}> {
  const wf = getAutomationWorkflow(params.uid, params.workflowId);
  if (!wf) {
    return { ok: false, status: 'failed', error: 'Automation workflow not found.' };
  }
  if (wf.status === 'paused') {
    return { ok: false, status: 'paused', error: 'Workflow is currently paused. Resume before running.' };
  }

  const runtimeVars: Record<string, any> = {
    ...(wf.variables || {}),
    ...(params.variablesOverride || {}),
  };

  // Sensitive non-repeat guard & confirmation gate check
  const pendingSensitiveSteps = wf.steps.filter(
    (s) => (s.sensitive || s.actionType === 'sensitive_mutation') && evaluateStepCondition(s.condition, runtimeVars)
  );
  if (pendingSensitiveSteps.length > 0) {
    const alreadyExecuted = pendingSensitiveSteps.filter((s) => wf.executedSensitiveStepIds.includes(s.stepId));
    if (alreadyExecuted.length > 0 && !params.reapproveSensitive) {
      const runId = `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const log: AutomationLogEntity = {
        id: `alog_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
        uid: wf.uid,
        workflowId: wf.id,
        runId,
        status: 'skipped_sensitive',
        stepResults: alreadyExecuted.map((s) => ({
          stepId: s.stepId,
          name: s.name,
          status: 'blocked_non_repeat_guard',
          error: `Sensitive step "${s.stepId}" already ran once; silent re-execution blocked by safety guard.`,
        })),
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      };
      workspaceDb.automationLogs.set(log.id, log);
      return {
        ok: false,
        status: 'skipped_sensitive',
        log,
        error: `Sensitive step(s) [${alreadyExecuted.map((s) => s.stepId).join(', ')}] blocked from silent re-execution.`,
      };
    }

    const cfmAction = 'automation.sensitive_step';
    const cfmTarget = `${wf.id}:sensitive`;
    if (!params.confirmationToken) {
      const issued = createSensitiveConfirmationToken({
        uid: wf.uid,
        action: cfmAction,
        targetId: cfmTarget,
        ttlMs: 5 * 60 * 1000,
      });
      return {
        ok: false,
        status: 'confirmation_required',
        requiresConfirmation: true,
        confirmationToken: issued.token,
        confirmationAction: cfmAction,
        confirmationTargetId: cfmTarget,
        error: `Confirmation required for sensitive automation step(s): ${pendingSensitiveSteps.map((s) => s.name).join(', ')}.`,
      };
    }
    const verified = verifyAndConsumeConfirmationToken({
      uid: wf.uid,
      token: params.confirmationToken,
      action: cfmAction,
      targetId: cfmTarget,
    });
    if (!verified.valid) {
      return { ok: false, status: 'failed', error: verified.reason || 'Confirmation token invalid.' };
    }
  }

  const runId = `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const startedAt = new Date().toISOString();
  const stepResults: AutomationLogEntity['stepResults'] = [];
  let hasFailure = false;

  for (const step of wf.steps) {
    // Re-read status in case workflow was paused mid-execution
    const latest = workspaceDb.automationWorkflows.get(wf.id);
    if (latest?.status === 'paused') {
      const pausedLog: AutomationLogEntity = {
        id: `alog_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
        uid: wf.uid,
        workflowId: wf.id,
        runId,
        status: 'paused',
        stepResults,
        startedAt,
        completedAt: new Date().toISOString(),
      };
      workspaceDb.automationLogs.set(pausedLog.id, pausedLog);
      return { ok: true, status: 'paused', log: pausedLog };
    }

    if (!evaluateStepCondition(step.condition, runtimeVars)) {
      stepResults.push({
        stepId: step.stepId,
        name: step.name,
        status: 'skipped_condition',
        outputSummary: `Condition (${step.condition?.variable}) evaluated to false.`,
      });
      continue;
    }

    // Check non-repeat guard individually as well
    if ((step.sensitive || step.actionType === 'sensitive_mutation') && wf.executedSensitiveStepIds.includes(step.stepId) && !params.reapproveSensitive) {
      stepResults.push({
        stepId: step.stepId,
        name: step.name,
        status: 'skipped_sensitive_repeat',
        outputSummary: 'Blocked duplicate execution of sensitive step.',
      });
      continue;
    }

    try {
      let summary = '';
      if (step.actionType === 'conditional_branch') {
        if (step.payload?.setVariable && step.payload.value !== undefined) {
          runtimeVars[String(step.payload.setVariable)] = step.payload.value;
        }
        summary = `Updated workflow variable state.`;
      } else if (step.actionType === 'memory_save') {
        const entry = saveUserMemoryDomainEntry({
          uid: wf.uid,
          domain: 'task_history',
          workspaceId: wf.workspaceId,
          title: String(step.payload?.title || step.name),
          content: String(step.payload?.content || JSON.stringify(runtimeVars)),
          tags: ['automation', wf.name],
        });
        summary = `Saved memory entry ${entry.id}.`;
      } else if (step.actionType === 'browser_open' && typeof step.payload?.url === 'string') {
        const nav = await browserOpenUrl({
          uid: wf.uid,
          url: step.payload.url,
          workspaceId: wf.workspaceId,
        });
        if (!nav.ok) throw new Error(nav.error || 'Browser fetch failed.');
        runtimeVars[`step_${step.stepId}_title`] = nav.snapshot?.title || '';
        summary = `Opened ${nav.snapshot?.finalUrl} (${nav.snapshot?.title}).`;
      } else if (step.actionType === 'workspace_command' && typeof step.payload?.command === 'string') {
        const cmdRes = await runWorkspaceDevCommand(wf.uid, wf.workspaceId, step.payload.command, 10_000);
        if (!cmdRes.success) throw new Error(cmdRes.error || cmdRes.stderr || 'Workspace command failed.');
        runtimeVars[`step_${step.stepId}_stdout`] = cmdRes.stdout;
        summary = `Ran "${cmdRes.bin}" cleanly.`;
      } else if (step.actionType === 'agent_task') {
        const agentRes = await delegateToOsAgent({
          uid: wf.uid,
          workspaceId: wf.workspaceId,
          task: {
            stepId: step.stepId,
            agent: (step.payload?.agent as OsAgentRole) || 'AutomationAgent',
            action: String(step.payload?.action || 'execute'),
            input: step.payload?.input || {},
            approved: Boolean(params.confirmationToken),
          },
          deductTokens: false,
        });
        if (agentRes.status !== 'completed') throw new Error(agentRes.error || agentRes.summary);
        summary = agentRes.summary;
      } else if (step.actionType === 'sensitive_mutation') {
        summary = `Executed approved sensitive step "${step.name}".`;
      } else {
        summary = `Executed connector/task step "${step.name}".`;
      }

      if (step.sensitive || step.actionType === 'sensitive_mutation') {
        if (!wf.executedSensitiveStepIds.includes(step.stepId)) {
          wf.executedSensitiveStepIds.push(step.stepId);
        }
      }
      stepResults.push({
        stepId: step.stepId,
        name: step.name,
        status: 'completed',
        outputSummary: redactSecrets(summary),
      });
    } catch (err: any) {
      hasFailure = true;
      stepResults.push({
        stepId: step.stepId,
        name: step.name,
        status: 'failed',
        error: redactSecrets(err?.message || String(err)),
      });
      break;
    }
  }

  wf.variables = runtimeVars;
  wf.runCount += 1;
  wf.lastRunAt = new Date().toISOString();
  if (wf.scheduleIntervalMs && wf.status === 'active') {
    wf.nextRunAt = Date.now() + wf.scheduleIntervalMs;
  }
  wf.updatedAt = new Date().toISOString();
  workspaceDb.automationWorkflows.set(wf.id, wf);

  const log: AutomationLogEntity = {
    id: `alog_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
    uid: wf.uid,
    workflowId: wf.id,
    runId,
    status: hasFailure ? 'failed' : 'completed',
    stepResults,
    startedAt,
    completedAt: new Date().toISOString(),
  };
  workspaceDb.automationLogs.set(log.id, log);

  void infraEventBus
    .publish({
      domain: 'automation.workflow',
      eventType: hasFailure ? 'automation.run.failed' : 'automation.run.completed',
      uid: wf.uid,
      workspaceId: wf.workspaceId,
      payload: { workflowId: wf.id, runId, status: log.status },
    })
    .catch(() => {});

  return {
    ok: !hasFailure,
    status: hasFailure ? 'failed' : 'completed',
    log,
    error: hasFailure ? stepResults.find((s) => s.status === 'failed')?.error : undefined,
  };
}

export function enqueueAutomationWorkflowJob(params: {
  uid: string;
  workflowId: string;
  confirmationToken?: string;
}) {
  const wf = getAutomationWorkflow(params.uid, params.workflowId);
  if (!wf) throw new Error('Automation workflow not found.');
  return persistentJobQueue.enqueue({
    uid: wf.uid,
    workspaceId: wf.workspaceId,
    jobType: 'automation_workflow_run',
    maxAttempts: Math.max(1, wf.retryPolicy.maxRetries + 1),
    payload: {
      workflowId: wf.id,
      confirmationToken: params.confirmationToken,
    },
  });
}

// Register durable job handler on persistentJobQueue
persistentJobQueue.registerHandler('automation_workflow_run', async (job) => {
  const wfId = String(job.payload?.workflowId || '');
  const res = await runAutomationWorkflowOnce({
    uid: job.uid,
    workflowId: wfId,
    confirmationToken: typeof job.payload?.confirmationToken === 'string' ? job.payload.confirmationToken : undefined,
  });
  if (!res.ok && res.status === 'failed') {
    throw new Error(res.error || 'Workflow job failed.');
  }
  return res;
});

export async function tickDueScheduledAutomations(uid?: string): Promise<{ triggered: number; workflowIds: string[] }> {
  const now = Date.now();
  const triggeredIds: string[] = [];
  for (const id of workspaceDb.automationWorkflows.listIds()) {
    const wf = workspaceDb.automationWorkflows.get(id);
    if (!wf) continue;
    if (uid && wf.uid !== uid) continue;
    if (wf.status !== 'active' || !wf.nextRunAt || wf.nextRunAt > now) continue;
    // Only auto-tick workflows with no unapproved sensitive steps to prevent unattended side effects
    const hasSensitive = wf.steps.some((s) => s.sensitive || s.actionType === 'sensitive_mutation');
    if (hasSensitive) continue;
    await runAutomationWorkflowOnce({ uid: wf.uid, workflowId: wf.id });
    triggeredIds.push(wf.id);
  }
  return { triggered: triggeredIds.length, workflowIds: triggeredIds };
}
