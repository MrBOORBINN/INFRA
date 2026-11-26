import fs from 'fs';
import path from 'path';
import { UserUsageSummary } from '../src/types';

export interface InfraUsageLedgerRecord {
  id: string;
  uid: string;
  provider: 'gemini' | 'openai';
  modelId: string;
  modelTier: 'atom' | 'volt';
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  creditsCharged?: number;
  ttftMs: number;
  latencyMs: number;
  estimatedCostUsd: number;
  usedVision: boolean;
  usedTools: boolean;
  conversationId?: string;
  requestId?: string;
  timestamp: number;
}

export interface PersistedUsageBucket {
  userId: string;
  tier: 'free' | 'pro' | 'owner';
  creditsRemaining: number;
  creditsAllocated: number;
  creditsRefillAt: number;
  lastRefillAt: number;
  refillCooldownMs: number;
  refillAmount: number;
  totalCreditsSpent: number;
  dailyQuotaLimit: number;
  dailyQuotaUsed: number;
  refillTimestamp: number;
  // Real INFRA token & capability counters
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
  conversationUsage: Record<string, number>;
  updatedAt: string;
}

export interface QuotaReservation {
  reservationId: string;
  uid: string;
  reservedUnits: number;
  reservedCredits: number;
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
const OWNER_EMAIL = 'ravimakwana2079@gmail.com';
const DAY_MS = 24 * 60 * 60 * 1000;
const MONTH_MS = 30 * DAY_MS;

export function getDefaultInitialCredits(): number {
  const raw = Number(process.env.INFRA_DEFAULT_USER_CREDITS ?? 70);
  return Number.isFinite(raw) ? Math.max(1, Math.round(raw)) : 70;
}

export function getCreditRefillAmount(): number {
  const raw = Number(process.env.INFRA_CREDIT_REFILL_AMOUNT ?? process.env.INFRA_DEFAULT_USER_CREDITS ?? 70);
  return Number.isFinite(raw) ? Math.max(1, Math.round(raw)) : 70;
}

export function getCreditRefillCooldownMs(): number {
  const raw = Number(process.env.INFRA_CREDIT_REFILL_COOLDOWN_MS ?? 6 * 60 * 60 * 1000);
  return Number.isFinite(raw) ? Math.max(100, Math.round(raw)) : 6 * 60 * 60 * 1000;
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

const MODEL_PRICING_PER_1M_USD: Record<string, { input: number; output: number }> = {
  'gemini-4-hydrogen': { input: 0.15, output: 0.60 },
  'gemini-3.1-flash-lite': { input: 0.075, output: 0.30 },
  'gemini-4-neon': { input: 1.25, output: 5.00 },
  'gpt-4o': { input: 2.50, output: 10.00 },
  'gpt-4o-mini': { input: 0.15, output: 0.60 },
};

const userBuckets = new Map<string, PersistedUsageBucket>();
const ledgerEntries: InfraUsageLedgerRecord[] = [];
const activeReservations = new Map<string, QuotaReservation>();

function normalizeBucketDefaults(uid: string, raw: Partial<PersistedUsageBucket>, owner: boolean): PersistedUsageBucket {
  const now = Date.now();
  const initialCredits = getDefaultInitialCredits();
  const refillAmt = getCreditRefillAmount();
  const cooldownMs = getCreditRefillCooldownMs();
  return {
    userId: uid,
    tier: owner ? 'owner' : (raw.tier || 'free'),
    creditsRemaining: typeof raw.creditsRemaining === 'number' && Number.isFinite(raw.creditsRemaining) ? Math.max(0, Math.round(raw.creditsRemaining)) : initialCredits,
    creditsAllocated: typeof raw.creditsAllocated === 'number' && raw.creditsAllocated > 0 ? Math.round(raw.creditsAllocated) : initialCredits,
    creditsRefillAt: typeof raw.creditsRefillAt === 'number' && Number.isFinite(raw.creditsRefillAt) ? Math.max(0, Math.round(raw.creditsRefillAt)) : 0,
    lastRefillAt: typeof raw.lastRefillAt === 'number' && Number.isFinite(raw.lastRefillAt) ? Math.max(0, Math.round(raw.lastRefillAt)) : 0,
    refillCooldownMs: typeof raw.refillCooldownMs === 'number' && raw.refillCooldownMs > 0 ? Math.round(raw.refillCooldownMs) : cooldownMs,
    refillAmount: typeof raw.refillAmount === 'number' && raw.refillAmount > 0 ? Math.round(raw.refillAmount) : refillAmt,
    totalCreditsSpent: typeof raw.totalCreditsSpent === 'number' && Number.isFinite(raw.totalCreditsSpent) ? Math.max(0, Math.round(raw.totalCreditsSpent)) : 0,
    dailyQuotaLimit: owner ? 1_000_000 : (raw.dailyQuotaLimit || DEFAULT_DAILY_UNITS),
    dailyQuotaUsed: raw.dailyQuotaUsed || 0,
    refillTimestamp: raw.refillTimestamp || now + DAY_MS,
    dailyRequestsUsed: raw.dailyRequestsUsed || 0,
    dailyRequestLimit: owner ? 1_000_000 : (raw.dailyRequestLimit || DEFAULT_DAILY_REQUEST_LIMIT),
    dailyTokensUsed: raw.dailyTokensUsed || 0,
    dailyTokenLimit: owner ? 100_000_000 : (raw.dailyTokenLimit || DEFAULT_DAILY_TOKEN_LIMIT),
    monthlyTokensUsed: raw.monthlyTokensUsed || 0,
    monthlyTokenLimit: owner ? 1_000_000_000 : (raw.monthlyTokenLimit || DEFAULT_MONTHLY_TOKEN_LIMIT),
    monthResetAt: raw.monthResetAt || now + MONTH_MS,
    visionRequestsUsed: raw.visionRequestsUsed || 0,
    visionDailyLimit: owner ? 100_000 : (raw.visionDailyLimit || DEFAULT_DAILY_VISION_LIMIT),
    toolCallsUsed: raw.toolCallsUsed || 0,
    toolDailyLimit: owner ? 100_000 : (raw.toolDailyLimit || DEFAULT_DAILY_TOOL_LIMIT),
    totalRequests: raw.totalRequests || 0,
    totalInputTokens: raw.totalInputTokens || 0,
    totalOutputTokens: raw.totalOutputTokens || 0,
    totalTokens: raw.totalTokens || 0,
    estimatedCostUsdTotal: raw.estimatedCostUsdTotal || 0,
    lastProvider: raw.lastProvider,
    lastModel: raw.lastModel,
    lastLatencyMs: raw.lastLatencyMs,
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
              userBuckets.set(uid, normalizeBucketDefaults(uid, b as Partial<PersistedUsageBucket>, (b as any).tier === 'owner'));
            }
          }
        }
        if (Array.isArray(parsed.ledger)) {
          for (const item of parsed.ledger.slice(-2000)) {
            if (item && item.uid && item.id) ledgerEntries.push(item as InfraUsageLedgerRecord);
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
    };
    const tmp = `${USAGE_FILE}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmp, USAGE_FILE);
  } catch (err) {
    console.warn('[InfraUsage] Failed to persist usage state:', err);
  }
}

export function isOwnerEmail(email?: string | null): boolean {
  return Boolean(email && email.toLowerCase().trim() === OWNER_EMAIL);
}

export function estimateTokenCostUsd(modelId: string, inputTokens: number, outputTokens: number): number {
  const lower = (modelId || '').toLowerCase();
  const matched =
    Object.entries(MODEL_PRICING_PER_1M_USD).find(([prefix]) => lower.startsWith(prefix))?.[1] ||
    (lower.includes('gpt-4o-mini')
      ? MODEL_PRICING_PER_1M_USD['gpt-4o-mini']
      : lower.includes('gpt')
      ? MODEL_PRICING_PER_1M_USD['gpt-4o']
      : lower.includes('lite')
      ? MODEL_PRICING_PER_1M_USD['gemini-3.1-flash-lite']
      : MODEL_PRICING_PER_1M_USD['gemini-4-hydrogen']);

  const cost =
    (Math.max(0, inputTokens) / 1_000_000) * matched.input +
    (Math.max(0, outputTokens) / 1_000_000) * matched.output;
  return Number(cost.toFixed(6));
}

/**
 * Applies cooldown-based credit refill atomically if due and not already claimed.
 * Returns true if a refill was executed.
 */
export function applyCooldownRefillIfDue(rec: PersistedUsageBucket, now: number = Date.now()): boolean {
  const refillAmount = Math.max(1, rec.refillAmount || getCreditRefillAmount());
  const cooldownMs = Math.max(100, rec.refillCooldownMs || getCreditRefillCooldownMs());

  if (rec.creditsRemaining <= 0) {
    if (rec.creditsRefillAt > 0 && now >= rec.creditsRefillAt) {
      // Duplicate refill claim protection
      if (rec.lastRefillAt >= rec.creditsRefillAt) {
        return false;
      }
      rec.creditsRemaining = refillAmount;
      rec.creditsAllocated = Math.max(rec.creditsAllocated, refillAmount);
      rec.lastRefillAt = now;
      rec.creditsRefillAt = 0;
      return true;
    }
    if (rec.creditsRefillAt === 0) {
      rec.creditsRefillAt = now + cooldownMs;
      return false;
    }
  }
  return false;
}

function ensureBucket(
  uid: string,
  options?: { email?: string | null; creditsOverride?: number }
): PersistedUsageBucket {
  const safeUid = (uid || 'anonymous').trim() || 'anonymous';
  const now = Date.now();
  const owner = isOwnerEmail(options?.email);
  let rec = userBuckets.get(safeUid);

  if (!rec) {
    const initialCredits =
      typeof options?.creditsOverride === 'number'
        ? Math.max(0, Math.round(options.creditsOverride))
        : getDefaultInitialCredits();
    rec = normalizeBucketDefaults(
      safeUid,
      {
        creditsRemaining: initialCredits,
        creditsAllocated: Math.max(getDefaultInitialCredits(), initialCredits),
        creditsRefillAt: initialCredits === 0 ? now + getCreditRefillCooldownMs() : 0,
      },
      owner
    );
    userBuckets.set(safeUid, rec);
    persistState();
    return rec;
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
  }
  if (typeof options?.creditsOverride === 'number' && options.creditsOverride !== rec.creditsRemaining) {
    rec.creditsRemaining = Math.max(0, Math.round(options.creditsOverride));
    rec.creditsRefillAt = rec.creditsRemaining === 0 && rec.creditsRefillAt === 0
      ? now + getCreditRefillCooldownMs()
      : rec.creditsRemaining > 0
      ? 0
      : rec.creditsRefillAt;
    dirty = true;
  }

  if (applyCooldownRefillIfDue(rec, now)) {
    dirty = true;
  }

  if (now >= rec.refillTimestamp) {
    rec.dailyQuotaUsed = 0;
    rec.dailyRequestsUsed = 0;
    rec.dailyTokensUsed = 0;
    rec.visionRequestsUsed = 0;
    rec.toolCallsUsed = 0;
    rec.refillTimestamp = now + DAY_MS;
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
  }
): PersistedUsageBucket {
  const safeUid = (uid || 'anonymous').trim() || 'anonymous';
  const rec = ensureBucket(safeUid, { email: remote.email });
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
  applyCooldownRefillIfDue(rec, now);
  rec.updatedAt = new Date().toISOString();
  persistState();
  return rec;
}

export function getCreditWalletState(uid: string, email?: string | null) {
  const rec = ensureBucket(uid, { email });
  const now = Date.now();
  const refillAt = rec.creditsRemaining <= 0 ? rec.creditsRefillAt || now + getCreditRefillCooldownMs() : 0;
  const refillInMs = refillAt > 0 ? Math.max(0, refillAt - now) : 0;
  return {
    uid: rec.userId,
    tier: rec.tier,
    credits: rec.creditsRemaining,
    creditsAllocated: rec.creditsAllocated,
    creditsRefillAt: refillAt,
    lastRefillAt: rec.lastRefillAt,
    refillCooldownMs: rec.refillCooldownMs || getCreditRefillCooldownMs(),
    refillAmount: rec.refillAmount || getCreditRefillAmount(),
    refillInMs,
    exhausted: rec.tier !== 'owner' && rec.creditsRemaining <= 0,
    countdownHHMMSS: formatRefillCountdownHHMMSS(refillInMs),
    totalTokensUsed: rec.totalTokens,
    totalCreditsSpent: rec.totalCreditsSpent,
  };
}

export function getInfraUsageSummary(
  uid: string,
  options?: { email?: string | null; creditsOverride?: number }
): UserUsageSummary {
  const rec = ensureBucket(uid, options);
  const now = Date.now();
  const activeCreditRefillAt = rec.creditsRemaining <= 0 && rec.creditsRefillAt > 0 ? rec.creditsRefillAt : 0;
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

/**
 * Atomically checks and reserves a quota slot before launching model inference.
 * Protects against parallel bursts draining credits/limits below zero.
 */
export function reserveInferenceQuota(params: {
  uid: string;
  email?: string | null;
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
  const rec = ensureBucket(params.uid, { email: params.email, creditsOverride: params.creditsOverride });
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
        summary: getInfraUsageSummary(rec.userId, { email: params.email }),
      };
    }
    if (rec.dailyRequestsUsed >= rec.dailyRequestLimit) {
      return {
        allowed: false,
        code: 'DAILY_REQUEST_LIMIT_REACHED',
        reason: `Daily INFRA request limit reached (${rec.dailyRequestLimit} requests/day).`,
        summary: getInfraUsageSummary(rec.userId, { email: params.email }),
      };
    }
    if (rec.dailyTokensUsed >= rec.dailyTokenLimit) {
      return {
        allowed: false,
        code: 'DAILY_TOKEN_LIMIT_REACHED',
        reason: `Daily INFRA token limit reached (${rec.dailyTokenLimit.toLocaleString()} tokens).`,
        summary: getInfraUsageSummary(rec.userId, { email: params.email }),
      };
    }
    if (rec.monthlyTokensUsed >= rec.monthlyTokenLimit) {
      return {
        allowed: false,
        code: 'MONTHLY_TOKEN_LIMIT_REACHED',
        reason: `Monthly INFRA token limit reached (${rec.monthlyTokenLimit.toLocaleString()} tokens).`,
        summary: getInfraUsageSummary(rec.userId, { email: params.email }),
      };
    }
    if (params.hasVision && rec.visionRequestsUsed >= rec.visionDailyLimit) {
      return {
        allowed: false,
        code: 'VISION_LIMIT_REACHED',
        reason: `Daily vision analysis limit reached (${rec.visionDailyLimit} requests/day).`,
        summary: getInfraUsageSummary(rec.userId, { email: params.email }),
      };
    }
  }

  // Reserve atomically in memory immediately
  const deductCredit = !owner && params.deductCredit !== false;
  let actualReservedCredits = 0;
  if (deductCredit && rec.creditsRemaining > 0) {
    actualReservedCredits = Math.min(rec.creditsRemaining, reserveAmount);
    rec.creditsRemaining = Math.max(0, rec.creditsRemaining - actualReservedCredits);
    rec.totalCreditsSpent += actualReservedCredits;
    if (rec.creditsRemaining === 0 && rec.creditsRefillAt === 0) {
      rec.creditsRefillAt = now + (rec.refillCooldownMs || getCreditRefillCooldownMs());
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
    summary: getInfraUsageSummary(rec.userId, { email: params.email }),
  };
}

/**
 * Finalizes usage with genuine provider-reported token counts, credit adjustment, and latency metrics.
 */
export function settleInferenceQuota(params: {
  reservationId: string;
  email?: string | null;
  provider: 'gemini' | 'openai';
  modelId: string;
  modelTier: 'atom' | 'volt';
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  creditsRequired?: number;
  ttftMs: number;
  latencyMs: number;
  usedVision: boolean;
  toolCallCount: number;
  conversationId?: string;
  requestId?: string;
}): { summary: UserUsageSummary; record: InfraUsageLedgerRecord; creditsCharged: number } {
  const now = Date.now();
  const resv = activeReservations.get(params.reservationId);
  const uid = resv?.uid || 'anonymous';
  const rec = ensureBucket(uid, { email: params.email });

  const alreadySettledOrMissing = !resv || resv.settled || resv.released;
  const reservedCredits = resv?.reservedCredits ?? 0;

  if (resv && !resv.settled && !resv.released) {
    resv.settled = true;
    activeReservations.delete(params.reservationId);
  }

  let creditsCharged = reservedCredits;
  if (!alreadySettledOrMissing && resv.deductCredit && rec.tier !== 'owner') {
    const targetCredits =
      typeof params.creditsRequired === 'number' && params.creditsRequired >= 1
        ? Math.round(params.creditsRequired)
        : reservedCredits;
    const extraCreditsNeeded = Math.max(0, targetCredits - reservedCredits);
    const additionalDeducted = Math.min(rec.creditsRemaining, extraCreditsNeeded);
    rec.creditsRemaining = Math.max(0, rec.creditsRemaining - additionalDeducted);
    rec.totalCreditsSpent += additionalDeducted;
    creditsCharged = reservedCredits + additionalDeducted;
    if (rec.creditsRemaining === 0 && rec.creditsRefillAt === 0) {
      rec.creditsRefillAt = now + (rec.refillCooldownMs || getCreditRefillCooldownMs());
    }
  } else if (rec.tier === 'owner') {
    creditsCharged = 0;
  }

  const inTok = Math.max(0, Math.round(params.inputTokens));
  const outTok = Math.max(0, Math.round(params.outputTokens));
  const totTok = Math.max(inTok + outTok, Math.round(params.totalTokens));
  const cost = estimateTokenCostUsd(params.modelId, inTok, outTok);

  // Convert real tokens into proportional unit delta (beyond the 1 reserved unit)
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
  rec.lastModel = params.modelTier === 'atom' ? 'INFRA ATOM' : 'INFRA VOLT';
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
    ttftMs: Math.round(params.ttftMs),
    latencyMs: Math.round(params.latencyMs),
    estimatedCostUsd: cost,
    usedVision: params.usedVision,
    usedTools: params.toolCallCount > 0,
    conversationId: params.conversationId,
    requestId: params.requestId,
    timestamp: now,
  };

  ledgerEntries.push(record);
  if (ledgerEntries.length > 2000) {
    ledgerEntries.splice(0, ledgerEntries.length - 2000);
  }
  persistState();

  return {
    summary: getInfraUsageSummary(rec.userId, { email: params.email }),
    record,
    creditsCharged,
  };
}

/**
 * Releases reserved credit & request unit cleanly if inference aborted/failed before producing output.
 */
export function releaseInferenceQuota(reservationId: string, options?: { refundCredit?: boolean; hadVision?: boolean }): void {
  const resv = activeReservations.get(reservationId);
  if (!resv || resv.settled || resv.released) return;
  resv.released = true;
  activeReservations.delete(reservationId);

  const rec = userBuckets.get(resv.uid);
  if (!rec) return;
  if (resv.deductCredit && options?.refundCredit !== false && resv.reservedCredits > 0) {
    rec.creditsRemaining += resv.reservedCredits;
    rec.totalCreditsSpent = Math.max(0, rec.totalCreditsSpent - resv.reservedCredits);
    if (rec.creditsRemaining > 0) {
      rec.creditsRefillAt = 0;
    }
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
  params: { email?: string | null; conversationId?: string; unitsUsed?: number; deductCredit?: boolean }
): UserUsageSummary {
  const now = Date.now();
  const rec = ensureBucket(uid, { email: params.email });
  const units = Math.max(1, Math.round(params.unitsUsed || 1));
  if (rec.tier !== 'owner') {
    rec.dailyQuotaUsed = Math.min(rec.dailyQuotaLimit, rec.dailyQuotaUsed + units);
    if (params.deductCredit !== false && rec.creditsRemaining > 0) {
      rec.creditsRemaining = Math.max(0, rec.creditsRemaining - 1);
      rec.totalCreditsSpent += 1;
      if (rec.creditsRemaining === 0 && rec.creditsRefillAt === 0) {
        rec.creditsRefillAt = now + (rec.refillCooldownMs || getCreditRefillCooldownMs());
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
  return getInfraUsageSummary(rec.userId, { email: params.email });
}

export function topupInfraUserCredits(
  uid: string,
  amount: number,
  options?: { email?: string | null; currentCredits?: number }
): UserUsageSummary {
  const rec = ensureBucket(uid, options);
  const add = Math.min(5000, Math.max(10, Math.round(amount || 50)));
  rec.creditsRemaining += add;
  rec.creditsAllocated = Math.max(rec.creditsAllocated, rec.creditsRemaining);
  if (rec.creditsRemaining > 0) {
    rec.creditsRefillAt = 0;
  }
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
    refillCooldownMs?: number;
    refillAmount?: number;
    tier?: 'free' | 'pro' | 'owner';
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
    rec.creditsRemaining = Math.round(cfg.creditsRemaining);
    if (rec.creditsRemaining === 0 && typeof cfg.creditsRefillAt !== 'number') {
      rec.creditsRefillAt = now + (rec.refillCooldownMs || getCreditRefillCooldownMs());
    } else if (rec.creditsRemaining > 0 && typeof cfg.creditsRefillAt !== 'number') {
      rec.creditsRefillAt = 0;
    }
  }
  if (typeof cfg.creditsRefillAt === 'number' && cfg.creditsRefillAt >= 0) rec.creditsRefillAt = Math.round(cfg.creditsRefillAt);
  if (typeof cfg.lastRefillAt === 'number' && cfg.lastRefillAt >= 0) rec.lastRefillAt = Math.round(cfg.lastRefillAt);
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
  persistState();
}
