import firebaseConfig from '../firebase-applet-config.json';
import {
  applyBucketSnapshotFromRemote,
  buildCreditsExhaustedMessage,
  formatRefillCountdownHHMMSS,
  getCreditRefillAmount,
  getCreditRefillCooldownMs,
  getCreditWalletState,
  getDefaultInitialCredits,
  getInfraUsageSummary,
  isOwnerEmail,
  QuotaReservation,
  releaseInferenceQuota,
  reserveInferenceQuota,
  settleInferenceQuota,
  topupInfraUserCredits,
} from './infraUsageService';
import { ProviderId } from './infraConfig';
import { calculateCreditsForTurn } from './modelRegistry';
import { UserUsageSummary } from '../src/types';

export interface FirebaseBillingWallet {
  uid: string;
  credits: number;
  creditsAllocated: number;
  creditsRefillAt: number;
  lastRefillAt: number;
  refillCooldownMs: number;
  refillAmount: number;
  totalTokensUsed: number;
  totalCreditsSpent: number;
  updatedAt?: string;
  _updateTime?: string;
}

export interface AuthoritativeCreditStatus {
  uid: string;
  credits: number;
  creditsAllocated: number;
  creditsRefillAt: number;
  lastRefillAt: number;
  refillCooldownMs: number;
  refillAmount: number;
  refillInMs: number;
  exhausted: boolean;
  countdownHHMMSS: string;
  summary: UserUsageSummary;
}

const uidMutexTails = new Map<string, Promise<void>>();

export async function withUidLock<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  const safeUid = (uid || 'anonymous').trim() || 'anonymous';
  const prev = uidMutexTails.get(safeUid) || Promise.resolve();
  let releaseCurrent!: () => void;
  const next = new Promise<void>((resolve) => {
    releaseCurrent = resolve;
  });
  const chained = prev.then(() => next);
  uidMutexTails.set(safeUid, chained);

  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    releaseCurrent();
    if (uidMutexTails.get(safeUid) === chained) {
      uidMutexTails.delete(safeUid);
    }
  }
}

interface CompletedRequestRecord {
  uid: string;
  reply: string;
  provider?: ProviderId;
  model?: string;
  creditsRemaining: number;
  creditsCharged: number;
  refillAt: number;
  timestamp: number;
}
const inFlightRequests = new Map<string, { uid: string; startedAt: number }>();
const completedRequests = new Map<string, CompletedRequestRecord>();

export function acquireRequestIdempotencySlot(
  uid: string,
  requestId?: string
):
  | { status: 'proceed' }
  | { status: 'duplicate_in_flight' }
  | { status: 'duplicate_completed'; record: CompletedRequestRecord } {
  if (!requestId || !requestId.trim()) return { status: 'proceed' };
  const key = `${uid}:${requestId.trim()}`;
  const done = completedRequests.get(key);
  if (done) {
    return { status: 'duplicate_completed', record: done };
  }
  const active = inFlightRequests.get(key);
  if (active && Date.now() - active.startedAt < 120_000) {
    return { status: 'duplicate_in_flight' };
  }
  inFlightRequests.set(key, { uid, startedAt: Date.now() });
  return { status: 'proceed' };
}

export function completeRequestIdempotencySlot(
  uid: string,
  requestId: string | undefined,
  record?: Omit<CompletedRequestRecord, 'uid' | 'timestamp'>
): void {
  if (!requestId || !requestId.trim()) return;
  const key = `${uid}:${requestId.trim()}`;
  inFlightRequests.delete(key);
  if (record) {
    completedRequests.set(key, { ...record, uid, timestamp: Date.now() });
    if (completedRequests.size > 1000) {
      const oldest = completedRequests.keys().next().value;
      if (oldest) completedRequests.delete(oldest);
    }
  }
}

function getFirestoreWalletDocPath(uid: string): string {
  return `projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents/users/${uid}/billing/wallet`;
}

function getFirestoreBaseDocUrl(relativePath: string): string {
  return `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents/${relativePath}`;
}

function getFirestoreCommitUrl(): string {
  return `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents:commit`;
}

function readIntField(fields: any, key: string, fallback: number): number {
  const f = fields?.[key];
  if (!f) return fallback;
  if (f.integerValue !== undefined) {
    const parsed = parseInt(String(f.integerValue), 10);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  if (f.doubleValue !== undefined) {
    const parsed = Math.round(Number(f.doubleValue));
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

async function fetchLegacyUserCredits(uid: string, idToken: string): Promise<number | undefined> {
  try {
    const res = await fetch(getFirestoreBaseDocUrl(`users/${uid}`), {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return undefined;
    const doc: any = await res.json();
    const fields = doc?.fields;
    if (!fields?.credits) return undefined;
    const val = readIntField(fields, 'credits', getDefaultInitialCredits());
    return Math.max(0, Math.min(10000, val));
  } catch {
    return undefined;
  }
}

async function commitWalletDocument(
  uid: string,
  idToken: string,
  wallet: FirebaseBillingWallet,
  precondition: { exists?: boolean; updateTime?: string }
): Promise<{ ok: boolean; conflict?: boolean; updateTime?: string }> {
  const docName = getFirestoreWalletDocPath(uid);
  try {
    const res = await fetch(getFirestoreCommitUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      signal: AbortSignal.timeout(2500),
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: docName,
              fields: {
                uid: { stringValue: uid },
                credits: { integerValue: String(Math.max(0, Math.round(wallet.credits))) },
                creditsAllocated: { integerValue: String(Math.max(1, Math.round(wallet.creditsAllocated))) },
                creditsRefillAt: { integerValue: String(Math.max(0, Math.round(wallet.creditsRefillAt))) },
                lastRefillAt: { integerValue: String(Math.max(0, Math.round(wallet.lastRefillAt))) },
                refillCooldownMs: { integerValue: String(Math.max(100, Math.round(wallet.refillCooldownMs))) },
                refillAmount: { integerValue: String(Math.max(1, Math.round(wallet.refillAmount))) },
                totalTokensUsed: { integerValue: String(Math.max(0, Math.round(wallet.totalTokensUsed))) },
                totalCreditsSpent: { integerValue: String(Math.max(0, Math.round(wallet.totalCreditsSpent))) },
              },
            },
            updateTransforms: [
              {
                fieldPath: 'updatedAt',
                setToServerValue: 'REQUEST_TIME',
              },
            ],
            currentDocument:
              typeof precondition.exists === 'boolean'
                ? { exists: precondition.exists }
                : precondition.updateTime
                ? { updateTime: precondition.updateTime }
                : undefined,
          },
        ],
      }),
    });

    if (res.status === 409 || res.status === 400) {
      const txt = await res.text().catch(() => '');
      if (txt.includes('FAILED_PRECONDITION') || txt.includes('ALREADY_EXISTS') || res.status === 409) {
        return { ok: false, conflict: true };
      }
      return { ok: false };
    }
    if (!res.ok) return { ok: false };

    const body: any = await res.json().catch(() => ({}));
    return {
      ok: true,
      updateTime: body?.writeResults?.[0]?.updateTime,
    };
  } catch {
    return { ok: false };
  }
}

export async function fetchOrInitializeFirebaseWallet(
  uid: string,
  idToken: string
): Promise<FirebaseBillingWallet | null> {
  if (!uid || !idToken) return null;
  try {
    const res = await fetch(getFirestoreBaseDocUrl(`users/${uid}/billing/wallet`), {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: AbortSignal.timeout(1800),
    });

    if (res.ok) {
      const doc: any = await res.json();
      const f = doc.fields || {};
      return {
        uid,
        credits: Math.max(0, readIntField(f, 'credits', getDefaultInitialCredits())),
        creditsAllocated: Math.max(1, readIntField(f, 'creditsAllocated', getDefaultInitialCredits())),
        creditsRefillAt: Math.max(0, readIntField(f, 'creditsRefillAt', 0)),
        lastRefillAt: Math.max(0, readIntField(f, 'lastRefillAt', 0)),
        refillCooldownMs: Math.max(100, readIntField(f, 'refillCooldownMs', getCreditRefillCooldownMs())),
        refillAmount: Math.max(1, readIntField(f, 'refillAmount', getCreditRefillAmount())),
        totalTokensUsed: Math.max(0, readIntField(f, 'totalTokensUsed', 0)),
        totalCreditsSpent: Math.max(0, readIntField(f, 'totalCreditsSpent', 0)),
        updatedAt: f.updatedAt?.timestampValue,
        _updateTime: doc.updateTime,
      };
    }

    if (res.status === 404) {
      const migratedCredits = await fetchLegacyUserCredits(uid, idToken);
      const localWallet = getCreditWalletState(uid);
      const initialCredits = migratedCredits ?? Math.min(localWallet.credits, getDefaultInitialCredits());
      const now = Date.now();
      const newWallet: FirebaseBillingWallet = {
        uid,
        credits: initialCredits,
        creditsAllocated: Math.max(getDefaultInitialCredits(), initialCredits),
        creditsRefillAt: initialCredits === 0 ? now + getCreditRefillCooldownMs() : 0,
        lastRefillAt: 0,
        refillCooldownMs: getCreditRefillCooldownMs(),
        refillAmount: getCreditRefillAmount(),
        totalTokensUsed: localWallet.totalTokensUsed,
        totalCreditsSpent: localWallet.totalCreditsSpent,
      };
      const created = await commitWalletDocument(uid, idToken, newWallet, { exists: false });
      if (created.ok) {
        newWallet._updateTime = created.updateTime;
        return newWallet;
      }
      if (created.conflict) {
        return fetchOrInitializeFirebaseWallet(uid, idToken);
      }
      return newWallet;
    }
  } catch {
    return null;
  }
  return null;
}

async function runFirebaseWalletCasUpdate(
  uid: string,
  idToken: string | undefined,
  buildNext: (current: FirebaseBillingWallet, now: number) => FirebaseBillingWallet | null
): Promise<FirebaseBillingWallet | null> {
  if (!uid || !idToken) return null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await fetchOrInitializeFirebaseWallet(uid, idToken);
    if (!current) return null;
    const now = Date.now();
    const next = buildNext(current, now);
    if (!next) return current;

    const committed = await commitWalletDocument(
      uid,
      idToken,
      next,
      current._updateTime ? { updateTime: current._updateTime } : {}
    );
    if (committed.ok) {
      next._updateTime = committed.updateTime;
      return next;
    }
    if (!committed.conflict) {
      return null;
    }
  }
  return null;
}

export async function getAuthoritativeCreditStatus(
  uid: string,
  email?: string | null,
  idToken?: string,
  isAnonymous: boolean = false
): Promise<AuthoritativeCreditStatus> {
  return withUidLock(uid, async () => {
    if (!isAnonymous && idToken && uid && uid !== 'anonymous' && !uid.startsWith('guest_')) {
      const remote = await runFirebaseWalletCasUpdate(uid, idToken, (wallet, now) => {
        if (wallet.credits <= 0 && wallet.creditsRefillAt > 0 && now >= wallet.creditsRefillAt) {
          if (wallet.lastRefillAt < wallet.creditsRefillAt) {
            return {
              ...wallet,
              credits: Math.max(1, wallet.refillAmount || getCreditRefillAmount()),
              creditsAllocated: Math.max(wallet.creditsAllocated, wallet.refillAmount || getCreditRefillAmount()),
              lastRefillAt: now,
              creditsRefillAt: 0,
            };
          }
        }
        return null;
      });
      if (remote) {
        applyBucketSnapshotFromRemote(uid, { ...remote, email, isAnonymous });
      }
    }

    const wallet = getCreditWalletState(uid, email, isAnonymous);
    const summary = getInfraUsageSummary(uid, { email, isAnonymous });
    return {
      uid: wallet.uid,
      credits: wallet.credits,
      creditsAllocated: wallet.creditsAllocated,
      creditsRefillAt: wallet.creditsRefillAt,
      lastRefillAt: wallet.lastRefillAt,
      refillCooldownMs: wallet.refillCooldownMs,
      refillAmount: wallet.refillAmount,
      refillInMs: wallet.refillInMs,
      exhausted: wallet.exhausted,
      countdownHHMMSS: wallet.countdownHHMMSS,
      summary,
    };
  });
}

export async function reserveWalletCreditTransaction(params: {
  uid: string;
  email?: string | null;
  isAnonymous?: boolean;
  idToken?: string;
  hasVision?: boolean;
  deductCredit?: boolean;
  creditsOverride?: number;
}): Promise<
  | { allowed: true; reservation: QuotaReservation; summary: UserUsageSummary }
  | {
      allowed: false;
      code: string;
      reason: string;
      refillAt?: number;
      refillInMs?: number;
      summary: UserUsageSummary;
    }
> {
  return withUidLock(params.uid, async () => {
    let resolvedOverride = params.creditsOverride;

    if (!params.isAnonymous && params.idToken && params.uid && params.uid !== 'anonymous' && !params.uid.startsWith('guest_')) {
      const remote = await runFirebaseWalletCasUpdate(params.uid, params.idToken, (wallet, now) => {
        if (wallet.credits <= 0 && wallet.creditsRefillAt > 0 && now >= wallet.creditsRefillAt) {
          if (wallet.lastRefillAt < wallet.creditsRefillAt) {
            return {
              ...wallet,
              credits: Math.max(1, wallet.refillAmount || getCreditRefillAmount()),
              creditsAllocated: Math.max(wallet.creditsAllocated, wallet.refillAmount || getCreditRefillAmount()),
              lastRefillAt: now,
              creditsRefillAt: 0,
            };
          }
        }
        return null;
      });
      if (remote) {
        applyBucketSnapshotFromRemote(params.uid, { ...remote, email: params.email, isAnonymous: false });
        resolvedOverride = undefined;
      }
    }

    return reserveInferenceQuota({
      uid: params.uid,
      email: params.email,
      isAnonymous: params.isAnonymous,
      creditsOverride: resolvedOverride,
      hasVision: params.hasVision,
      deductCredit: params.deductCredit,
    });
  });
}

export async function settleWalletCreditTransaction(params: {
  reservationId: string;
  uid: string;
  email?: string | null;
  isAnonymous?: boolean;
  idToken?: string;
  requestId?: string;
  provider: ProviderId;
  modelId: string;
  modelTier: 'atom' | 'volt';
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  ttftMs: number;
  latencyMs: number;
  usedVision: boolean;
  toolCallCount: number;
  conversationId?: string;
  isImageGeneration?: boolean;
}) {
  return withUidLock(params.uid, async () => {
    const creditsRequired = calculateCreditsForTurn({
      provider: params.provider,
      modelId: params.modelId,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      isImageGeneration: params.isImageGeneration,
    });

    const settled = settleInferenceQuota({
      reservationId: params.reservationId,
      email: params.email,
      isAnonymous: params.isAnonymous,
      provider: params.provider,
      modelId: params.modelId,
      modelTier: params.modelTier,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      totalTokens: params.totalTokens,
      creditsRequired,
      ttftMs: params.ttftMs,
      latencyMs: params.latencyMs,
      usedVision: params.usedVision,
      toolCallCount: params.toolCallCount,
      conversationId: params.conversationId,
      requestId: params.requestId,
    });

    if (
      !params.isAnonymous &&
      params.idToken &&
      !isOwnerEmail(params.email) &&
      params.uid !== 'anonymous' &&
      !params.uid.startsWith('guest_')
    ) {
      const committedWallet = await runFirebaseWalletCasUpdate(params.uid, params.idToken, (wallet, now) => {
        const nextCredits = Math.max(0, wallet.credits - Math.max(0, settled.creditsCharged));
        const cooldownMs = Math.max(100, wallet.refillCooldownMs || getCreditRefillCooldownMs());
        const nextRefillAt =
          nextCredits === 0
            ? (wallet.creditsRefillAt > 0 ? wallet.creditsRefillAt : now + cooldownMs)
            : 0;
        return {
          ...wallet,
          credits: nextCredits,
          creditsRefillAt: nextRefillAt,
          totalTokensUsed: Math.max(wallet.totalTokensUsed + Math.max(0, params.totalTokens), settled.summary.totalTokens || 0),
          totalCreditsSpent: wallet.totalCreditsSpent + Math.max(0, settled.creditsCharged),
        };
      });
      if (committedWallet) {
        applyBucketSnapshotFromRemote(params.uid, { ...committedWallet, email: params.email, isAnonymous: false });
        settled.summary = getInfraUsageSummary(params.uid, { email: params.email, isAnonymous: false });
      }
    }

    return settled;
  });
}

export async function releaseWalletCreditTransaction(params: {
  reservationId: string;
  uid: string;
  email?: string | null;
  isAnonymous?: boolean;
  idToken?: string;
  hadVision?: boolean;
}): Promise<AuthoritativeCreditStatus> {
  return withUidLock(params.uid, async () => {
    releaseInferenceQuota(params.reservationId, {
      refundCredit: true,
      hadVision: params.hadVision,
    });

    const wallet = getCreditWalletState(params.uid, params.email, params.isAnonymous);
    const summary = getInfraUsageSummary(params.uid, { email: params.email, isAnonymous: params.isAnonymous });
    return {
      uid: wallet.uid,
      credits: wallet.credits,
      creditsAllocated: wallet.creditsAllocated,
      creditsRefillAt: wallet.creditsRefillAt,
      lastRefillAt: wallet.lastRefillAt,
      refillCooldownMs: wallet.refillCooldownMs,
      refillAmount: wallet.refillAmount,
      refillInMs: wallet.refillInMs,
      exhausted: wallet.exhausted,
      countdownHHMMSS: wallet.countdownHHMMSS,
      summary,
    };
  });
}

export async function applyAuthorizedTopupTransaction(params: {
  uid: string;
  email?: string | null;
  emailVerified?: boolean;
  isAnonymous?: boolean;
  idToken?: string;
  amount: number;
}): Promise<
  | { ok: true; credits: number; added: number; refillAt: number; summary: UserUsageSummary }
  | { ok: false; code: string; status: number; message: string }
> {
  if (params.isAnonymous) {
    return {
      ok: false,
      code: 'GUEST_FORBIDDEN',
      status: 403,
      message: 'Guest accounts cannot top up credits. Sign in with an account.',
    };
  }
  const isOwner = params.emailVerified === true && isOwnerEmail(params.email);
  const devTopupAllowed = process.env.INFRA_ALLOW_DEV_TOPUP === 'true';

  if (!isOwner && !devTopupAllowed) {
    return {
      ok: false,
      code: 'TOPUP_NOT_AUTHORIZED',
      status: 403,
      message:
        'Credits refill automatically after the cooldown window. Direct manual top-ups require verified owner or billing authorization.',
    };
  }

  return withUidLock(params.uid, async () => {
    const addCredits = Math.min(1000, Math.max(10, Math.round(params.amount || 50)));
    if (params.idToken && params.uid !== 'anonymous' && !params.uid.startsWith('guest_')) {
      const existing = await fetchOrInitializeFirebaseWallet(params.uid, params.idToken);
      if (existing) {
        applyBucketSnapshotFromRemote(params.uid, { ...existing, email: params.email });
      }
    }

    const updated = topupInfraUserCredits(params.uid, addCredits, { email: params.email });
    if (params.idToken && params.uid !== 'anonymous' && !params.uid.startsWith('guest_')) {
      await runFirebaseWalletCasUpdate(params.uid, params.idToken, (wallet) => ({
        ...wallet,
        credits: updated.creditsRemaining,
        creditsAllocated: updated.creditsAllocated,
        creditsRefillAt: 0,
      }));
    }

    return {
      ok: true,
      credits: updated.creditsRemaining,
      added: addCredits,
      refillAt: 0,
      summary: updated,
    };
  });
}

export { buildCreditsExhaustedMessage, formatRefillCountdownHHMMSS };
