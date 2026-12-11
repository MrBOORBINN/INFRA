import crypto from 'node:crypto';
import { generateCorrelationId, infraEventBus } from '../core/eventBus';
import { PersistedTaskEntity, workspaceDb } from '../core/workspaceSchema';
import { redactSecrets } from '../safetyEngine';
import { createPreEditSnapshot, rollbackToSnapshot } from './gitEngine';

export type DagTaskState =
  | 'PENDING'
  | 'QUEUED'
  | 'RUNNING'
  | 'VALIDATING'
  | 'COMPLETED'
  | 'FAILED'
  | 'CANCELLED'
  | 'ROLLBACK_REQUIRED';

export interface DagTaskDefinition {
  taskId: string;
  parentTaskId?: string;
  dependencies: string[];
  assignedAgent: string;
  inputContext: Record<string, any>;
  expectedOutput: string;
  priority?: number;
  maxRetries?: number;
}

export interface DagTaskRecord extends DagTaskDefinition {
  status: DagTaskState;
  retryCount: number;
  maxRetries: number;
  output?: any;
  validationResult?: { ok: boolean; details: string };
  error?: string;
  startedAt?: string;
  completedAt?: string;
}

export interface DagWorkflowRecord {
  workflowId: string;
  uid: string;
  workspaceId: string;
  goal: string;
  correlationId: string;
  preRunSnapshotId?: string;
  status: 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED' | 'ROLLBACK_REQUIRED';
  tasks: DagTaskRecord[];
  createdAt: string;
  updatedAt: string;
}

export type DagAgentExecutor = (
  task: DagTaskRecord,
  context: {
    uid: string;
    workspaceId: string;
    completedOutputs: Record<string, any>;
  }
) => Promise<{
  output: any;
  validate?: () => Promise<{ ok: boolean; details: string }> | { ok: boolean; details: string };
}>;

const dagWorkflowStore = new Map<string, DagWorkflowRecord>();
const agentExecutors = new Map<string, DagAgentExecutor>();

agentExecutors.set('planner', async (task) => ({
  output: { planSummary: `Planned task ${task.taskId}`, input: task.inputContext },
  validate: () => ({ ok: true, details: 'Plan artifact present' }),
}));

export function registerDagAgentExecutor(agentName: string, executor: DagAgentExecutor): void {
  agentExecutors.set(agentName, executor);
}

export function validateDagGraph(tasks: DagTaskDefinition[]): {
  valid: boolean;
  topologicalOrder: string[];
  error?: string;
} {
  const byId = new Map<string, DagTaskDefinition>();
  for (const t of tasks) {
    if (!t.taskId || byId.has(t.taskId)) {
      return { valid: false, topologicalOrder: [], error: `Duplicate or empty taskId "${t.taskId}".` };
    }
    byId.set(t.taskId, t);
  }

  for (const t of tasks) {
    for (const dep of t.dependencies || []) {
      if (!byId.has(dep)) {
        return { valid: false, topologicalOrder: [], error: `Task "${t.taskId}" depends on missing task "${dep}".` };
      }
      if (dep === t.taskId) {
        return { valid: false, topologicalOrder: [], error: `Task "${t.taskId}" cannot depend on itself.` };
      }
    }
  }

  // Kahn's topological sort for cycle detection
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const t of tasks) {
    inDegree.set(t.taskId, (t.dependencies || []).length);
    for (const dep of t.dependencies || []) {
      const list = dependents.get(dep) || [];
      list.push(t.taskId);
      dependents.set(dep, list);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  const order: string[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    order.push(cur);
    for (const next of dependents.get(cur) || []) {
      const nextDeg = (inDegree.get(next) || 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  if (order.length !== tasks.length) {
    return { valid: false, topologicalOrder: [], error: 'Cyclic dependency detected in DAG task graph.' };
  }
  return { valid: true, topologicalOrder: order };
}

function persistDagTask(uid: string, workspaceId: string, workflowId: string, t: DagTaskRecord): void {
  const docId = `${workflowId}_${t.taskId}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  const now = new Date().toISOString();
  const entity: PersistedTaskEntity = {
    id: docId,
    uid,
    workspaceId,
    parentTaskId: t.parentTaskId,
    assignedAgent: t.assignedAgent,
    status: t.status,
    dependencies: [...t.dependencies],
    payload: { ...t.inputContext, expectedOutput: t.expectedOutput, workflowId },
    retryCount: t.retryCount,
    maxRetries: t.maxRetries,
    validationResult: t.validationResult,
    error: t.error,
    createdAt: t.startedAt || now,
    updatedAt: now,
  };
  workspaceDb.tasks.set(docId, entity);
}

export function createDagWorkflow(params: {
  uid: string;
  workspaceId?: string;
  goal: string;
  tasks: DagTaskDefinition[];
  correlationId?: string;
}): DagWorkflowRecord {
  const workspaceId = params.workspaceId || 'default';
  const validation = validateDagGraph(params.tasks);
  if (!validation.valid) {
    throw new Error(validation.error || 'Invalid DAG workflow.');
  }

  const now = new Date().toISOString();
  const workflowId = `dag_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  const workflow: DagWorkflowRecord = {
    workflowId,
    uid: params.uid,
    workspaceId,
    goal: params.goal.slice(0, 500),
    correlationId: params.correlationId || generateCorrelationId('dag'),
    status: 'PENDING',
    tasks: params.tasks.map((t) => ({
      ...t,
      dependencies: [...(t.dependencies || [])],
      status: 'PENDING',
      retryCount: 0,
      maxRetries: Math.min(3, Math.max(0, t.maxRetries ?? 1)),
    })),
    createdAt: now,
    updatedAt: now,
  };

  for (const t of workflow.tasks) {
    persistDagTask(params.uid, workspaceId, workflowId, t);
  }
  dagWorkflowStore.set(workflowId, workflow);
  return workflow;
}

export async function executeDagWorkflow(params: {
  uid: string;
  workflowId: string;
  createSafetySnapshot?: boolean;
  customExecutors?: Record<string, DagAgentExecutor>;
}): Promise<DagWorkflowRecord> {
  const wf = dagWorkflowStore.get(params.workflowId);
  if (!wf || wf.uid !== params.uid) {
    throw new Error('DAG workflow not found.');
  }

  if (params.createSafetySnapshot) {
    try {
      const snap = await createPreEditSnapshot({
        uid: wf.uid,
        workspaceId: wf.workspaceId,
        reason: `DAG pre-run: ${wf.goal.slice(0, 80)}`,
      });
      wf.preRunSnapshotId = snap.id;
    } catch {}
  }

  wf.status = 'RUNNING';
  wf.updatedAt = new Date().toISOString();

  await infraEventBus.publish({
    domain: 'dag.workflow',
    eventType: 'dag.workflow.started',
    uid: wf.uid,
    workspaceId: wf.workspaceId,
    correlationId: wf.correlationId,
    payload: { workflowId: wf.workflowId, taskCount: wf.tasks.length },
  });

  const taskMap = new Map(wf.tasks.map((t) => [t.taskId, t]));
  const completedOutputs: Record<string, any> = {};

  while (true) {
    if ((wf.status as string) === 'CANCELLED') break;

    // Select all ready tasks whose dependencies ALL completed & passed validation
    const ready = wf.tasks
      .filter((t) => {
        if (t.status !== 'PENDING') return false;
        return t.dependencies.every((depId) => {
          const dep = taskMap.get(depId);
          return dep && dep.status === 'COMPLETED' && dep.validationResult?.ok === true;
        });
      })
      .sort((a, b) => (b.priority ?? 5) - (a.priority ?? 5));

    if (ready.length === 0) break;

    for (const r of ready) {
      r.status = 'QUEUED';
      persistDagTask(wf.uid, wf.workspaceId, wf.workflowId, r);
    }

    // Execute ready wave concurrently
    await Promise.all(
      ready.map(async (task) => {
        const execFn = params.customExecutors?.[task.assignedAgent] || agentExecutors.get(task.assignedAgent);
        if (!execFn) {
          task.status = 'FAILED';
          task.error = `No executor registered for agent "${task.assignedAgent}".`;
          persistDagTask(wf.uid, wf.workspaceId, wf.workflowId, task);
          return;
        }

        let attempt = 0;
        let done = false;
        while (!done) {
          if ((wf.status as string) === 'CANCELLED') {
            task.status = 'CANCELLED';
            break;
          }
          task.status = 'RUNNING';
          task.startedAt = task.startedAt || new Date().toISOString();
          persistDagTask(wf.uid, wf.workspaceId, wf.workflowId, task);

          try {
            const res = await execFn(task, {
              uid: wf.uid,
              workspaceId: wf.workspaceId,
              completedOutputs: { ...completedOutputs },
            });
            task.status = 'VALIDATING';
            persistDagTask(wf.uid, wf.workspaceId, wf.workflowId, task);

            const val = res.validate ? await res.validate() : { ok: true, details: 'Validated' };
            task.validationResult = val;
            if (!val.ok) {
              throw new Error(`Validation failed: ${val.details}`);
            }
            task.output = res.output;
            completedOutputs[task.taskId] = res.output;
            task.status = 'COMPLETED';
            task.completedAt = new Date().toISOString();
            done = true;
          } catch (err: any) {
            task.error = redactSecrets(err?.message || String(err));
            if (attempt < task.maxRetries) {
              attempt += 1;
              task.retryCount = attempt;
              await new Promise((r) => setTimeout(r, 25 * attempt));
            } else {
              task.status = wf.preRunSnapshotId ? 'ROLLBACK_REQUIRED' : 'FAILED';
              task.completedAt = new Date().toISOString();
              done = true;
            }
          }
          persistDagTask(wf.uid, wf.workspaceId, wf.workflowId, task);
        }
      })
    );

    // Stop scheduling further waves if any node failed / needs rollback
    if (wf.tasks.some((t) => t.status === 'FAILED' || t.status === 'ROLLBACK_REQUIRED')) {
      break;
    }
  }

  const needsRollback = wf.tasks.some((t) => t.status === 'ROLLBACK_REQUIRED');
  const anyFailed = wf.tasks.some((t) => t.status === 'FAILED');

  if (needsRollback && wf.preRunSnapshotId) {
    wf.status = 'ROLLBACK_REQUIRED';
    await rollbackToSnapshot({
      uid: wf.uid,
      workspaceId: wf.workspaceId,
      snapshotId: wf.preRunSnapshotId,
    }).catch(() => {});
  } else if (anyFailed) {
    wf.status = 'FAILED';
  } else if (wf.tasks.every((t) => t.status === 'COMPLETED')) {
    wf.status = 'COMPLETED';
  }

  wf.updatedAt = new Date().toISOString();
  await infraEventBus.publish({
    domain: 'dag.workflow',
    eventType: `dag.workflow.${wf.status.toLowerCase()}`,
    uid: wf.uid,
    workspaceId: wf.workspaceId,
    correlationId: wf.correlationId,
    payload: {
      workflowId: wf.workflowId,
      status: wf.status,
      completedCount: wf.tasks.filter((t) => t.status === 'COMPLETED').length,
      totalCount: wf.tasks.length,
    },
  });

  return wf;
}

export function getDagWorkflow(uid: string, workflowId: string): DagWorkflowRecord | null {
  const wf = dagWorkflowStore.get(workflowId);
  if (!wf || wf.uid !== uid) return null;
  return wf;
}

export function listDagWorkflows(uid: string): DagWorkflowRecord[] {
  return Array.from(dagWorkflowStore.values())
    .filter((w) => w.uid === uid)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}
