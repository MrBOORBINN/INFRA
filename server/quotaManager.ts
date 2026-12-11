import os from 'os';
import { AgentState, UserUsageSummary } from '../src/types';
import { isSystemOwnerEmail as isEnvOwnerEmail } from './httpSecurity';
import {
  applyDirectUsageUnits,
  buildCreditsExhaustedMessage,
  clearInfraUserUsage,
  configureInfraUserQuota,
  getInfraUsageSummary,
  reserveInferenceQuota,
  topupInfraUserCredits,
} from './infraUsageService';

export interface InternalComputeGovernance {
  engine: 'INFRA Unified AI Orchestrator';
  perChatTokenCap: null;
  forced12HourCooldown: false;
  externalProviderQuotaDependency: false;
  hardware: {
    cpuCores: number;
    loadAvg1m: number;
    totalMemoryMb: number;
    freeMemoryMb: number;
    activeWorkers: number;
    maxConcurrentWorkers: number;
    throttleState: 'optimal' | 'busy';
  };
}

let activeComputeWorkers = 0;

export function isSystemOwnerEmail(email?: string | null): boolean {
  return isEnvOwnerEmail(email);
}

export function beginInternalComputeSlot(): () => void {
  activeComputeWorkers += 1;
  let released = false;
  return () => {
    if (!released) {
      released = true;
      activeComputeWorkers = Math.max(0, activeComputeWorkers - 1);
    }
  };
}

export function getInternalComputeGovernance(): InternalComputeGovernance {
  const cpus = os.cpus();
  const cpuCores = Math.max(1, cpus.length);
  const loadAvg1m = Number((os.loadavg()[0] || 0).toFixed(2));
  const totalMemoryMb = Math.round(os.totalmem() / (1024 * 1024));
  const freeMemoryMb = Math.round(os.freemem() / (1024 * 1024));
  const maxConcurrentWorkers = Math.max(4, cpuCores * 2);

  return {
    engine: 'INFRA Unified AI Orchestrator',
    perChatTokenCap: null,
    forced12HourCooldown: false,
    externalProviderQuotaDependency: false,
    hardware: {
      cpuCores,
      loadAvg1m,
      totalMemoryMb,
      freeMemoryMb,
      activeWorkers: activeComputeWorkers,
      maxConcurrentWorkers,
      throttleState: activeComputeWorkers >= maxConcurrentWorkers || freeMemoryMb < 128 ? 'busy' : 'optimal',
    },
  };
}

export function getUserQuotaSummary(
  uid: string,
  options?: { email?: string | null; creditsOverride?: number; isAnonymous?: boolean }
): UserUsageSummary {
  return getInfraUsageSummary(uid, options);
}

export function checkUserAllowance(
  uid: string,
  options?: { email?: string | null; creditsOverride?: number; isAnonymous?: boolean }
): { allowed: boolean; reason?: string; summary: UserUsageSummary } {
  const summary = getInfraUsageSummary(uid, options);
  if (summary.tier === 'owner') {
    return { allowed: true, summary };
  }
  if (summary.creditsRemaining <= 0) {
    const refillAt = summary.refillAt || summary.refillTimestamp || Date.now();
    return {
      allowed: false,
      reason: buildCreditsExhaustedMessage(refillAt),
      summary,
    };
  }
  if ((summary.dailyRequestsUsed ?? 0) >= (summary.dailyRequestLimit ?? 500)) {
    return {
      allowed: false,
      reason: 'Daily INFRA request limit reached. Your allowance will reset automatically on the next cycle.',
      summary,
    };
  }
  if ((summary.dailyTokensUsed ?? 0) >= (summary.dailyTokenLimit ?? 250_000)) {
    return {
      allowed: false,
      reason: 'Daily INFRA token limit reached. Your allowance will reset automatically on the next cycle.',
      summary,
    };
  }
  if ((summary.monthlyTokensUsed ?? 0) >= (summary.monthlyTokenLimit ?? 2_500_000)) {
    return {
      allowed: false,
      reason: 'Monthly INFRA token limit reached.',
      summary,
    };
  }
  if (summary.dailyQuotaRemaining <= 0) {
    return {
      allowed: false,
      reason: 'Daily user allowance reached. Your allowance will reset automatically on the next refill cycle.',
      summary,
    };
  }
  return { allowed: true, summary };
}

export function consumeUserAllowance(
  uid: string,
  params: {
    email?: string | null;
    isAnonymous?: boolean;
    conversationId?: string;
    unitsUsed?: number;
    deductCredit?: boolean;
  }
): UserUsageSummary {
  return applyDirectUsageUnits(uid, params);
}

export function topupUserCredits(
  uid: string,
  amount: number,
  options?: { email?: string | null; currentCredits?: number }
): UserUsageSummary {
  return topupInfraUserCredits(uid, amount, options);
}

export function updateUserQuotaConfig(
  uid: string,
  config: { dailyQuotaLimit?: number; creditsRemaining?: number; tier?: 'guest' | 'free' | 'pro' | 'owner' }
): UserUsageSummary {
  return configureInfraUserQuota(uid, config);
}

export function deleteUserQuotaData(uid: string): void {
  clearInfraUserUsage(uid);
}

export { reserveInferenceQuota };

export function getAgentQuotaView(uid: string, chatId: string, chatTitle?: string): AgentState {
  const summary = getUserQuotaSummary(uid);
  const now = new Date().toISOString();
  return {
    id: `agent_${chatId.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
    chatId,
    name: `Agent ${chatTitle ? `(${chatTitle.slice(0, 18)})` : chatId.slice(-4)}`,
    status: summary.dailyQuotaRemaining <= 0 && summary.tier !== 'owner' ? 'refilling' : 'active',
    tokensRemaining: summary.dailyQuotaRemaining,
    tokensAllocated: summary.dailyQuotaLimit,
    refillAt: summary.refillTimestamp,
    refillInMs: summary.refillInMs,
    createdAt: now,
    lastActiveAt: now,
    installedPackages: [],
  };
}

export interface WorkspaceResourceBudget {
  uid: string;
  workspaceId: string;
  commandsExecuted: number;
  maxCommandsPerHour: number;
  jobsQueued: number;
  maxJobsPerHour: number;
  estimatedStorageBytes: number;
  maxStorageBytes: number;
  windowStartedAt: number;
}

const workspaceResourceMap = new Map<string, WorkspaceResourceBudget>();
const ONE_HOUR_MS = 60 * 60 * 1000;

export function getWorkspaceResourceBudget(uid: string, workspaceId: string = 'default'): WorkspaceResourceBudget {
  const key = `${uid}:${workspaceId}`;
  const now = Date.now();
  let rec = workspaceResourceMap.get(key);
  if (!rec || now - rec.windowStartedAt > ONE_HOUR_MS) {
    rec = {
      uid,
      workspaceId,
      commandsExecuted: 0,
      maxCommandsPerHour: 120,
      jobsQueued: 0,
      maxJobsPerHour: 80,
      estimatedStorageBytes: rec?.estimatedStorageBytes ?? 0,
      maxStorageBytes: 350 * 1024 * 1024,
      windowStartedAt: now,
    };
    workspaceResourceMap.set(key, rec);
  }
  return { ...rec };
}

export function checkAndConsumeWorkspaceBudget(
  uid: string,
  workspaceId: string,
  kind: 'command' | 'job' | 'storage',
  deltaBytes = 0
): { allowed: boolean; reason?: string; budget: WorkspaceResourceBudget } {
  const key = `${uid}:${workspaceId}`;
  const rec = getWorkspaceResourceBudget(uid, workspaceId);
  if (kind === 'command') {
    if (rec.commandsExecuted >= rec.maxCommandsPerHour) {
      return { allowed: false, reason: 'Hourly workspace command budget exceeded.', budget: rec };
    }
    rec.commandsExecuted += 1;
  } else if (kind === 'job') {
    if (rec.jobsQueued >= rec.maxJobsPerHour) {
      return { allowed: false, reason: 'Hourly workspace background job budget exceeded.', budget: rec };
    }
    rec.jobsQueued += 1;
  } else if (kind === 'storage') {
    if (rec.estimatedStorageBytes + deltaBytes > rec.maxStorageBytes) {
      return { allowed: false, reason: 'Workspace storage ceiling (350 MB) exceeded.', budget: rec };
    }
    rec.estimatedStorageBytes = Math.max(0, rec.estimatedStorageBytes + deltaBytes);
  }
  workspaceResourceMap.set(key, rec);
  return { allowed: true, budget: { ...rec } };
}

