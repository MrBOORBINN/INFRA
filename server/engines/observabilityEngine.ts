import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { infraEventBus, generateCorrelationId } from '../core/eventBus';
import { redactSecrets } from '../safetyEngine';

export interface TraceSpan {
  spanId: string;
  correlationId: string;
  operation: string;
  uid: string;
  workspaceId?: string;
  startedAt: string;
  endedAt?: string;
  durationMs?: number;
  status: 'ok' | 'error';
  metadata?: Record<string, any>;
}

export interface MetricCounter {
  name: string;
  value: number;
  labels?: Record<string, string>;
}

const LOG_DIR = path.join(process.cwd(), 'data', 'observability');
if (!fs.existsSync(LOG_DIR)) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}
const TRACE_LOG_FILE = path.join(LOG_DIR, 'traces.json');

class ObservabilityEngine {
  private counters = new Map<string, number>();
  private latencies = new Map<string, number[]>();
  private traces: TraceSpan[] = [];
  private alerts: Array<{ id: string; severity: 'warn' | 'critical'; message: string; timestamp: string }> = [];

  constructor() {
    this.loadTraces();
    infraEventBus.subscribe('*', 'observability-tracker', (evt) => {
      this.incrementCounter(`events.${evt.domain}`);
      this.incrementCounter(`events.type.${evt.eventType}`);
    });
  }

  private loadTraces(): void {
    try {
      if (fs.existsSync(TRACE_LOG_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(TRACE_LOG_FILE, 'utf-8'));
        if (Array.isArray(parsed)) this.traces = parsed.slice(-300);
      }
    } catch {}
  }

  private persistTraces(): void {
    try {
      const tmp = `${TRACE_LOG_FILE}.tmp.${crypto.randomBytes(3).toString('hex')}`;
      fs.writeFileSync(tmp, JSON.stringify(this.traces.slice(-300), null, 2), 'utf-8');
      fs.renameSync(tmp, TRACE_LOG_FILE);
    } catch {}
  }

  public incrementCounter(name: string, delta = 1): void {
    this.counters.set(name, (this.counters.get(name) || 0) + delta);
  }

  public recordLatency(operation: string, durationMs: number): void {
    const arr = this.latencies.get(operation) || [];
    arr.push(Math.max(0, durationMs));
    if (arr.length > 200) arr.shift();
    this.latencies.set(operation, arr);
    if (durationMs > 15_000) {
      this.raiseAlert('warn', `High latency observed for ${operation}: ${durationMs}ms`);
    }
  }

  public raiseAlert(severity: 'warn' | 'critical', message: string): void {
    this.alerts.push({
      id: `alt_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
      severity,
      message: redactSecrets(message).slice(0, 400),
      timestamp: new Date().toISOString(),
    });
    if (this.alerts.length > 100) this.alerts.shift();
  }

  public startSpan(params: {
    operation: string;
    uid: string;
    workspaceId?: string;
    correlationId?: string;
    metadata?: Record<string, any>;
  }): TraceSpan {
    const span: TraceSpan = {
      spanId: `sp_${crypto.randomBytes(4).toString('hex')}`,
      correlationId: params.correlationId || generateCorrelationId(),
      operation: params.operation,
      uid: params.uid,
      workspaceId: params.workspaceId,
      startedAt: new Date().toISOString(),
      status: 'ok',
      metadata: params.metadata ? JSON.parse(redactSecrets(JSON.stringify(params.metadata))) : undefined,
    };
    return span;
  }

  public endSpan(span: TraceSpan, status: 'ok' | 'error' = 'ok', extraMetadata?: Record<string, any>): TraceSpan {
    const endMs = Date.now();
    const startMs = new Date(span.startedAt).getTime();
    span.endedAt = new Date(endMs).toISOString();
    span.durationMs = Math.max(0, endMs - startMs);
    span.status = status;
    if (extraMetadata) {
      span.metadata = {
        ...(span.metadata || {}),
        ...JSON.parse(redactSecrets(JSON.stringify(extraMetadata))),
      };
    }
    this.recordLatency(span.operation, span.durationMs);
    this.incrementCounter(`op.${span.operation}.${status}`);
    this.traces.push(span);
    if (this.traces.length > 300) {
      this.traces = this.traces.slice(-300);
    }
    this.persistTraces();
    return span;
  }

  public async measureOperation<T>(
    params: {
      operation: string;
      uid: string;
      workspaceId?: string;
      correlationId?: string;
      metadata?: Record<string, any>;
    },
    fn: (correlationId: string) => Promise<T>
  ): Promise<T> {
    const span = this.startSpan(params);
    try {
      const out = await fn(span.correlationId);
      this.endSpan(span, 'ok');
      return out;
    } catch (err: any) {
      this.endSpan(span, 'error', { error: err?.message || String(err) });
      throw err;
    }
  }

  public getMetricsSnapshot() {
    const latencySummary: Record<string, { count: number; avgMs: number; maxMs: number; p95Ms: number }> = {};
    for (const [op, samples] of this.latencies.entries()) {
      if (samples.length === 0) continue;
      const sorted = [...samples].sort((a, b) => a - b);
      const sum = sorted.reduce((a, b) => a + b, 0);
      const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
      latencySummary[op] = {
        count: sorted.length,
        avgMs: Math.round(sum / sorted.length),
        maxMs: sorted[sorted.length - 1],
        p95Ms: sorted[p95Idx],
      };
    }

    return {
      counters: Object.fromEntries(this.counters.entries()),
      latencies: latencySummary,
      alerts: this.alerts.slice(-25).reverse(),
      recentTracesCount: this.traces.length,
      eventBus: infraEventBus.getStats(),
      processMemoryMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      uptimeSec: Math.round(process.uptime()),
    };
  }

  public getRecentTraces(uid?: string, limit = 50): TraceSpan[] {
    const list = uid ? this.traces.filter((t) => t.uid === uid) : this.traces;
    return list.slice(-Math.min(150, Math.max(1, limit))).reverse();
  }
}

export const observabilityEngine = new ObservabilityEngine();
