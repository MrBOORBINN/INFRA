import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { redactSecrets } from '../safetyEngine';

export const EVENT_SCHEMA_VERSION = '1.0.0';

export type InfraEventDomain =
  | 'workspace.file'
  | 'git.snapshot'
  | 'git.operation'
  | 'memory.vault'
  | 'terminal.process'
  | 'job.queue'
  | 'dag.workflow'
  | 'tool.runtime'
  | 'security.scanner'
  | 'debugger.patch'
  | 'db.migration'
  | 'testing.suite'
  | 'iac.blueprint'
  | 'permission.audit'
  | 'backup.dr'
  | 'observability.metric'
  | 'system.lifecycle'
  | 'mcp'
  | 'plugin.manager'
  | 'agent.workflow'
  | 'agent.os'
  | 'automation.workflow'
  | 'browser.navigation'
  | 'workspace.package'
  | 'infra.core'
  | 'token.economy';

export interface EventEnvelope<TPayload = Record<string, any>> {
  eventId: string;
  version: string;
  domain: InfraEventDomain;
  eventType: string;
  correlationId: string;
  uid: string;
  workspaceId?: string;
  idempotencyKey?: string;
  timestamp: string;
  payload: TPayload;
}

export interface DeadLetterEvent {
  event: EventEnvelope;
  subscriberName: string;
  attempts: number;
  lastError: string;
  failedAt: string;
}

type SubscriberHandler = (event: EventEnvelope) => Promise<void> | void;

interface SubscriberEntry {
  id: string;
  name: string;
  pattern: string;
  handler: SubscriberHandler;
  maxRetries: number;
}

const DATA_DIR = path.join(process.cwd(), 'data', 'events');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
const DLQ_FILE = path.join(DATA_DIR, 'dead_letter_queue.json');
const RECENT_EVENTS_FILE = path.join(DATA_DIR, 'recent_events.json');

function sanitizePayload(input: any, depth = 0): any {
  if (depth > 6) return '[TRUNCATED_DEPTH]';
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') return redactSecrets(input).slice(0, 8000);
  if (typeof input === 'number' || typeof input === 'boolean') return input;
  if (Array.isArray(input)) return input.slice(0, 100).map((item) => sanitizePayload(item, depth + 1));
  if (typeof input === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(input)) {
      if (/secret|password|token|apiKey|privateKey|credential/i.test(k)) {
        out[k] = '[REDACTED_FIELD]';
      } else {
        out[k] = sanitizePayload(v, depth + 1);
      }
    }
    return out;
  }
  return String(input);
}

export function generateCorrelationId(prefix = 'corr'): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export class InfraEventBus {
  private subscribers: SubscriberEntry[] = [];
  private processedIdempotencyKeys = new Map<string, number>();
  private recentEvents: EventEnvelope[] = [];
  private deadLetters: DeadLetterEvent[] = [];
  private metrics = {
    publishedCount: 0,
    deliveredCount: 0,
    dedupedCount: 0,
    failedDeliveryCount: 0,
  };

  constructor() {
    this.loadPersisted();
  }

  private loadPersisted(): void {
    try {
      if (fs.existsSync(DLQ_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(DLQ_FILE, 'utf-8'));
        if (Array.isArray(parsed)) this.deadLetters = parsed.slice(-200);
      }
    } catch {}
    try {
      if (fs.existsSync(RECENT_EVENTS_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(RECENT_EVENTS_FILE, 'utf-8'));
        if (Array.isArray(parsed)) this.recentEvents = parsed.slice(-300);
      }
    } catch {}
  }

  private persistDlq(): void {
    try {
      const tmp = `${DLQ_FILE}.tmp.${crypto.randomBytes(3).toString('hex')}`;
      fs.writeFileSync(tmp, JSON.stringify(this.deadLetters.slice(-200), null, 2), 'utf-8');
      fs.renameSync(tmp, DLQ_FILE);
    } catch {}
  }

  private persistRecent(): void {
    try {
      const tmp = `${RECENT_EVENTS_FILE}.tmp.${crypto.randomBytes(3).toString('hex')}`;
      fs.writeFileSync(tmp, JSON.stringify(this.recentEvents.slice(-300), null, 2), 'utf-8');
      fs.renameSync(tmp, RECENT_EVENTS_FILE);
    } catch {}
  }

  public subscribe(
    pattern: string,
    name: string,
    handler: SubscriberHandler,
    options?: { maxRetries?: number }
  ): () => void {
    const id = `sub_${crypto.randomBytes(4).toString('hex')}`;
    this.subscribers.push({
      id,
      name,
      pattern,
      handler,
      maxRetries: Math.min(4, Math.max(0, options?.maxRetries ?? 2)),
    });
    return () => {
      this.subscribers = this.subscribers.filter((s) => s.id !== id);
    };
  }

  private matchesPattern(pattern: string, eventType: string, domain: InfraEventDomain): boolean {
    if (pattern === '*') return true;
    if (pattern.endsWith('.*')) {
      const prefix = pattern.slice(0, -2);
      return domain === prefix || eventType.startsWith(`${prefix}.`);
    }
    return pattern === eventType || pattern === domain;
  }

  private pruneIdempotencyCache(): void {
    if (this.processedIdempotencyKeys.size <= 2000) return;
    const cutoff = Date.now() - 15 * 60 * 1000;
    for (const [k, ts] of this.processedIdempotencyKeys.entries()) {
      if (ts < cutoff) this.processedIdempotencyKeys.delete(k);
    }
  }

  public validateEnvelope(envelope: Partial<EventEnvelope>): { valid: boolean; reason?: string } {
    if (!envelope.domain || typeof envelope.domain !== 'string') {
      return { valid: false, reason: 'Event domain is required.' };
    }
    if (!envelope.eventType || typeof envelope.eventType !== 'string' || !/^[a-z0-9_.-]+$/i.test(envelope.eventType)) {
      return { valid: false, reason: 'Valid eventType is required.' };
    }
    if (!envelope.uid || typeof envelope.uid !== 'string') {
      return { valid: false, reason: 'Event uid is required for tenant scoping.' };
    }
    if (envelope.payload === undefined || typeof envelope.payload !== 'object' || envelope.payload === null) {
      return { valid: false, reason: 'Event payload must be a non-null object.' };
    }
    return { valid: true };
  }

  public async publish<TPayload extends Record<string, any>>(input: {
    domain: InfraEventDomain;
    eventType: string;
    uid: string;
    workspaceId?: string;
    correlationId?: string;
    idempotencyKey?: string;
    payload: TPayload;
  }): Promise<{ delivered: boolean; deduplicated: boolean; event: EventEnvelope<TPayload> }> {
    const check = this.validateEnvelope(input);
    if (!check.valid) {
      throw new Error(`Invalid event envelope: ${check.reason}`);
    }

    if (input.idempotencyKey) {
      const scopedKey = `${input.uid}:${input.eventType}:${input.idempotencyKey}`;
      if (this.processedIdempotencyKeys.has(scopedKey)) {
        this.metrics.dedupedCount += 1;
        const placeholder: EventEnvelope<TPayload> = {
          eventId: `evt_dedup_${crypto.randomBytes(4).toString('hex')}`,
          version: EVENT_SCHEMA_VERSION,
          domain: input.domain,
          eventType: input.eventType,
          correlationId: input.correlationId || generateCorrelationId(),
          uid: input.uid,
          workspaceId: input.workspaceId,
          idempotencyKey: input.idempotencyKey,
          timestamp: new Date().toISOString(),
          payload: sanitizePayload(input.payload),
        };
        return { delivered: false, deduplicated: true, event: placeholder };
      }
      this.processedIdempotencyKeys.set(scopedKey, Date.now());
      this.pruneIdempotencyCache();
    }

    const event: EventEnvelope<TPayload> = {
      eventId: `evt_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      version: EVENT_SCHEMA_VERSION,
      domain: input.domain,
      eventType: input.eventType,
      correlationId: input.correlationId || generateCorrelationId(),
      uid: input.uid,
      workspaceId: input.workspaceId,
      idempotencyKey: input.idempotencyKey,
      timestamp: new Date().toISOString(),
      payload: sanitizePayload(input.payload),
    };

    this.metrics.publishedCount += 1;
    this.recentEvents.push(event);
    if (this.recentEvents.length > 300) {
      this.recentEvents = this.recentEvents.slice(-300);
    }
    this.persistRecent();

    const matched = this.subscribers.filter((s) => this.matchesPattern(s.pattern, event.eventType, event.domain));
    for (const sub of matched) {
      let attempt = 0;
      let succeeded = false;
      let lastError = '';
      while (attempt <= sub.maxRetries && !succeeded) {
        try {
          attempt += 1;
          await sub.handler(event);
          succeeded = true;
          this.metrics.deliveredCount += 1;
        } catch (err: any) {
          lastError = redactSecrets(err?.message || String(err));
          if (attempt <= sub.maxRetries) {
            await new Promise((r) => setTimeout(r, 15 * attempt));
          }
        }
      }
      if (!succeeded) {
        this.metrics.failedDeliveryCount += 1;
        this.deadLetters.push({
          event,
          subscriberName: sub.name,
          attempts: attempt,
          lastError,
          failedAt: new Date().toISOString(),
        });
        if (this.deadLetters.length > 200) {
          this.deadLetters = this.deadLetters.slice(-200);
        }
        this.persistDlq();
      }
    }

    return { delivered: true, deduplicated: false, event };
  }

  public getRecentEvents(uid?: string, limit = 50): EventEnvelope[] {
    const filtered = uid ? this.recentEvents.filter((e) => e.uid === uid) : this.recentEvents;
    return filtered.slice(-Math.min(200, Math.max(1, limit))).reverse();
  }

  public getDeadLetters(uid?: string): DeadLetterEvent[] {
    const filtered = uid ? this.deadLetters.filter((d) => d.event.uid === uid) : this.deadLetters;
    return filtered.slice(-100).reverse();
  }

  public clearDeadLettersForUser(uid: string): number {
    const before = this.deadLetters.length;
    this.deadLetters = this.deadLetters.filter((d) => d.event.uid !== uid);
    this.persistDlq();
    return before - this.deadLetters.length;
  }

  public getStats() {
    return {
      schemaVersion: EVENT_SCHEMA_VERSION,
      subscriberCount: this.subscribers.length,
      recentBufferSize: this.recentEvents.length,
      deadLetterCount: this.deadLetters.length,
      ...this.metrics,
    };
  }
}

export const infraEventBus = new InfraEventBus();
