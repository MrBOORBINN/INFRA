import crypto from 'node:crypto';
import { generateCorrelationId, infraEventBus } from '../core/eventBus';
import { PersistedJobEntity, workspaceDb } from '../core/workspaceSchema';
import { checkAndConsumeWorkspaceBudget } from '../quotaManager';
import { redactSecrets } from '../safetyEngine';

export type JobHandlerFn = (job: PersistedJobEntity) => Promise<any>;

class PersistentJobQueueEngine {
  private handlers = new Map<string, JobHandlerFn>();
  private activeCount = 0;
  private readonly maxConcurrency = 3;
  private drainScheduled = false;

  constructor() {
    this.registerDefaultHandlers();
  }

  private registerDefaultHandlers(): void {
    this.registerHandler('noop_echo', async (job) => ({ echoed: job.payload, at: new Date().toISOString() }));
  }

  public registerHandler(jobType: string, handler: JobHandlerFn): void {
    this.handlers.set(jobType, handler);
  }

  public recoverInterruptedJobs(): { requeued: number } {
    let requeued = 0;
    for (const id of workspaceDb.jobs.listIds()) {
      const job = workspaceDb.jobs.get(id);
      if (job && job.status === 'RUNNING') {
        job.status = 'QUEUED';
        job.nextRunAt = Date.now();
        job.updatedAt = new Date().toISOString();
        workspaceDb.jobs.set(id, job);
        requeued += 1;
      }
    }
    if (requeued > 0) this.scheduleDrain();
    return { requeued };
  }

  public enqueue(params: {
    uid: string;
    workspaceId?: string;
    jobType: string;
    payload: Record<string, any>;
    priority?: number;
    maxAttempts?: number;
    idempotencyKey?: string;
    correlationId?: string;
  }): { job: PersistedJobEntity; deduplicated: boolean } {
    const workspaceId = params.workspaceId || 'default';
    if (!this.handlers.has(params.jobType)) {
      throw new Error(`No handler registered for jobType "${params.jobType}".`);
    }

    if (params.idempotencyKey) {
      const existing = workspaceDb
        .listByUser(workspaceDb.jobs, params.uid, 500)
        .find((j) => j.idempotencyKey === params.idempotencyKey && j.jobType === params.jobType);
      if (existing) {
        return { job: existing, deduplicated: true };
      }
    }

    const budget = checkAndConsumeWorkspaceBudget(params.uid, workspaceId, 'job');
    if (!budget.allowed) {
      throw new Error(budget.reason || 'Workspace job queue budget exceeded.');
    }

    const now = new Date().toISOString();
    const job: PersistedJobEntity = {
      id: `job_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      uid: params.uid,
      workspaceId,
      jobType: params.jobType,
      idempotencyKey: params.idempotencyKey,
      status: 'QUEUED',
      priority: Math.min(10, Math.max(1, params.priority ?? 5)),
      attempts: 0,
      maxAttempts: Math.min(5, Math.max(1, params.maxAttempts ?? 3)),
      nextRunAt: Date.now(),
      payload: params.payload || {},
      correlationId: params.correlationId || generateCorrelationId('job'),
      createdAt: now,
      updatedAt: now,
    };

    workspaceDb.jobs.set(job.id, job);
    void infraEventBus
      .publish({
        domain: 'job.queue',
        eventType: 'job.queued',
        uid: params.uid,
        workspaceId,
        correlationId: job.correlationId,
        payload: { jobId: job.id, jobType: job.jobType, priority: job.priority },
      })
      .catch(() => {});

    this.scheduleDrain();
    return { job, deduplicated: false };
  }

  public cancelJob(uid: string, jobId: string): PersistedJobEntity | null {
    const job = workspaceDb.jobs.get(jobId);
    if (!job || job.uid !== uid) return null;
    if (job.status === 'PENDING' || job.status === 'QUEUED') {
      job.status = 'CANCELLED';
      job.updatedAt = new Date().toISOString();
      workspaceDb.jobs.set(job.id, job);
    }
    return job;
  }

  public getJob(uid: string, jobId: string): PersistedJobEntity | null {
    const job = workspaceDb.jobs.get(jobId);
    if (!job || job.uid !== uid) return null;
    return job;
  }

  public listJobs(uid: string, workspaceId?: string): PersistedJobEntity[] {
    const all = workspaceId
      ? workspaceDb.listByWorkspace(workspaceDb.jobs, uid, workspaceId, 200)
      : workspaceDb.listByUser(workspaceDb.jobs, uid, 200);
    return all.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  public async drainOnce(): Promise<number> {
    let executed = 0;
    const nowMs = Date.now();
    const candidates: PersistedJobEntity[] = [];
    for (const id of workspaceDb.jobs.listIds()) {
      const j = workspaceDb.jobs.get(id);
      if (j && j.status === 'QUEUED' && j.nextRunAt <= nowMs) {
        candidates.push(j);
      }
    }
    candidates.sort((a, b) => b.priority - a.priority || new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    const slots = Math.max(0, this.maxConcurrency - this.activeCount);
    const batch = candidates.slice(0, slots);
    await Promise.all(batch.map((job) => this.executeSingleJob(job).then(() => { executed += 1; })));
    return executed;
  }

  private scheduleDrain(): void {
    if (this.drainScheduled) return;
    this.drainScheduled = true;
    setTimeout(async () => {
      this.drainScheduled = false;
      try {
        await this.drainOnce();
      } catch {}
      const stillQueued = workspaceDb.jobs.listIds().some((id) => {
        const j = workspaceDb.jobs.get(id);
        return j?.status === 'QUEUED';
      });
      if (stillQueued) {
        setTimeout(() => this.scheduleDrain(), 100);
      }
    }, 10);
  }

  private async executeSingleJob(job: PersistedJobEntity): Promise<void> {
    const handler = this.handlers.get(job.jobType);
    if (!handler) return;
    this.activeCount += 1;
    job.status = 'RUNNING';
    job.attempts += 1;
    job.updatedAt = new Date().toISOString();
    workspaceDb.jobs.set(job.id, job);

    try {
      const result = await handler(job);
      const latest = workspaceDb.jobs.get(job.id);
      if (latest && latest.status === 'CANCELLED') return;

      job.status = 'COMPLETED';
      job.result = result;
      job.error = undefined;
      job.updatedAt = new Date().toISOString();
      workspaceDb.jobs.set(job.id, job);

      await infraEventBus.publish({
        domain: 'job.queue',
        eventType: 'job.completed',
        uid: job.uid,
        workspaceId: job.workspaceId,
        correlationId: job.correlationId,
        payload: { jobId: job.id, jobType: job.jobType, attempts: job.attempts },
      });
    } catch (err: any) {
      const msg = redactSecrets(err?.message || String(err));
      job.error = msg;
      job.updatedAt = new Date().toISOString();
      if (job.attempts >= job.maxAttempts) {
        job.status = 'DEAD_LETTER';
        workspaceDb.jobs.set(job.id, job);
        await infraEventBus.publish({
          domain: 'job.queue',
          eventType: 'job.dead_letter',
          uid: job.uid,
          workspaceId: job.workspaceId,
          correlationId: job.correlationId,
          payload: { jobId: job.id, jobType: job.jobType, attempts: job.attempts, error: msg },
        });
      } else {
        job.status = 'QUEUED';
        job.nextRunAt = Date.now() + Math.pow(2, job.attempts) * 50;
        workspaceDb.jobs.set(job.id, job);
        this.scheduleDrain();
      }
    } finally {
      this.activeCount = Math.max(0, this.activeCount - 1);
    }
  }

  public getStats() {
    let queued = 0;
    let running = 0;
    let completed = 0;
    let deadLetter = 0;
    for (const id of workspaceDb.jobs.listIds()) {
      const j = workspaceDb.jobs.get(id);
      if (!j) continue;
      if (j.status === 'QUEUED' || j.status === 'PENDING') queued += 1;
      else if (j.status === 'RUNNING') running += 1;
      else if (j.status === 'COMPLETED') completed += 1;
      else if (j.status === 'DEAD_LETTER') deadLetter += 1;
    }
    return {
      registeredHandlers: Array.from(this.handlers.keys()),
      activeWorkers: this.activeCount,
      maxConcurrency: this.maxConcurrency,
      queued,
      running,
      completed,
      deadLetter,
    };
  }
}

export const persistentJobQueue = new PersistentJobQueueEngine();
