import fs from 'fs';
import path from 'path';
import crypto from 'node:crypto';
import { UserUsageSummary } from '../src/types';
import { InfraModelMode, ProviderId } from './infraConfig';
import { isSystemOwnerEmail } from './httpSecurity';
import { workspaceDb, TokenTransactionEntity } from './core/workspaceSchema';

import { computeTurnTokenBreakdown } from './modelRegistry';

export type TokenTransactionCategory =
  | 'INITIAL_GRANT'
  | 'CONTINUOUS_REFILL'
  | 'CHAT_USAGE'
  | 'CODING_USAGE'
  | 'TOOL_USAGE'
  | 'MODEL_USAGE'
  | 'REFUND'
  | 'ADMIN_ADJUSTMENT';

export type TokenTransactionStatus = 'completed' | 'refunded' | 'failed';

export interface TokenTransactionRecord {
  transactionId: string;
  uid: string;
  type: TokenTransactionCategory;
  amount: number;
  previousBalance: number;
  newBalance: number;
  timestamp: string;
  requestId?: string;
  status: TokenTransactionStatus;
  description?: string;
  metadata?: Record<string, any>;
}

export interface InfraUsageLedgerRecord {
  id: string;
  uid: string;
  provider: ProviderId;
  modelId: string;
  modelTier: InfraModelMode;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  creditsCharged?: number;
  inputTokenCost?: number;
  outputTokenCost?: number;
  toolCost?: number;
  toolsUsed?: string[];
  ttftMs: number;
  latencyMs: number;
  estimatedCostUsd: number;
  usedVision: boolean;
  usedTools: boolean;
  conversationId?: string;
  requestId?: string;
  timestamp: number;
}

export interface AgentTokenUsageStats {
  agentName: string;
  requests: number;
  tokensUsed: number;
  creditsSpent: number;
  dailyLimit: number;
  lastUsedAt: string;
}

export interface PersistedUsageBucket {
  userId: string;
  tier: 'guest' | 'free' | 'pro' | 'owner';
  initialGrantIssued?: boolean;
  creditsRemaining: number;
  creditsAllocated: number;
  creditsRefillAt: number;
  lastRefillAt: number;
  lastAccrualAt?: number;
  accrualRemainder?: number;
  refillCooldownMs: number;
  refillAmount: number;
  totalCreditsSpent: number;
  dailyQuotaLimit: number;
  dailyQuotaUsed: number;
  refillTimestamp: number;
  dailyRequestsUsed: number;
  dailyRequestLimit: number;
  dailyTokensUsed: number;
  dailyTokenLimit: number;
  monthlyTokensUsed: number;
  monthlyTokenLimit: number;
  monthResetAt: number;
  visionRequestsUsed: number;
  visionDailyLimit: number;
  toolCallsUsed: number;
  toolDailyLimit: number;
  totalRequests: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  estimatedCostUsdTotal: number;
  lastProvider?: string;
  lastModel?: string;
  lastLatencyMs?: number;
  agentUsage?: Record<string, AgentTokenUsageStats>;
  conversationUsage: Record<string, number>;
  updatedAt: string;
}

export interface QuotaReservation {
  reservationId: string;
  uid: string;
  reservedUnits: number;
  reservedCredits: number;
  balanceBeforeReserve?: number;
  deductCredit: boolean;
  isOwner: boolean;
  createdAt: number;
  settled: boolean;
  released: boolean;
}



const DATA_DIR = path.join(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
const USAGE_FILE = path.join(DATA_DIR, 'infra_usage_ledger.json');
const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH_MS = 30 * DAY_MS;

export const DEFAULT_USER_TOKEN_ALLOCATION = 500;
export const DEFAULT_SHORT_REFILL_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes default short auto-refill
export const DEFAULT_FULL_RECOVERY_MS = 6 * 60 * 60 * 1000; // 6 hours max full recovery from 0 to 500
export const TOKEN_REFILL_MIN_MS = 5 * 60 * 1000; // 5 minutes
export const TOKEN_REFILL_MAX_MS = 6 * 60 * 60 * 1000; // 6 hours max recovery window
export const DEFAULT_AGENT_DAILY_CREDIT_LIMIT = 250;

export function getDefaultInitialCredits(isAnonymous: boolean = false): number {
  if (isAnonymous) {
    const rawGuest = Number(process.env.INFRA_GUEST_INITIAL_CREDITS ?? 10);
    return Number.isFinite(rawGuest) ? Math.max(1, Math.round(rawGuest)) : 10;
  }
  const raw = Number(process.env.INFRA_DEFAULT_USER_CREDITS ?? DEFAULT_USER_TOKEN_ALLOCATION);
  return Number.isFinite(raw) ? Math.max(1, Math.round(raw)) : DEFAULT_USER_TOKEN_ALLOCATION;
}

export function getCreditRefillAmount(): number {
  const raw = Number(
    process.env.INFRA_CREDIT_REFILL_AMOUNT ?? process.env.INFRA_DEFAULT_USER_CREDITS ?? DEFAULT_USER_TOKEN_ALLOCATION
  );
  return Number.isFinite(raw) ? Math.max(1, Math.round(raw)) : DEFAULT_USER_TOKEN_ALLOCATION;
}

export function getTokenRefillWindowMs(): number {
  const explicitRaw = process.env.INFRA_TOKEN_REFILL_COOLDOWN_MS ?? process.env.INFRA_CREDIT_REFILL_COOLDOWN_MS;
  if (explicitRaw !== undefined && explicitRaw !== '') {
    const parsed = Number(explicitRaw);
    if (Number.isFinite(parsed)) return Math.max(100, Math.round(parsed));
  }
  return DEFAULT_SHORT_REFILL_INTERVAL_MS;
}

export function getCreditRefillCooldownMs(): number {
  return getTokenRefillWindowMs();
}

export function getContinuousFullRecoveryMs(): number {
  const raw = Number(process.env.INFRA_TOKEN_FULL_RECOVERY_MS ?? DEFAULT_FULL_RECOVERY_MS);
  if (Number.isFinite(raw) && raw >= 100) {
    return Math.round(raw);
  }
  return DEFAULT_FULL_RECOVERY_MS;
}

export function getContinuousRefillRatePerMs(capacity: number = getCreditRefillAmount()): number {
  const explicitRatePerMin = Number(process.env.INFRA_TOKEN_REFILL_RATE_PER_MINUTE);
  if (Number.isFinite(explicitRatePerMin) && explicitRatePerMin > 0) {
    return explicitRatePerMin / 60_000;
  }
  const recoveryMs = getContinuousFullRecoveryMs();
  return Math.max(1, capacity) / recoveryMs;
}

export function getContinuousRefillConfig(capacity: number = getCreditRefillAmount()) {
  const safeCapacity = Math.max(1, Math.round(capacity));
  const ratePerMs = getContinuousRefillRatePerMs(safeCapacity);
  const fullRecoveryMs = Math.max(100, Math.round(safeCapacity / ratePerMs));
  return {
    capacity: safeCapacity,
    fullRecoveryMs,
    ratePerMs,
    ratePerSecond: Number((ratePerMs * 1000).toFixed(6)),
    ratePerMinute: Number((ratePerMs * 60_000).toFixed(4)),
  };
}

export function formatRefillCountdownHHMMSS(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '00:00:00';
  const totalSeconds = Math.max(1, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function buildCreditsExhaustedMessage(refillAt: number, now: number = Date.now()): string {
  const remainingMs = Math.max(0, refillAt - now);
  return `Your INFRA credits are exhausted. Your next refill is in ${formatRefillCountdownHHMMSS(remainingMs)}.`;
}

function safeIntQuota(raw: string | undefined, fallback: number, min: number): number {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  const num = Number(trimmed);
  return Number.isFinite(num) ? Math.max(min, Math.round(num)) : fallback;
}

const DEFAULT_DAILY_UNITS = safeIntQuota(process.env.INFRA_USER_DAILY_QUOTA, 2000, 100);
const DEFAULT_DAILY_REQUEST_LIMIT = safeIntQuota(process.env.INFRA_DAILY_REQUEST_LIMIT, 500, 20);
const DEFAULT_DAILY_TOKEN_LIMIT = safeIntQuota(process.env.INFRA_DAILY_TOKEN_LIMIT, 250_000, 10_000);
const DEFAULT_MONTHLY_TOKEN_LIMIT = safeIntQuota(process.env.INFRA_MONTHLY_TOKEN_LIMIT, 2_500_000, 50_000);
const DEFAULT_DAILY_VISION_LIMIT = safeIntQuota(process.env.INFRA_DAILY_VISION_LIMIT, 50, 5);
const DEFAULT_DAILY_TOOL_LIMIT = safeIntQuota(process.env.INFRA_DAILY_TOOL_LIMIT, 200, 10);

function getGuestDailyRequestLimit(): number {
  return safeIntQuota(process.env.INFRA_GUEST_DAILY_REQUEST_LIMIT, 10, 1);
}

function getGuestDailyTokenLimit(): number {
  return safeIntQuota(process.env.INFRA_GUEST_DAILY_TOKEN_LIMIT, 25_000, 1000);
}

const userBuckets = new Map<string, PersistedUsageBucket>();
const ledgerEntries: InfraUsageLedgerRecord[] = [];
const tokenTransactions: TokenTransactionRecord[] = [];
const activeReservations = new Map<string, QuotaReservation>();

export function recordTokenTransaction(input: {
  uid: string;
  type: TokenTransactionCategory;
  amount: number;
  previousBalance: number;
  newBalance: number;
  requestId?: string;
  status?: TokenTransactionStatus;
  description?: string;
  metadata?: Record<string, any>;
}): TokenTransactionRecord {
  const safeUid = (input.uid || 'anonymous').trim() || 'anonymous';
  const txId = `tx_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const rec: TokenTransactionRecord = {
    transactionId: txId,
    uid: safeUid,
    type: input.type,
    amount: Math.round(input.amount),
    previousBalance: Math.max(0, Math.round(input.previousBalance)),
    newBalance: Math.max(0, Math.round(input.newBalance)),
    timestamp: new Date().toISOString(),
    requestId: input.requestId,
    status: input.status || 'completed',
    description: input.description,
    metadata: input.metadata,
  };
  tokenTransactions.push(rec);
  if (tokenTransactions.length > 3000) {
    tokenTransactions.splice(0, tokenTransactions.length - 3000);
  }
  const entity: TokenTransactionEntity = {
    id: txId,
    ...rec,
  };
  try {
    workspaceDb.tokenTransactions.set(txId, entity);
  } catch {}
  return rec;
}

export function getUserTokenTransactions(uid: string, limit: number = 50): TokenTransactionRecord[] {
  const safeUid = (uid || 'anonymous').trim() || 'anonymous';
  const bounded = Math.min(200, Math.max(1, limit));
  const local = tokenTransactions.filter((t) => t.uid === safeUid);
  if (local.length > 0) {
    return local.slice(-bounded).reverse();
  }
  return workspaceDb
    .listByUser(workspaceDb.tokenTransactions, safeUid, bounded)
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
}

function normalizeBucketDefaults(
  uid: string,
  raw: Partial<PersistedUsageBucket>,
  owner: boolean,
  isAnonymous: boolean = false
): PersistedUsageBucket {
  const now = Date.now();
  const initialCredits = getDefaultInitialCredits(isAnonymous);
  const refillAmt = isAnonymous ? initialCredits : getCreditRefillAmount();
  const cooldownMs = getCreditRefillCooldownMs();
  const tier: PersistedUsageBucket['tier'] = owner
    ? 'owner'
    : isAnonymous
    ? 'guest'
    : raw.tier && raw.tier !== 'owner' && raw.tier !== 'guest'
    ? raw.tier
    : 'free';

  const guestReqLimit = getGuestDailyRequestLimit();
  const guestTokLimit = getGuestDailyTokenLimit();

  const initialCreditsRemaining =
    typeof raw.creditsRemaining === 'number' && Number.isFinite(raw.creditsRemaining)
      ? Math.max(0, Math.round(raw.creditsRemaining))
      : initialCredits;

  return {
    userId: uid,
    tier,
    initialGrantIssued:
      typeof raw.initialGrantIssued === 'boolean'
        ? raw.initialGrantIssued
        : Boolean((raw.totalCreditsSpent && raw.totalCreditsSpent > 0) || (raw.totalRequests && raw.totalRequests > 0) || raw.creditsRemaining !== undefined),
    creditsRemaining: initialCreditsRemaining,
    creditsAllocated:
      typeof raw.creditsAllocated === 'number' && raw.creditsAllocated > 0
        ? Math.round(raw.creditsAllocated)
        : initialCredits,
    creditsRefillAt:
      typeof raw.creditsRefillAt === 'number' && Number.isFinite(raw.creditsRefillAt)
        ? Math.max(0, Math.round(raw.creditsRefillAt))
        : 0,
    lastRefillAt:
      typeof raw.lastRefillAt === 'number' && Number.isFinite(raw.lastRefillAt)
        ? Math.max(0, Math.round(raw.lastRefillAt))
        : 0,
    lastAccrualAt:
      typeof raw.lastAccrualAt === 'number' && Number.isFinite(raw.lastAccrualAt)
        ? Math.max(0, Math.round(raw.lastAccrualAt))
        : initialCreditsRemaining < refillAmt
        ? now
        : 0,
    accrualRemainder:
      typeof raw.accrualRemainder === 'number' && Number.isFinite(raw.accrualRemainder)
        ? Math.max(0, Math.min(1, raw.accrualRemainder))
        : 0,
    refillCooldownMs:
      typeof raw.refillCooldownMs === 'number' &&
      raw.refillCooldownMs >= 100 &&
      (process.env.INFRA_TOKEN_REFILL_COOLDOWN_MS ||
        process.env.INFRA_CREDIT_REFILL_COOLDOWN_MS ||
        raw.refillCooldownMs <= TOKEN_REFILL_MAX_MS)
        ? Math.round(raw.refillCooldownMs)
        : cooldownMs,
    refillAmount:
      typeof raw.refillAmount === 'number' && raw.refillAmount > 0
        ? Math.round(raw.refillAmount)
        : refillAmt,
    totalCreditsSpent:
      typeof raw.totalCreditsSpent === 'number' && Number.isFinite(raw.totalCreditsSpent)
        ? Math.max(0, Math.round(raw.totalCreditsSpent))
        : 0,
    dailyQuotaLimit: owner ? 1_000_000 : isAnonymous ? guestReqLimit : raw.dailyQuotaLimit || DEFAULT_DAILY_UNITS,
    dailyQuotaUsed: raw.dailyQuotaUsed || 0,
    refillTimestamp:
      typeof raw.refillTimestamp === 'number' &&
      raw.refillTimestamp > now &&
      raw.refillTimestamp - now <= TOKEN_REFILL_MAX_MS
        ? raw.refillTimestamp
        : now + cooldownMs,
    dailyRequestsUsed: raw.dailyRequestsUsed || 0,
    dailyRequestLimit: owner ? 1_000_000 : isAnonymous ? guestReqLimit : raw.dailyRequestLimit || DEFAULT_DAILY_REQUEST_LIMIT,
    dailyTokensUsed: raw.dailyTokensUsed || 0,
    dailyTokenLimit: owner ? 100_000_000 : isAnonymous ? guestTokLimit : raw.dailyTokenLimit || DEFAULT_DAILY_TOKEN_LIMIT,
    monthlyTokensUsed: raw.monthlyTokensUsed || 0,
    monthlyTokenLimit: owner ? 1_000_000_000 : isAnonymous ? guestTokLimit * 5 : raw.monthlyTokenLimit || DEFAULT_MONTHLY_TOKEN_LIMIT,
    monthResetAt: raw.monthResetAt || now + MONTH_MS,
    visionRequestsUsed: raw.visionRequestsUsed || 0,
    visionDailyLimit: owner ? 100_000 : isAnonymous ? 3 : raw.visionDailyLimit || DEFAULT_DAILY_VISION_LIMIT,
    toolCallsUsed: raw.toolCallsUsed || 0,
    toolDailyLimit: owner ? 100_000 : isAnonymous ? 5 : raw.toolDailyLimit || DEFAULT_DAILY_TOOL_LIMIT,
    totalRequests: raw.totalRequests || 0,
    totalInputTokens: raw.totalInputTokens || 0,
    totalOutputTokens: raw.totalOutputTokens || 0,
    totalTokens: raw.totalTokens || 0,
    estimatedCostUsdTotal: raw.estimatedCostUsdTotal || 0,
    lastProvider: raw.lastProvider,
    lastModel: raw.lastModel,
    lastLatencyMs: raw.lastLatencyMs,
    agentUsage: raw.agentUsage && typeof raw.agentUsage === 'object' ? raw.agentUsage : {},
    conversationUsage: raw.conversationUsage && typeof raw.conversationUsage === 'object' ? raw.conversationUsage : {},
    updatedAt: raw.updatedAt || new Date().toISOString(),
  };
}

function loadPersistedState() {
  try {
    if (fs.existsSync(USAGE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(USAGE_FILE, 'utf-8'));
      if (parsed && typeof parsed === 'object') {
        if (parsed.buckets && typeof parsed.buckets === 'object') {
          for (const [uid, b] of Object.entries(parsed.buckets)) {
            if (b && typeof b === 'object') {
              const bucketObj = b as Partial<PersistedUsageBucket>;
              userBuckets.set(
                uid,
                normalizeBucketDefaults(uid, bucketObj, bucketObj.tier === 'owner', bucketObj.tier === 'guest')
              );
            }
          }
        }
        if (Array.isArray(parsed.ledger)) {
          for (const item of parsed.ledger.slice(-2000)) {
            if (item && item.uid && item.id) ledgerEntries.push(item as InfraUsageLedgerRecord);
          }
        }
        if (Array.isArray(parsed.transactions)) {
          for (const tx of parsed.transactions.slice(-3000)) {
            if (tx && tx.uid && tx.transactionId) tokenTransactions.push(tx as TokenTransactionRecord);
          }
        }
      }
    }
  } catch (err) {
    console.warn('[InfraUsage] Failed to load persisted usage state:', err);
  }
}
loadPersistedState();

function persistState() {
  try {
    const bucketsObj: Record<string, PersistedUsageBucket> = {};
    for (const [uid, bucket] of userBuckets.entries()) {
      bucketsObj[uid] = bucket;
    }
    const payload = {
      buckets: bucketsObj,
      ledger: ledgerEntries.slice(-2000),
      transactions: tokenTransactions.slice(-3000),
    };
    const tmp = `${USAGE_FILE}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmp, USAGE_FILE);
  } catch (err) {
    console.warn('[InfraUsage] Failed to persist usage state:', err);
  }
}

export function isOwnerEmail(email?: string | null): boolean {
  return isSystemOwnerEmail(email);
}

/**
 * Estimates API token cost in USD using model-tier rate heuristics (zero hardcoded vendor model strings).
 */
export function estimateTokenCostUsd(modelId: string, inputTokens: number, outputTokens: number): number {
  const lower = (modelId || '').toLowerCase();
  let inputRate = 0.25;
  let outputRate = 1.0;

  if (/lite|mini|haiku|nano/.test(lower)) {
    inputRate = 0.10;
    outputRate = 0.40;
  } else if (/opus/.test(lower)) {
    inputRate = 15.0;
    outputRate = 75.0;
  } else if (/sonnet/.test(lower)) {
    inputRate = 3.0;
    outputRate = 15.0;
  } else if (/codex|pro/.test(lower)) {
    inputRate = 2.0;
    outputRate = 8.0;
  }

  const cost =
    (Math.max(0, inputTokens) / 1_000_000) * inputRate +
    (Math.max(0, outputTokens) / 1_000_000) * outputRate;
  return Number(cost.toFixed(6));
}

/**
 * Banks sub-integer accrual progress before a mutation updates creditsRemaining
 * so elapsed seconds between API turns never lose fractional refill progress.
 */
function syncContinuousAccrualClock(rec: PersistedUsageBucket, now: number = Date.now()): void {
  const capacity = Math.max(1, rec.refillAmount || getCreditRefillAmount());
  if (rec.creditsRemaining >= capacity) {
    rec.accrualRemainder = 0;
    rec.lastAccrualAt = 0;
    rec.creditsRefillAt = 0;
    return;
  }
  if (!rec.lastAccrualAt || rec.lastAccrualAt <= 0) {
    rec.lastAccrualAt = now;
    rec.accrualRemainder = rec.accrualRemainder || 0;
    return;
  }
  const elapsedMs = Math.max(0, now - rec.lastAccrualAt);
  if (elapsedMs <= 0) return;
  const ratePerMs = getContinuousRefillRatePerMs(capacity);
  const accruedTotal = (rec.accrualRemainder || 0) + elapsedMs * ratePerMs;
  const wholeTokens = Math.floor(accruedTotal);
  if (wholeTokens > 0) {
    const prevBal = rec.creditsRemaining;
    const nextBal = Math.min(capacity, prevBal + wholeTokens);
    const added = nextBal - prevBal;
    rec.creditsRemaining = nextBal;
    if (added > 0) {
      recordTokenTransaction({
        uid: rec.userId || (rec as any).uid || 'anonymous',
        type: 'CONTINUOUS_REFILL',
        amount: added,
        previousBalance: prevBal,
        newBalance: nextBal,
        status: 'completed',
        description: `Continuous smart token recovery (+${added})`,
        metadata: { elapsedMs, ratePerMinute: Number((ratePerMs * 60_000).toFixed(4)) },
      });
    }
    if (nextBal >= capacity) {
      rec.accrualRemainder = 0;
      rec.lastAccrualAt = 0;
      rec.creditsRefillAt = 0;
      rec.lastRefillAt = now;
      return;
    }
  }
  rec.accrualRemainder = accruedTotal - wholeTokens;
  rec.lastAccrualAt = now;
  const remainingNeeded = Math.max(0, capacity - rec.creditsRemaining - rec.accrualRemainder);
  rec.creditsRefillAt = now + Math.max(100, Math.ceil(remainingNeeded / ratePerMs));
}

export function applyCooldownRefillIfDue(rec: PersistedUsageBucket, now: number = Date.now()): boolean {
  const refillAmount = Math.max(1, rec.refillAmount || getCreditRefillAmount());
  const cooldownMs = Math.max(100, rec.refillCooldownMs || getCreditRefillCooldownMs());

  if (rec.creditsRemaining < refillAmount) {
    // Legacy explicit cooldown expiry (also used by Scenarios 57 & 105 when lastAccrualAt is absent/0)
    if (
      rec.creditsRefillAt > 0 &&
      now >= rec.creditsRefillAt &&
      rec.lastRefillAt < rec.creditsRefillAt &&
      (!rec.lastAccrualAt || rec.lastAccrualAt <= 0 || rec.lastAccrualAt < rec.creditsRefillAt)
    ) {
      const prevBal = rec.creditsRemaining;
      rec.creditsRemaining = refillAmount;
      rec.creditsAllocated = Math.max(rec.creditsAllocated || refillAmount, refillAmount);
      rec.lastRefillAt = now;
      rec.lastAccrualAt = 0;
      rec.accrualRemainder = 0;
      rec.creditsRefillAt = 0;
      rec.refillTimestamp = now + cooldownMs;
      recordTokenTransaction({
        uid: rec.userId || (rec as any).uid || 'anonymous',
        type: 'ADMIN_ADJUSTMENT',
        amount: refillAmount - prevBal,
        previousBalance: prevBal,
        newBalance: refillAmount,
        status: 'completed',
        description: 'Automatic cooldown token refill',
      });
      return true;
    }

    // Smooth continuous drip accrual (up to 500 over 6 hours default) whenever lastAccrualAt is active
    if (rec.lastAccrualAt && rec.lastAccrualAt > 0 && now > rec.lastAccrualAt) {
      const ratePerMs = getContinuousRefillRatePerMs(refillAmount);
      const elapsedMs = Math.max(0, now - rec.lastAccrualAt);
      const accruedTotal = (rec.accrualRemainder || 0) + elapsedMs * ratePerMs;
      const wholeTokens = Math.floor(accruedTotal);
      if (wholeTokens >= 1) {
        const prevBal = rec.creditsRemaining;
        const nextBal = Math.min(refillAmount, prevBal + wholeTokens);
        const added = nextBal - prevBal;
        rec.creditsRemaining = nextBal;
        rec.creditsAllocated = Math.max(rec.creditsAllocated || refillAmount, refillAmount);
        rec.lastAccrualAt = nextBal >= refillAmount ? 0 : now;
        rec.accrualRemainder = nextBal >= refillAmount ? 0 : accruedTotal - wholeTokens;
        if (nextBal >= refillAmount) {
          rec.lastRefillAt = now;
          rec.creditsRefillAt = 0;
          rec.refillTimestamp = now + cooldownMs;
        } else {
          const remainingNeeded = Math.max(0, refillAmount - nextBal - (rec.accrualRemainder || 0));
          rec.creditsRefillAt = now + Math.max(100, Math.ceil(remainingNeeded / ratePerMs));
        }
        if (added > 0) {
          recordTokenTransaction({
            uid: rec.userId || (rec as any).uid || 'anonymous',
            type: 'CONTINUOUS_REFILL',
            amount: added,
            previousBalance: prevBal,
            newBalance: nextBal,
            status: 'completed',
            description: `Continuous smart token recovery (+${added})`,
            metadata: { elapsedMs, ratePerMinute: Number((ratePerMs * 60_000).toFixed(4)) },
          });
          return true;
        }
      }
    }

    if (rec.creditsRefillAt === 0 && rec.creditsRemaining <= 0) {
      rec.creditsRefillAt = now + getContinuousFullRecoveryMs();
      return false;
    }
  } else {
    rec.accrualRemainder = 0;
    rec.lastAccrualAt = 0;
    rec.creditsRefillAt = 0;
  }
  return false;
}

function ensureBucket(
  uid: string,
  options?: { email?: string | null; creditsOverride?: number; isAnonymous?: boolean }
): PersistedUsageBucket {
  const safeUid = (uid || 'anonymous').trim() || 'anonymous';
  const now = Date.now();
  const isAnonymous = Boolean(options?.isAnonymous);
  const owner = !isAnonymous && isOwnerEmail(options?.email);
  let rec = userBuckets.get(safeUid);

  if (!rec) {
    const initialCredits =
      typeof options?.creditsOverride === 'number'
        ? Math.max(0, Math.round(options.creditsOverride))
        : getDefaultInitialCredits(isAnonymous);
    const defaultCap = getDefaultInitialCredits(isAnonymous);
    const refillCap = isAnonymous ? defaultCap : getCreditRefillAmount();
    const ratePerMs = getContinuousRefillRatePerMs(refillCap);
    const initialRefillAt =
      initialCredits < refillCap
        ? now + Math.max(100, Math.ceil((refillCap - initialCredits) / ratePerMs))
        : 0;
    rec = normalizeBucketDefaults(
      safeUid,
      {
        initialGrantIssued: true,
        creditsRemaining: initialCredits,
        creditsAllocated: Math.max(defaultCap, initialCredits),
        creditsRefillAt: initialRefillAt,
        lastAccrualAt: initialCredits < refillCap ? now : 0,
        accrualRemainder: 0,
      },
      owner,
      isAnonymous
    );
    userBuckets.set(safeUid, rec);
    if (initialCredits > 0 && !tokenTransactions.some((t) => t.uid === safeUid && t.type === 'INITIAL_GRANT')) {
      recordTokenTransaction({
        uid: safeUid,
        type: 'INITIAL_GRANT',
        amount: initialCredits,
        previousBalance: 0,
        newBalance: initialCredits,
        status: 'completed',
        description: isAnonymous ? 'Initial guest token allocation' : 'Initial 500 INFRA token grant',
      });
    }
    persistState();
    return rec;
  }

  // Guard: never duplicate initial token grant once initialGrantIssued is set
  if (!rec.initialGrantIssued) {
    rec.initialGrantIssued = true;
    if (rec.creditsRemaining > 0 && !tokenTransactions.some((t) => t.uid === safeUid && t.type === 'INITIAL_GRANT')) {
      recordTokenTransaction({
        uid: safeUid,
        type: 'INITIAL_GRANT',
        amount: rec.creditsRemaining,
        previousBalance: 0,
        newBalance: rec.creditsRemaining,
        status: 'completed',
        description: 'Initial INFRA token grant reconciliation',
      });
    }
  }

  let dirty = false;
  if (owner && rec.tier !== 'owner') {
    rec.tier = 'owner';
    rec.dailyQuotaLimit = 1_000_000;
    rec.dailyRequestLimit = 1_000_000;
    rec.dailyTokenLimit = 100_000_000;
    rec.monthlyTokenLimit = 1_000_000_000;
    rec.visionDailyLimit = 100_000;
    rec.toolDailyLimit = 100_000;
    dirty = true;
  } else if (!owner && rec.tier === 'owner') {
    // Demote stale owner tier if OWNER_EMAILS changed
    rec.tier = isAnonymous ? 'guest' : 'free';
    rec.dailyQuotaLimit = isAnonymous ? getGuestDailyRequestLimit() : DEFAULT_DAILY_UNITS;
    rec.dailyRequestLimit = isAnonymous ? getGuestDailyRequestLimit() : DEFAULT_DAILY_REQUEST_LIMIT;
    rec.dailyTokenLimit = isAnonymous ? getGuestDailyTokenLimit() : DEFAULT_DAILY_TOKEN_LIMIT;
    rec.monthlyTokenLimit = isAnonymous ? getGuestDailyTokenLimit() * 5 : DEFAULT_MONTHLY_TOKEN_LIMIT;
    rec.visionDailyLimit = isAnonymous ? 3 : DEFAULT_DAILY_VISION_LIMIT;
    rec.toolDailyLimit = isAnonymous ? 5 : DEFAULT_DAILY_TOOL_LIMIT;
    dirty = true;
  } else if (isAnonymous && rec.tier !== 'guest') {
    rec.tier = 'guest';
    rec.dailyRequestLimit = getGuestDailyRequestLimit();
    rec.dailyTokenLimit = getGuestDailyTokenLimit();
    rec.dailyQuotaLimit = getGuestDailyRequestLimit();
    dirty = true;
  }

  if (typeof options?.creditsOverride === 'number' && options.creditsOverride !== rec.creditsRemaining) {
    const cap = Math.max(1, rec.refillAmount || getCreditRefillAmount());
    const ratePerMs = getContinuousRefillRatePerMs(cap);
    rec.creditsRemaining = Math.max(0, Math.round(options.creditsOverride));
    rec.accrualRemainder = 0;
    if (rec.creditsRemaining < cap) {
      rec.lastAccrualAt = now;
      rec.creditsRefillAt = now + Math.max(100, Math.ceil((cap - rec.creditsRemaining) / ratePerMs));
    } else {
      rec.lastAccrualAt = 0;
      rec.creditsRefillAt = 0;
    }
    dirty = true;
  }

  if (applyCooldownRefillIfDue(rec, now)) {
    dirty = true;
  }

  if (now >= rec.refillTimestamp || rec.refillTimestamp - now > TOKEN_REFILL_MAX_MS) {
    if (now >= rec.refillTimestamp) {
      rec.dailyQuotaUsed = 0;
      rec.dailyRequestsUsed = 0;
      rec.dailyTokensUsed = 0;
      rec.visionRequestsUsed = 0;
      rec.toolCallsUsed = 0;
    }
    rec.refillTimestamp = now + getTokenRefillWindowMs();
    dirty = true;
  }
  if (now >= rec.monthResetAt) {
    rec.monthlyTokensUsed = 0;
    rec.monthResetAt = now + MONTH_MS;
    dirty = true;
  }
  if (dirty) {
    rec.updatedAt = new Date().toISOString();
    persistState();
  }
  return rec;
}

export function applyBucketSnapshotFromRemote(
  uid: string,
  remote: {
    credits: number;
    creditsAllocated?: number;
    creditsRefillAt?: number;
    lastRefillAt?: number;
    refillCooldownMs?: number;
    refillAmount?: number;
    totalTokensUsed?: number;
    totalCreditsSpent?: number;
    email?: string | null;
    isAnonymous?: boolean;
  }
): PersistedUsageBucket {
  const safeUid = (uid || 'anonymous').trim() || 'anonymous';
  const rec = ensureBucket(safeUid, { email: remote.email, isAnonymous: remote.isAnonymous });
  const now = Date.now();
  let inFlightReserved = 0;
  for (const resv of activeReservations.values()) {
    if (resv.uid === safeUid && !resv.settled && !resv.released && resv.deductCredit) {
      inFlightReserved += Math.max(0, resv.reservedCredits);
    }
  }
  rec.creditsRemaining = Math.max(0, Math.round(remote.credits) - inFlightReserved);
  if (typeof remote.creditsAllocated === 'number' && remote.creditsAllocated > 0) {
    rec.creditsAllocated = Math.round(remote.creditsAllocated);
  }
  if (typeof remote.creditsRefillAt === 'number' && Number.isFinite(remote.creditsRefillAt)) {
    rec.creditsRefillAt = Math.max(0, Math.round(remote.creditsRefillAt));
  }
  if (typeof remote.lastRefillAt === 'number' && Number.isFinite(remote.lastRefillAt)) {
    rec.lastRefillAt = Math.max(0, Math.round(remote.lastRefillAt));
  }
  if (typeof remote.refillCooldownMs === 'number' && remote.refillCooldownMs > 0) {
    rec.refillCooldownMs = Math.round(remote.refillCooldownMs);
  }
  if (typeof remote.refillAmount === 'number' && remote.refillAmount > 0) {
    rec.refillAmount = Math.round(remote.refillAmount);
  }
  if (typeof remote.totalTokensUsed === 'number' && remote.totalTokensUsed > rec.totalTokens) {
    rec.totalTokens = Math.round(remote.totalTokensUsed);
  }
  if (typeof remote.totalCreditsSpent === 'number' && remote.totalCreditsSpent > rec.totalCreditsSpent) {
    rec.totalCreditsSpent = Math.round(remote.totalCreditsSpent);
  }
  const cap = Math.max(1, rec.refillAmount || getCreditRefillAmount());
  if (rec.creditsRemaining < cap) {
    if (!rec.lastAccrualAt || rec.lastAccrualAt <= 0) {
      rec.lastAccrualAt = now;
    }
    if (rec.creditsRefillAt === 0) {
      const ratePerMs = getContinuousRefillRatePerMs(cap);
      const remainingNeeded = Math.max(0, cap - rec.creditsRemaining - (rec.accrualRemainder || 0));
      rec.creditsRefillAt = now + Math.max(100, Math.ceil(remainingNeeded / ratePerMs));
    }
  } else {
    rec.lastAccrualAt = 0;
    rec.accrualRemainder = 0;
    rec.creditsRefillAt = 0;
  }
  applyCooldownRefillIfDue(rec, now);
  rec.updatedAt = new Date().toISOString();
  persistState();
  return rec;
}

export function getCreditWalletState(uid: string, email?: string | null, isAnonymous: boolean = false) {
  const rec = ensureBucket(uid, { email, isAnonymous });
  const now = Date.now();
  const refillAmount = rec.refillAmount || getCreditRefillAmount();
  const cooldownMs = rec.refillCooldownMs || getCreditRefillCooldownMs();
  const refillAt =
    rec.creditsRemaining < refillAmount
      ? rec.creditsRefillAt || (rec.creditsRemaining <= 0 ? now + cooldownMs : rec.refillTimestamp || now + cooldownMs)
      : 0;
  const refillInMs = refillAt > 0 ? Math.max(0, refillAt - now) : 0;
  return {
    uid: rec.userId,
    tier: rec.tier,
    credits: rec.creditsRemaining,
    creditsAllocated: rec.creditsAllocated,
    creditsRefillAt: refillAt,
    lastRefillAt: rec.lastRefillAt,
    refillCooldownMs: cooldownMs,
    refillAmount,
    refillInMs,
    exhausted: rec.tier !== 'owner' && rec.creditsRemaining <= 0,
    countdownHHMMSS: formatRefillCountdownHHMMSS(refillInMs),
    totalTokensUsed: rec.totalTokens,
    totalCreditsSpent: rec.totalCreditsSpent,
  };
}

export function getInfraUsageSummary(
  uid: string,
  options?: { email?: string | null; creditsOverride?: number; isAnonymous?: boolean }
): UserUsageSummary {
  const rec = ensureBucket(uid, options);
  const now = Date.now();
  const refillAmount = rec.refillAmount || getCreditRefillAmount();
  const activeCreditRefillAt =
    rec.creditsRemaining < refillAmount && rec.creditsRefillAt > 0 ? rec.creditsRefillAt : 0;
  const effectiveRefillTs = activeCreditRefillAt > 0 ? activeCreditRefillAt : rec.refillTimestamp;
  return {
    userId: rec.userId,
    creditsRemaining: rec.creditsRemaining,
    creditsAllocated: rec.creditsAllocated,
    dailyQuotaLimit: rec.dailyQuotaLimit,
    dailyQuotaUsed: rec.dailyQuotaUsed,
    dailyQuotaRemaining: Math.max(0, rec.dailyQuotaLimit - rec.dailyQuotaUsed),
    refillTimestamp: effectiveRefillTs,
    refillAt: activeCreditRefillAt,
    refillInMs: Math.max(0, effectiveRefillTs - now),
    refillCooldownMs: rec.refillCooldownMs || getCreditRefillCooldownMs(),
    refillAmount,
    totalCreditsSpent: rec.totalCreditsSpent,
    conversationUsage: { ...rec.conversationUsage },
    tier: rec.tier,
    dailyRequestsUsed: rec.dailyRequestsUsed,
    dailyRequestLimit: rec.dailyRequestLimit,
    dailyTokensUsed: rec.dailyTokensUsed,
    dailyTokenLimit: rec.dailyTokenLimit,
    monthlyTokensUsed: rec.monthlyTokensUsed,
    monthlyTokenLimit: rec.monthlyTokenLimit,
    visionRequestsUsed: rec.visionRequestsUsed,
    visionDailyLimit: rec.visionDailyLimit,
    toolCallsUsed: rec.toolCallsUsed,
    toolDailyLimit: rec.toolDailyLimit,
    totalRequests: rec.totalRequests,
    totalInputTokens: rec.totalInputTokens,
    totalOutputTokens: rec.totalOutputTokens,
    totalTokens: rec.totalTokens,
    estimatedCostUsdTotal: Number(rec.estimatedCostUsdTotal.toFixed(6)),
    lastProvider: rec.lastProvider,
    lastModel: rec.lastModel,
    lastLatencyMs: rec.lastLatencyMs,
  };
}

export function reserveInferenceQuota(params: {
  uid: string;
  email?: string | null;
  isAnonymous?: boolean;
  creditsOverride?: number;
  hasVision?: boolean;
  deductCredit?: boolean;
  reserveCredits?: number;
}):
  | { allowed: true; reservation: QuotaReservation; summary: UserUsageSummary }
  | {
      allowed: false;
      code: string;
      reason: string;
      refillAt?: number;
      refillInMs?: number;
      summary: UserUsageSummary;
    } {
  const now = Date.now();
  const rec = ensureBucket(params.uid, {
    email: params.email,
    creditsOverride: params.creditsOverride,
    isAnonymous: params.isAnonymous,
  });
  const owner = rec.tier === 'owner';
  const reserveAmount = Math.max(1, Math.round(params.reserveCredits ?? 1));

  if (!owner) {
    applyCooldownRefillIfDue(rec, now);

    if (rec.creditsRemaining <= 0) {
      if (rec.creditsRefillAt === 0) {
        rec.creditsRefillAt = now + (rec.refillCooldownMs || getCreditRefillCooldownMs());
        rec.updatedAt = new Date().toISOString();
        persistState();
      }
      const refillAt = rec.creditsRefillAt;
      return {
        allowed: false,
        code: 'CREDITS_EXHAUSTED',
        reason: buildCreditsExhaustedMessage(refillAt, now),
        refillAt,
        refillInMs: Math.max(0, refillAt - now),
        summary: getInfraUsageSummary(rec.userId, { email: params.email, isAnonymous: params.isAnonymous }),
      };
    }
    if (rec.dailyRequestsUsed >= rec.dailyRequestLimit) {
      return {
        allowed: false,
        code: 'DAILY_REQUEST_LIMIT_REACHED',
        reason:
          rec.tier === 'guest'
            ? `Guest chat limit reached (${rec.dailyRequestLimit} requests/day). Sign in for full access.`
            : `Daily INFRA request limit reached (${rec.dailyRequestLimit} requests/day).`,
        summary: getInfraUsageSummary(rec.userId, { email: params.email, isAnonymous: params.isAnonymous }),
      };
    }
    if (rec.dailyTokensUsed >= rec.dailyTokenLimit) {
      return {
        allowed: false,
        code: 'DAILY_TOKEN_LIMIT_REACHED',
        reason:
          rec.tier === 'guest'
            ? `Guest daily token limit reached (${rec.dailyTokenLimit.toLocaleString()} tokens). Sign in to continue.`
            : `Daily INFRA token limit reached (${rec.dailyTokenLimit.toLocaleString()} tokens).`,
        summary: getInfraUsageSummary(rec.userId, { email: params.email, isAnonymous: params.isAnonymous }),
      };
    }
    if (rec.monthlyTokensUsed >= rec.monthlyTokenLimit) {
      return {
        allowed: false,
        code: 'MONTHLY_TOKEN_LIMIT_REACHED',
        reason: `Monthly INFRA token limit reached (${rec.monthlyTokenLimit.toLocaleString()} tokens).`,
        summary: getInfraUsageSummary(rec.userId, { email: params.email, isAnonymous: params.isAnonymous }),
      };
    }
    if (params.hasVision && rec.visionRequestsUsed >= rec.visionDailyLimit) {
      return {
        allowed: false,
        code: 'VISION_LIMIT_REACHED',
        reason: `Daily vision analysis limit reached (${rec.visionDailyLimit} requests/day).`,
        summary: getInfraUsageSummary(rec.userId, { email: params.email, isAnonymous: params.isAnonymous }),
      };
    }
  }

  const deductCredit = !owner && params.deductCredit !== false;
  const balanceBeforeReserve = rec.creditsRemaining;
  let actualReservedCredits = 0;
  if (deductCredit && rec.creditsRemaining > 0) {
    syncContinuousAccrualClock(rec, now);
    actualReservedCredits = Math.min(rec.creditsRemaining, reserveAmount);
    rec.creditsRemaining = Math.max(0, rec.creditsRemaining - actualReservedCredits);
    rec.totalCreditsSpent += actualReservedCredits;
    const refillCap = Math.max(1, rec.refillAmount || getCreditRefillAmount());
    if (rec.creditsRemaining < refillCap) {
      const ratePerMs = getContinuousRefillRatePerMs(refillCap);
      if (!rec.lastAccrualAt || rec.lastAccrualAt <= 0) {
        rec.lastAccrualAt = now;
      }
      const remainingNeeded = Math.max(0, refillCap - rec.creditsRemaining - (rec.accrualRemainder || 0));
      rec.creditsRefillAt = now + Math.max(100, Math.ceil(remainingNeeded / ratePerMs));
    }
  }
  rec.dailyRequestsUsed += 1;
  rec.dailyQuotaUsed = Math.min(rec.dailyQuotaLimit, rec.dailyQuotaUsed + 1);
  if (params.hasVision) {
    rec.visionRequestsUsed += 1;
  }

  const reservation: QuotaReservation = {
    reservationId: `resv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    uid: rec.userId,
    reservedUnits: 1,
    reservedCredits: actualReservedCredits,
    balanceBeforeReserve,
    deductCredit,
    isOwner: owner,
    createdAt: Date.now(),
    settled: false,
    released: false,
  };
  activeReservations.set(reservation.reservationId, reservation);
  rec.updatedAt = new Date().toISOString();
  persistState();

  return {
    allowed: true,
    reservation,
    summary: getInfraUsageSummary(rec.userId, { email: params.email, isAnonymous: params.isAnonymous }),
  };
}

export function settleInferenceQuota(params: {
  reservationId: string;
  email?: string | null;
  isAnonymous?: boolean;
  provider: ProviderId;
  modelId: string;
  modelTier: InfraModelMode;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  creditsRequired?: number;
  inputTokenCost?: number;
  outputTokenCost?: number;
  toolCost?: number;
  toolsUsed?: string[];
  ttftMs: number;
  latencyMs: number;
  usedVision: boolean;
  toolCallCount: number;
  conversationId?: string;
  requestId?: string;
  transactionType?: TokenTransactionCategory;
}): { summary: UserUsageSummary; record: InfraUsageLedgerRecord; creditsCharged: number; transaction?: TokenTransactionRecord } {
  const now = Date.now();
  const resv = activeReservations.get(params.reservationId);
  const uid = resv?.uid || 'anonymous';
  const rec = ensureBucket(uid, { email: params.email, isAnonymous: params.isAnonymous });
  const preTurnBalance =
    typeof resv?.balanceBeforeReserve === 'number' ? resv.balanceBeforeReserve : rec.creditsRemaining;

  const alreadySettledOrMissing = !resv || resv.settled || resv.released;
  const reservedCredits = resv?.reservedCredits ?? 0;

  if (resv && !resv.settled && !resv.released) {
    resv.settled = true;
    activeReservations.delete(params.reservationId);
  }

  let creditsCharged = reservedCredits;
  if (!alreadySettledOrMissing && resv.deductCredit && rec.tier !== 'owner') {
    syncContinuousAccrualClock(rec, now);
    const targetCredits =
      typeof params.creditsRequired === 'number' && params.creditsRequired >= 0
        ? Math.round(params.creditsRequired)
        : reservedCredits;
    if (targetCredits < reservedCredits) {
      const refund = reservedCredits - targetCredits;
      rec.creditsRemaining += refund;
      rec.totalCreditsSpent = Math.max(0, rec.totalCreditsSpent - refund);
      creditsCharged = targetCredits;
    } else {
      const extraCreditsNeeded = Math.max(0, targetCredits - reservedCredits);
      const additionalDeducted = Math.min(rec.creditsRemaining, extraCreditsNeeded);
      rec.creditsRemaining = Math.max(0, rec.creditsRemaining - additionalDeducted);
      rec.totalCreditsSpent += additionalDeducted;
      creditsCharged = reservedCredits + additionalDeducted;
    }
    const refillTarget = Math.max(1, rec.refillAmount || getCreditRefillAmount());
    if (rec.creditsRemaining < refillTarget) {
      const ratePerMs = getContinuousRefillRatePerMs(refillTarget);
      if (!rec.lastAccrualAt || rec.lastAccrualAt <= 0) {
        rec.lastAccrualAt = now;
      }
      const remainingNeeded = Math.max(0, refillTarget - rec.creditsRemaining - (rec.accrualRemainder || 0));
      rec.creditsRefillAt = now + Math.max(100, Math.ceil(remainingNeeded / ratePerMs));
    } else {
      rec.lastAccrualAt = 0;
      rec.accrualRemainder = 0;
      rec.creditsRefillAt = 0;
    }
  } else if (rec.tier === 'owner') {
    creditsCharged = 0;
  }

  const inTok = Math.max(0, Math.round(params.inputTokens));
  const outTok = Math.max(0, Math.round(params.outputTokens));
  const totTok = Math.max(inTok + outTok, Math.round(params.totalTokens));
  const cost = estimateTokenCostUsd(params.modelId, inTok, outTok);

  const additionalUnits = Math.max(0, Math.ceil(totTok / 500) - 1);
  rec.dailyQuotaUsed = Math.min(rec.dailyQuotaLimit, rec.dailyQuotaUsed + additionalUnits);
  rec.dailyTokensUsed += totTok;
  rec.monthlyTokensUsed += totTok;
  rec.totalRequests += 1;
  rec.totalInputTokens += inTok;
  rec.totalOutputTokens += outTok;
  rec.totalTokens += totTok;
  rec.toolCallsUsed += Math.max(0, Math.round(params.toolCallCount));
  rec.estimatedCostUsdTotal = Number((rec.estimatedCostUsdTotal + cost).toFixed(6));
  rec.lastProvider = params.provider;
  rec.lastModel = params.modelId;
  rec.lastLatencyMs = Math.round(params.latencyMs);
  rec.updatedAt = new Date().toISOString();

  if (params.conversationId) {
    rec.conversationUsage[params.conversationId] = (rec.conversationUsage[params.conversationId] || 0) + 1;
  }

  const record: InfraUsageLedgerRecord = {
    id: `use_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    uid: rec.userId,
    provider: params.provider,
    modelId: params.modelId,
    modelTier: params.modelTier,
    inputTokens: inTok,
    outputTokens: outTok,
    totalTokens: totTok,
    creditsCharged,
    inputTokenCost: typeof params.inputTokenCost === 'number' ? params.inputTokenCost : undefined,
    outputTokenCost: typeof params.outputTokenCost === 'number' ? params.outputTokenCost : undefined,
    toolCost: typeof params.toolCost === 'number' ? params.toolCost : undefined,
    toolsUsed: Array.isArray(params.toolsUsed) ? params.toolsUsed : undefined,
    ttftMs: Math.round(params.ttftMs),
    latencyMs: Math.round(params.latencyMs),
    estimatedCostUsd: cost,
    usedVision: params.usedVision,
    usedTools: params.toolCallCount > 0 || (Array.isArray(params.toolsUsed) && params.toolsUsed.length > 0),
    conversationId: params.conversationId,
    requestId: params.requestId,
    timestamp: now,
  };

  ledgerEntries.push(record);
  if (ledgerEntries.length > 2000) {
    ledgerEntries.splice(0, ledgerEntries.length - 2000);
  }

  const inferredType: TokenTransactionCategory =
    params.transactionType ||
    (params.modelTier === 'code'
      ? 'CODING_USAGE'
      : params.toolCallCount > 0 || (Array.isArray(params.toolsUsed) && params.toolsUsed.length > 0)
      ? 'TOOL_USAGE'
      : 'CHAT_USAGE');

  const tx = recordTokenTransaction({
    uid: rec.userId,
    type: inferredType,
    amount: creditsCharged > 0 ? -creditsCharged : 0,
    previousBalance: preTurnBalance,
    newBalance: rec.creditsRemaining,
    requestId: params.requestId,
    status: 'completed',
    description: `${params.provider}/${params.modelId} (${inTok} in, ${outTok} out)`,
    metadata: {
      provider: params.provider,
      modelId: params.modelId,
      modelTier: params.modelTier,
      inputTokens: inTok,
      outputTokens: outTok,
      toolCost: params.toolCost,
      toolsUsed: params.toolsUsed,
    },
  });

  persistState();

  return {
    summary: getInfraUsageSummary(rec.userId, { email: params.email, isAnonymous: params.isAnonymous }),
    record,
    creditsCharged,
    transaction: tx,
  };
}

export function releaseInferenceQuota(reservationId: string, options?: { refundCredit?: boolean; hadVision?: boolean; requestId?: string; reason?: string }): void {
  const resv = activeReservations.get(reservationId);
  if (!resv || resv.settled || resv.released) return;
  resv.released = true;
  activeReservations.delete(reservationId);

  const rec = userBuckets.get(resv.uid);
  if (!rec) return;
  if (resv.deductCredit && options?.refundCredit !== false && resv.reservedCredits > 0) {
    const now = Date.now();
    const prevBal = rec.creditsRemaining;
    const cap = Math.max(1, rec.refillAmount || getCreditRefillAmount());
    rec.creditsRemaining += resv.reservedCredits;
    rec.totalCreditsSpent = Math.max(0, rec.totalCreditsSpent - resv.reservedCredits);
    if (rec.creditsRemaining >= cap) {
      rec.creditsRefillAt = 0;
      rec.lastAccrualAt = 0;
      rec.accrualRemainder = 0;
    } else {
      const ratePerMs = getContinuousRefillRatePerMs(cap);
      if (!rec.lastAccrualAt || rec.lastAccrualAt <= 0) rec.lastAccrualAt = now;
      const remainingNeeded = Math.max(0, cap - rec.creditsRemaining - (rec.accrualRemainder || 0));
      rec.creditsRefillAt = now + Math.max(100, Math.ceil(remainingNeeded / ratePerMs));
    }
    recordTokenTransaction({
      uid: rec.userId,
      type: 'REFUND',
      amount: resv.reservedCredits,
      previousBalance: prevBal,
      newBalance: rec.creditsRemaining,
      requestId: options?.requestId,
      status: 'refunded',
      description: options?.reason || 'Reserved credits refunded after aborted or failed turn',
    });
  }
  rec.dailyRequestsUsed = Math.max(0, rec.dailyRequestsUsed - 1);
  rec.dailyQuotaUsed = Math.max(0, rec.dailyQuotaUsed - 1);
  if (options?.hadVision) {
    rec.visionRequestsUsed = Math.max(0, rec.visionRequestsUsed - 1);
  }
  rec.updatedAt = new Date().toISOString();
  persistState();
}

export function getUserUsageLedger(uid: string, limit: number = 30): InfraUsageLedgerRecord[] {
  const safeUid = (uid || 'anonymous').trim() || 'anonymous';
  return ledgerEntries
    .filter((entry) => entry.uid === safeUid)
    .slice(-Math.min(100, Math.max(1, limit)))
    .reverse();
}

export function applyDirectUsageUnits(
  uid: string,
  params: { email?: string | null; isAnonymous?: boolean; conversationId?: string; unitsUsed?: number; deductCredit?: boolean }
): UserUsageSummary {
  const now = Date.now();
  const rec = ensureBucket(uid, { email: params.email, isAnonymous: params.isAnonymous });
  const units = Math.max(1, Math.round(params.unitsUsed || 1));
  if (rec.tier !== 'owner') {
    rec.dailyQuotaUsed = Math.min(rec.dailyQuotaLimit, rec.dailyQuotaUsed + units);
    if (params.deductCredit !== false && rec.creditsRemaining > 0) {
      syncContinuousAccrualClock(rec, now);
      rec.creditsRemaining = Math.max(0, rec.creditsRemaining - 1);
      rec.totalCreditsSpent += 1;
      const cap = Math.max(1, rec.refillAmount || getCreditRefillAmount());
      if (rec.creditsRemaining < cap) {
        const ratePerMs = getContinuousRefillRatePerMs(cap);
        if (!rec.lastAccrualAt || rec.lastAccrualAt <= 0) rec.lastAccrualAt = now;
        const remainingNeeded = Math.max(0, cap - rec.creditsRemaining - (rec.accrualRemainder || 0));
        rec.creditsRefillAt = now + Math.max(100, Math.ceil(remainingNeeded / ratePerMs));
      }
    }
  } else {
    rec.dailyQuotaUsed += units;
  }
  if (params.conversationId) {
    rec.conversationUsage[params.conversationId] = (rec.conversationUsage[params.conversationId] || 0) + units;
  }
  rec.updatedAt = new Date().toISOString();
  persistState();
  return getInfraUsageSummary(rec.userId, { email: params.email, isAnonymous: params.isAnonymous });
}

export function topupInfraUserCredits(
  uid: string,
  amount: number,
  options?: { email?: string | null; currentCredits?: number; reason?: string }
): UserUsageSummary {
  const rec = ensureBucket(uid, options);
  const add = Math.min(5000, Math.max(10, Math.round(amount || 50)));
  const prevBal = rec.creditsRemaining;
  rec.creditsRemaining += add;
  rec.creditsAllocated = Math.max(rec.creditsAllocated, rec.creditsRemaining);
  const cap = Math.max(1, rec.refillAmount || getCreditRefillAmount());
  if (rec.creditsRemaining >= cap) {
    rec.creditsRefillAt = 0;
    rec.lastAccrualAt = 0;
    rec.accrualRemainder = 0;
  }
  recordTokenTransaction({
    uid: rec.userId,
    type: 'ADMIN_ADJUSTMENT',
    amount: add,
    previousBalance: prevBal,
    newBalance: rec.creditsRemaining,
    status: 'completed',
    description: options?.reason || `Manual credit top-up (+${add})`,
  });
  rec.updatedAt = new Date().toISOString();
  persistState();
  return getInfraUsageSummary(rec.userId, { email: options?.email });
}

export function configureInfraUserQuota(
  uid: string,
  cfg: {
    dailyQuotaLimit?: number;
    dailyRequestLimit?: number;
    dailyTokenLimit?: number;
    monthlyTokenLimit?: number;
    visionDailyLimit?: number;
    creditsRemaining?: number;
    creditsRefillAt?: number;
    lastRefillAt?: number;
    lastAccrualAt?: number;
    accrualRemainder?: number;
    refillCooldownMs?: number;
    refillAmount?: number;
    tier?: 'guest' | 'free' | 'pro' | 'owner';
  }
): UserUsageSummary {
  const now = Date.now();
  const rec = ensureBucket(uid);
  if (typeof cfg.dailyQuotaLimit === 'number' && cfg.dailyQuotaLimit >= 1) rec.dailyQuotaLimit = Math.round(cfg.dailyQuotaLimit);
  if (typeof cfg.dailyRequestLimit === 'number' && cfg.dailyRequestLimit >= 1) rec.dailyRequestLimit = Math.round(cfg.dailyRequestLimit);
  if (typeof cfg.dailyTokenLimit === 'number' && cfg.dailyTokenLimit >= 1) rec.dailyTokenLimit = Math.round(cfg.dailyTokenLimit);
  if (typeof cfg.monthlyTokenLimit === 'number' && cfg.monthlyTokenLimit >= 1) rec.monthlyTokenLimit = Math.round(cfg.monthlyTokenLimit);
  if (typeof cfg.visionDailyLimit === 'number' && cfg.visionDailyLimit >= 1) rec.visionDailyLimit = Math.round(cfg.visionDailyLimit);
  if (typeof cfg.refillCooldownMs === 'number' && cfg.refillCooldownMs >= 100) rec.refillCooldownMs = Math.round(cfg.refillCooldownMs);
  if (typeof cfg.refillAmount === 'number' && cfg.refillAmount >= 1) rec.refillAmount = Math.round(cfg.refillAmount);
  if (typeof cfg.creditsRemaining === 'number' && cfg.creditsRemaining >= 0) {
    const cap = Math.max(1, rec.refillAmount || getCreditRefillAmount());
    const ratePerMs = getContinuousRefillRatePerMs(cap);
    rec.creditsRemaining = Math.round(cfg.creditsRemaining);
    if (rec.creditsRemaining < cap) {
      if (typeof cfg.lastAccrualAt !== 'number') rec.lastAccrualAt = now;
      if (typeof cfg.creditsRefillAt !== 'number') {
        rec.creditsRefillAt = now + Math.max(100, Math.ceil((cap - rec.creditsRemaining) / ratePerMs));
      }
    } else if (typeof cfg.creditsRefillAt !== 'number') {
      rec.creditsRefillAt = 0;
      rec.lastAccrualAt = 0;
      rec.accrualRemainder = 0;
    }
  }
  if (typeof cfg.creditsRefillAt === 'number' && cfg.creditsRefillAt >= 0) rec.creditsRefillAt = Math.round(cfg.creditsRefillAt);
  if (typeof cfg.lastRefillAt === 'number' && cfg.lastRefillAt >= 0) rec.lastRefillAt = Math.round(cfg.lastRefillAt);
  if (typeof cfg.lastAccrualAt === 'number' && cfg.lastAccrualAt >= 0) rec.lastAccrualAt = Math.round(cfg.lastAccrualAt);
  if (typeof cfg.accrualRemainder === 'number' && cfg.accrualRemainder >= 0) rec.accrualRemainder = cfg.accrualRemainder;
  if (cfg.tier) rec.tier = cfg.tier;
  rec.updatedAt = new Date().toISOString();
  persistState();
  return getInfraUsageSummary(rec.userId);
}

export function clearInfraUserUsage(uid: string): void {
  const safeUid = (uid || '').trim();
  if (!safeUid) return;
  userBuckets.delete(safeUid);
  for (let i = ledgerEntries.length - 1; i >= 0; i--) {
    if (ledgerEntries[i].uid === safeUid) ledgerEntries.splice(i, 1);
  }
  for (let i = tokenTransactions.length - 1; i >= 0; i--) {
    if (tokenTransactions[i].uid === safeUid) tokenTransactions.splice(i, 1);
  }
  try {
    for (const id of workspaceDb.tokenTransactions.listIds()) {
      const item = workspaceDb.tokenTransactions.get(id);
      if (item && item.uid === safeUid) workspaceDb.tokenTransactions.delete(id);
    }
  } catch {}
  persistState();
}

export function getAdminUsageOverview() {
  const users = Array.from(userBuckets.values())
    .map((b) => ({
      uid: b.userId,
      tier: b.tier,
      creditsRemaining: b.creditsRemaining,
      creditsAllocated: b.creditsAllocated,
      dailyRequestsUsed: b.dailyRequestsUsed,
      dailyRequestLimit: b.dailyRequestLimit,
      dailyTokensUsed: b.dailyTokensUsed,
      dailyTokenLimit: b.dailyTokenLimit,
      totalRequests: b.totalRequests,
      totalTokens: b.totalTokens,
      estimatedCostUsdTotal: Number(b.estimatedCostUsdTotal.toFixed(6)),
      lastProvider: b.lastProvider || null,
      lastModel: b.lastModel || null,
      updatedAt: b.updatedAt,
    }))
    .sort((a, b) => b.totalTokens - a.totalTokens);

  const totals = users.reduce(
    (acc, u) => {
      acc.totalUsers += 1;
      acc.totalRequests += u.totalRequests;
      acc.totalTokens += u.totalTokens;
      acc.totalEstimatedCostUsd = Number((acc.totalEstimatedCostUsd + u.estimatedCostUsdTotal).toFixed(6));
      return acc;
    },
    { totalUsers: 0, totalRequests: 0, totalTokens: 0, totalEstimatedCostUsd: 0 }
  );

  return {
    totals,
    users: users.slice(0, 100),
    recentLedger: ledgerEntries.slice(-50).reverse(),
  };
}

export function resetUserQuotaByAdmin(targetUid: string): UserUsageSummary {
  const safeUid = (targetUid || '').trim();
  if (!safeUid) throw new Error('targetUid is required.');
  const existing = userBuckets.get(safeUid);
  const isGuest = existing?.tier === 'guest';
  const refillAmt = isGuest ? getDefaultInitialCredits(true) : getCreditRefillAmount();
  const updated = configureInfraUserQuota(safeUid, {
    creditsRemaining: refillAmt,
    creditsRefillAt: 0,
    dailyQuotaLimit: existing?.dailyQuotaLimit,
  });
  const rec = userBuckets.get(safeUid);
  if (rec) {
    rec.dailyQuotaUsed = 0;
    rec.dailyRequestsUsed = 0;
    rec.dailyTokensUsed = 0;
    rec.visionRequestsUsed = 0;
    rec.toolCallsUsed = 0;
    rec.updatedAt = new Date().toISOString();
    persistState();
  }
  return updated;
}

export function getContinuousRefillState(
  uid: string,
  options?: { email?: string | null; isAnonymous?: boolean }
) {
  const rec = ensureBucket(uid, options);
  const now = Date.now();
  const capacity = Math.max(1, rec.refillAmount || getCreditRefillAmount());
  const cfg = getContinuousRefillConfig(capacity);
  const effectiveCredits = Math.min(capacity, rec.creditsRemaining + (rec.accrualRemainder || 0));
  const missingTokens = Math.max(0, capacity - effectiveCredits);
  const isRefilling = rec.creditsRemaining < capacity;
  const fullRecoveryInMs = isRefilling ? Math.max(0, Math.ceil(missingTokens / cfg.ratePerMs)) : 0;
  const elapsedFraction =
    isRefilling && rec.lastAccrualAt && rec.lastAccrualAt > 0
      ? (rec.accrualRemainder || 0) + Math.max(0, now - rec.lastAccrualAt) * cfg.ratePerMs
      : 0;
  const fractionalProgress = Math.max(0, Math.min(1, elapsedFraction - Math.floor(elapsedFraction)));
  const nextTokenInMs = isRefilling ? Math.max(100, Math.ceil((1 - fractionalProgress) / cfg.ratePerMs)) : 0;

  return {
    uid: rec.userId,
    tier: rec.tier,
    balance: rec.creditsRemaining,
    capacity,
    isRefilling,
    fullRecoveryMs: cfg.fullRecoveryMs,
    ratePerMinute: cfg.ratePerMinute,
    ratePerSecond: cfg.ratePerSecond,
    accrualRemainder: Number((rec.accrualRemainder || 0).toFixed(4)),
    lastAccrualAt: rec.lastAccrualAt || 0,
    nextTokenInMs,
    fullRecoveryInMs,
    fullRecoveryAt: isRefilling ? now + fullRecoveryInMs : 0,
    countdownHHMMSS: formatRefillCountdownHHMMSS(fullRecoveryInMs),
    percentFull: Number(((Math.min(capacity, rec.creditsRemaining) / capacity) * 100).toFixed(2)),
  };
}

export function getUserRefillHistory(uid: string, limit: number = 50) {
  const all = getUserTokenTransactions(uid, Math.min(200, Math.max(1, limit * 2)));
  const refills = all.filter(
    (tx) =>
      tx.type === 'CONTINUOUS_REFILL' ||
      tx.type === 'INITIAL_GRANT' ||
      tx.type === 'ADMIN_ADJUSTMENT' ||
      tx.type === 'REFUND'
  );
  const usage = all.filter(
    (tx) =>
      tx.type === 'CHAT_USAGE' ||
      tx.type === 'CODING_USAGE' ||
      tx.type === 'TOOL_USAGE' ||
      tx.type === 'MODEL_USAGE'
  );
  return {
    uid: (uid || 'anonymous').trim() || 'anonymous',
    refills: refills.slice(0, limit),
    consumption: usage.slice(0, limit),
    totalRefilledCredits: refills.reduce((acc, t) => acc + Math.max(0, t.amount), 0),
    totalConsumedCredits: usage.reduce((acc, t) => acc + Math.max(0, Math.abs(t.amount)), 0),
  };
}

export function estimateTaskTokenCost(params: {
  provider?: ProviderId;
  modelId?: string;
  promptChars?: number;
  estimatedOutputTokens?: number;
  toolsUsed?: string[];
  usedVision?: boolean;
  isImageGeneration?: boolean;
  stepCount?: number;
}) {
  const provider: ProviderId = params.provider || 'gemini';
  const modelId = params.modelId || 'gemini-2.5-flash';
  const estInputTokens = Math.max(100, Math.ceil((params.promptChars || 400) / 4));
  const estOutputTokens = Math.max(150, Math.round(params.estimatedOutputTokens || 600));
  const steps = Math.max(1, Math.min(20, Math.round(params.stepCount || 1)));

  const perStep = computeTurnTokenBreakdown({
    provider,
    modelId,
    inputTokens: estInputTokens,
    outputTokens: estOutputTokens,
    toolsUsed: params.toolsUsed,
    usedVision: Boolean(params.usedVision),
    isImageGeneration: Boolean(params.isImageGeneration),
  });

  const estimatedTotalCredits = perStep.totalCost * steps;
  return {
    provider,
    modelId,
    stepCount: steps,
    estimatedInputTokens: estInputTokens * steps,
    estimatedOutputTokens: estOutputTokens * steps,
    perStepBreakdown: perStep,
    estimatedCreditsRequired: estimatedTotalCredits,
    estimatedUsd: Number((estimateTokenCostUsd(modelId, estInputTokens, estOutputTokens) * steps).toFixed(6)),
  };
}

export function checkAgentTokenBudget(
  uid: string,
  agentName: string,
  requestedCredits: number = 1,
  options?: { email?: string | null; isAnonymous?: boolean; customDailyLimit?: number }
): { allowed: true; remainingAgentBudget: number; userCredits: number } | { allowed: false; reason: string; code: string } {
  const rec = ensureBucket(uid, options);
  if (rec.tier === 'owner') {
    return { allowed: true, remainingAgentBudget: 1_000_000, userCredits: rec.creditsRemaining };
  }
  const safeAgent = (agentName || 'ResearchAgent').trim();
  const existing = rec.agentUsage?.[safeAgent];
  const limit = Math.max(
    1,
    options?.customDailyLimit || existing?.dailyLimit || Number(process.env.INFRA_AGENT_DAILY_CREDIT_LIMIT || DEFAULT_AGENT_DAILY_CREDIT_LIMIT)
  );
  const spent = existing?.creditsSpent || 0;
  const need = Math.max(1, Math.round(requestedCredits));
  if (spent + need > limit) {
    return {
      allowed: false,
      code: 'AGENT_BUDGET_EXCEEDED',
      reason: `Agent ${safeAgent} daily budget (${limit} tokens) would be exceeded (${spent}/${limit} used).`,
    };
  }
  if (rec.creditsRemaining < need) {
    return {
      allowed: false,
      code: 'CREDITS_EXHAUSTED',
      reason: buildCreditsExhaustedMessage(rec.creditsRefillAt || Date.now() + getContinuousFullRecoveryMs()),
    };
  }
  return {
    allowed: true,
    remainingAgentBudget: Math.max(0, limit - spent),
    userCredits: rec.creditsRemaining,
  };
}

export function recordAgentTokenUsage(
  uid: string,
  agentName: string,
  params: { tokensUsed: number; creditsSpent: number; dailyLimit?: number; deductFromUser?: boolean }
): AgentTokenUsageStats {
  const rec = ensureBucket(uid);
  const now = Date.now();
  const safeAgent = (agentName || 'ResearchAgent').trim();
  if (!rec.agentUsage) rec.agentUsage = {};
  const defaultLimit = Math.max(
    1,
    params.dailyLimit || Number(process.env.INFRA_AGENT_DAILY_CREDIT_LIMIT || DEFAULT_AGENT_DAILY_CREDIT_LIMIT)
  );
  const prev = rec.agentUsage[safeAgent] || {
    agentName: safeAgent,
    requests: 0,
    tokensUsed: 0,
    creditsSpent: 0,
    dailyLimit: defaultLimit,
    lastUsedAt: new Date(now).toISOString(),
  };

  const credits = Math.max(0, Math.round(params.creditsSpent));
  const tokens = Math.max(0, Math.round(params.tokensUsed));

  prev.requests += 1;
  prev.tokensUsed += tokens;
  prev.creditsSpent += credits;
  if (typeof params.dailyLimit === 'number' && params.dailyLimit > 0) {
    prev.dailyLimit = Math.round(params.dailyLimit);
  }
  prev.lastUsedAt = new Date(now).toISOString();
  rec.agentUsage[safeAgent] = prev;

  if (params.deductFromUser && credits > 0 && rec.tier !== 'owner') {
    syncContinuousAccrualClock(rec, now);
    const prevBal = rec.creditsRemaining;
    const deducted = Math.min(prevBal, credits);
    rec.creditsRemaining = Math.max(0, prevBal - deducted);
    rec.totalCreditsSpent += deducted;
    rec.totalTokens += tokens;
    rec.dailyTokensUsed += tokens;
    const cap = Math.max(1, rec.refillAmount || getCreditRefillAmount());
    if (rec.creditsRemaining < cap) {
      const ratePerMs = getContinuousRefillRatePerMs(cap);
      if (!rec.lastAccrualAt || rec.lastAccrualAt <= 0) rec.lastAccrualAt = now;
      const remainingNeeded = Math.max(0, cap - rec.creditsRemaining - (rec.accrualRemainder || 0));
      rec.creditsRefillAt = now + Math.max(100, Math.ceil(remainingNeeded / ratePerMs));
    }
    if (deducted > 0) {
      recordTokenTransaction({
        uid: rec.userId,
        type: 'TOOL_USAGE',
        amount: -deducted,
        previousBalance: prevBal,
        newBalance: rec.creditsRemaining,
        status: 'completed',
        description: `Agent ${safeAgent} execution (-${deducted})`,
        metadata: { agentName: safeAgent, tokensUsed: tokens },
      });
    }
  }

  rec.updatedAt = new Date(now).toISOString();
  persistState();
  return prev;
}

export function getAgentTokenUsageSummary(uid: string) {
  const rec = ensureBucket(uid);
  const agents = Object.values(rec.agentUsage || {});
  return {
    uid: rec.userId,
    totalAgentsTracked: agents.length,
    totalAgentCreditsSpent: agents.reduce((acc, a) => acc + a.creditsSpent, 0),
    totalAgentTokensUsed: agents.reduce((acc, a) => acc + a.tokensUsed, 0),
    agents,
  };
}

