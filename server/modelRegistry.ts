import crypto from 'crypto';
import { parseBoundedIntEnv, sanitizeUpstreamModelId } from './infraConfig';

export type ProviderId = 'gemini' | 'openai';
export type ModelTier = 'volt' | 'atom';
export type ModelHealthStatus = 'healthy' | 'degraded' | 'cooldown' | 'auth_failed';
export type ModelCapability =
  | 'text'
  | 'streaming'
  | 'tools'
  | 'vision'
  | 'pdf'
  | 'thinking'
  | 'search_grounding';

export interface ModelRateLimits {
  rpm: number;
  tpm: number;
}

export interface ModelPricingRule {
  inputUsdPer1M: number;
  outputUsdPer1M: number;
  /** Minimum credits charged per successful completion for this model tier */
  minCreditsPerTurn: number;
  /** Tokens included in base 1 credit before scaling */
  tokensPerAdditionalCredit: number;
  /** Credit multiplier applied on output token scaling */
  creditMultiplier: number;
}

export interface RegisteredModelConfig {
  provider: ProviderId;
  modelId: string;
  internalRole: string;
  tier: ModelTier;
  capabilities: ModelCapability[];
  contextWindow: number;
  maxOutputTokens: number;
  timeoutMs: number;
  priority: number;
  fallbackPriority: number;
  enabled: boolean;
  pricing: ModelPricingRule;
  rateLimits: ModelRateLimits;
}

export interface ModelRuntimeHealth {
  key: string; // `${provider}:${modelId}`
  provider: ProviderId;
  modelId: string;
  healthStatus: ModelHealthStatus;
  failureStreak: number;
  lastFailureCode?: string;
  lastFailureStatusCode?: number | null;
  lastFailureHint?: string;
  lastFailureAt?: number;
  cooldownUntil: number;
  lastSuccessAt?: number;
  lastLatencyMs?: number;
  totalFailures: number;
  totalSuccesses: number;
  recentRequestTimestamps: number[];
  keyFingerprint?: string;
}

export function resolveGeminiApiKeySafe(): string {
  const raw = process.env.GEMINI_API_KEY?.trim() || process.env.API_KEY?.trim() || '';
  if (!raw || /^(your_|placeholder|changeme|none|null|undefined)/i.test(raw)) {
    return '';
  }
  return raw;
}

export function resolveOpenAIApiKeySafe(): string {
  const raw = process.env.OPENAI_API_KEY?.trim() || '';
  if (!raw || /^(your_|placeholder|changeme|none|null|undefined)/i.test(raw)) {
    return '';
  }
  return raw;
}

function getProviderKeyFingerprint(provider: ProviderId): string {
  const raw = provider === 'gemini' ? resolveGeminiApiKeySafe() : resolveOpenAIApiKeySafe();
  if (!raw) return 'unset';
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 12);
}

const DEFAULT_BASE_COOLDOWN_MS = parseBoundedIntEnv(
  process.env.INFRA_MODEL_BASE_COOLDOWN_MS,
  30_000,
  1000,
  300_000
);
const MAX_COOLDOWN_MS = parseBoundedIntEnv(
  process.env.INFRA_MODEL_MAX_COOLDOWN_MS,
  180_000,
  DEFAULT_BASE_COOLDOWN_MS,
  30 * 60_000
);
const RATE_LIMIT_COOLDOWN_MS = parseBoundedIntEnv(
  process.env.INFRA_MODEL_RATE_LIMIT_COOLDOWN_MS,
  45_000,
  1000,
  300_000
);
const AUTH_FAILURE_COOLDOWN_MS = parseBoundedIntEnv(
  process.env.INFRA_MODEL_AUTH_COOLDOWN_MS,
  5 * 60_000,
  5000,
  30 * 60_000
);

function buildDefaultRegistry(): RegisteredModelConfig[] {
  const voltGeminiModel = sanitizeUpstreamModelId(process.env.INFRA_VOLT_GEMINI_MODEL, 'gemini', 'gemini-3.1-flash-lite');
  const atomGeminiModel = sanitizeUpstreamModelId(process.env.INFRA_ATOM_GEMINI_MODEL, 'gemini', 'gemini-4-hydrogen');
  const backupGeminiModel = sanitizeUpstreamModelId(process.env.INFRA_BACKUP_GEMINI_MODEL, 'gemini', 'gemini-4-neon');
  const voltOpenAIModel = sanitizeUpstreamModelId(process.env.INFRA_VOLT_OPENAI_MODEL, 'openai', 'gpt-4o-mini');
  const atomOpenAIModel = sanitizeUpstreamModelId(process.env.INFRA_ATOM_OPENAI_MODEL, 'openai', 'gpt-4o');

  const base: RegisteredModelConfig[] = [
    {
      provider: 'gemini',
      modelId: voltGeminiModel,
      internalRole: 'fast-chat',
      tier: 'volt',
      capabilities: ['text', 'streaming', 'tools', 'search_grounding'],
      contextWindow: 1_000_000,
      maxOutputTokens: 4096,
      timeoutMs: parseBoundedIntEnv(process.env.INFRA_VOLT_TIMEOUT_MS, 45_000, 8000, 120_000),
      priority: 1,
      fallbackPriority: 1,
      enabled: true,
      pricing: {
        inputUsdPer1M: 0.075,
        outputUsdPer1M: 0.30,
        minCreditsPerTurn: 1,
        tokensPerAdditionalCredit: 4000,
        creditMultiplier: 1,
      },
      rateLimits: { rpm: 120, tpm: 1_000_000 },
    },
    {
      provider: 'gemini',
      modelId: atomGeminiModel,
      internalRole: 'balanced-reasoning',
      tier: 'atom',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'pdf', 'thinking', 'search_grounding'],
      contextWindow: 1_000_000,
      maxOutputTokens: 8192,
      timeoutMs: parseBoundedIntEnv(process.env.INFRA_ATOM_TIMEOUT_MS, 60_000, 10_000, 120_000),
      priority: 2,
      fallbackPriority: 2,
      enabled: true,
      pricing: {
        inputUsdPer1M: 0.15,
        outputUsdPer1M: 0.60,
        minCreditsPerTurn: 1,
        tokensPerAdditionalCredit: 2500,
        creditMultiplier: 1.5,
      },
      rateLimits: { rpm: 60, tpm: 1_000_000 },
    },
    {
      provider: 'gemini',
      modelId: backupGeminiModel,
      internalRole: 'deep-reasoning-backup',
      tier: 'atom',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'pdf', 'thinking', 'search_grounding'],
      contextWindow: 1_000_000,
      maxOutputTokens: 8192,
      timeoutMs: parseBoundedIntEnv(process.env.INFRA_BACKUP_TIMEOUT_MS, 60_000, 12_000, 120_000),
      priority: 6,
      fallbackPriority: 6,
      enabled: backupGeminiModel !== atomGeminiModel && backupGeminiModel !== voltGeminiModel,
      pricing: {
        inputUsdPer1M: 1.25,
        outputUsdPer1M: 5.0,
        minCreditsPerTurn: 2,
        tokensPerAdditionalCredit: 2000,
        creditMultiplier: 2,
      },
      rateLimits: { rpm: 30, tpm: 500_000 },
    },
    {
      provider: 'openai',
      modelId: voltOpenAIModel,
      internalRole: 'fast-openai-backup',
      tier: 'volt',
      capabilities: ['text', 'streaming', 'tools', 'vision'],
      contextWindow: 128_000,
      maxOutputTokens: 4096,
      timeoutMs: parseBoundedIntEnv(process.env.INFRA_VOLT_TIMEOUT_MS, 45_000, 8000, 120_000),
      priority: 3,
      fallbackPriority: 3,
      enabled: true,
      pricing: {
        inputUsdPer1M: 0.15,
        outputUsdPer1M: 0.60,
        minCreditsPerTurn: 1,
        tokensPerAdditionalCredit: 4000,
        creditMultiplier: 1,
      },
      rateLimits: { rpm: 60, tpm: 200_000 },
    },
    {
      provider: 'openai',
      modelId: atomOpenAIModel,
      internalRole: 'capable-openai-backup',
      tier: 'atom',
      capabilities: ['text', 'streaming', 'tools', 'vision'],
      contextWindow: 128_000,
      maxOutputTokens: 8192,
      timeoutMs: parseBoundedIntEnv(process.env.INFRA_ATOM_TIMEOUT_MS, 60_000, 10_000, 120_000),
      priority: 5,
      fallbackPriority: 5,
      enabled: true,
      pricing: {
        inputUsdPer1M: 2.50,
        outputUsdPer1M: 10.0,
        minCreditsPerTurn: 2,
        tokensPerAdditionalCredit: 2000,
        creditMultiplier: 2,
      },
      rateLimits: { rpm: 30, tpm: 150_000 },
    },
  ];

  // Optional JSON overrides for custom deployments (never trusts untrusted runtime client input)
  const rawOverride = process.env.INFRA_MODEL_REGISTRY_JSON?.trim();
  if (rawOverride) {
    try {
      const parsed = JSON.parse(rawOverride);
      if (Array.isArray(parsed)) {
        for (const ov of parsed) {
          if (!ov || typeof ov !== 'object' || !ov.modelId || !ov.provider) continue;
          const idx = base.findIndex(
            (m) => m.provider === ov.provider && m.modelId === ov.modelId
          );
          if (idx >= 0) {
            base[idx] = {
              ...base[idx],
              ...ov,
              pricing: { ...base[idx].pricing, ...(ov.pricing || {}) },
              rateLimits: { ...base[idx].rateLimits, ...(ov.rateLimits || {}) },
            };
          }
        }
      }
    } catch {
      // Ignore malformed env JSON gracefully
    }
  }

  return base.filter((m) => m.enabled);
}

const runtimeHealthStore = new Map<string, ModelRuntimeHealth>();
const recentRouteEvents: Array<Record<string, unknown>> = [];

export function recordRouteAttemptEvent(event: Record<string, unknown>): void {
  recentRouteEvents.push({ ...event, timestamp: Date.now() });
  if (recentRouteEvents.length > 50) {
    recentRouteEvents.splice(0, recentRouteEvents.length - 50);
  }
}

export function getRecentRouteEvents(): Array<Record<string, unknown>> {
  return [...recentRouteEvents];
}

function getHealthKey(provider: ProviderId, modelId: string): string {
  return `${provider}:${modelId}`;
}

export function getModelHealth(provider: ProviderId, modelId: string): ModelRuntimeHealth {
  const key = getHealthKey(provider, modelId);
  const currentFingerprint = getProviderKeyFingerprint(provider);
  let state = runtimeHealthStore.get(key);

  if (!state) {
    state = {
      key,
      provider,
      modelId,
      healthStatus: 'healthy',
      failureStreak: 0,
      cooldownUntil: 0,
      totalFailures: 0,
      totalSuccesses: 0,
      recentRequestTimestamps: [],
      keyFingerprint: currentFingerprint,
    };
    runtimeHealthStore.set(key, state);
    return state;
  }

  // If the server API key rotated/changed (or was set in test), recover from prior auth_failed cleanly
  if (state.keyFingerprint !== currentFingerprint) {
    state.keyFingerprint = currentFingerprint;
    if (state.healthStatus === 'auth_failed') {
      state.healthStatus = 'healthy';
      state.failureStreak = 0;
      state.cooldownUntil = 0;
      state.lastFailureCode = undefined;
    }
  }

  const now = Date.now();
  if ((state.healthStatus === 'cooldown' || state.healthStatus === 'degraded' || state.healthStatus === 'auth_failed') && state.cooldownUntil > 0 && now >= state.cooldownUntil) {
    // Half-open recovery once cooldown expires
    state.healthStatus = 'healthy';
    state.cooldownUntil = 0;
  }

  // Prune sliding RPM window (> 60s)
  state.recentRequestTimestamps = state.recentRequestTimestamps.filter((ts) => now - ts < 60_000);
  return state;
}

export function markModelRequestStarted(provider: ProviderId, modelId: string): void {
  const health = getModelHealth(provider, modelId);
  health.recentRequestTimestamps.push(Date.now());
}

export function markModelSuccess(provider: ProviderId, modelId: string, latencyMs: number): void {
  const health = getModelHealth(provider, modelId);
  health.healthStatus = 'healthy';
  health.failureStreak = 0;
  health.cooldownUntil = 0;
  health.lastFailureCode = undefined;
  health.lastFailureStatusCode = null;
  health.lastFailureHint = undefined;
  health.lastSuccessAt = Date.now();
  health.lastLatencyMs = Math.max(0, Math.round(latencyMs));
  health.totalSuccesses += 1;
}

export function markModelFailure(
  provider: ProviderId,
  modelId: string,
  errorCode: string,
  options?: { retryAfterMs?: number; statusCode?: number; hint?: string }
): ModelRuntimeHealth {
  const health = getModelHealth(provider, modelId);
  const now = Date.now();
  health.failureStreak += 1;
  health.totalFailures += 1;
  health.lastFailureCode = errorCode;
  health.lastFailureStatusCode = options?.statusCode ?? null;
  health.lastFailureHint = options?.hint;
  health.lastFailureAt = now;

  if (
    errorCode === 'PROVIDER_AUTH_FAILED' ||
    errorCode === 'MODEL_NOT_FOUND' ||
    options?.statusCode === 401 ||
    options?.statusCode === 403 ||
    options?.statusCode === 404
  ) {
    health.healthStatus = 'auth_failed';
    health.cooldownUntil = now + AUTH_FAILURE_COOLDOWN_MS;
    return health;
  }

  if (errorCode === 'PROVIDER_RATE_LIMITED' || options?.statusCode === 429) {
    const cooldown = options?.retryAfterMs && options.retryAfterMs > 0
      ? Math.min(MAX_COOLDOWN_MS, options.retryAfterMs)
      : Math.min(MAX_COOLDOWN_MS, RATE_LIMIT_COOLDOWN_MS * Math.pow(2, Math.min(3, health.failureStreak - 1)));
    health.healthStatus = 'cooldown';
    health.cooldownUntil = now + cooldown;
    return health;
  }

  // Transient 503, 500, 502, 504, timeout, empty output
  const expCooldown = Math.min(
    MAX_COOLDOWN_MS,
    DEFAULT_BASE_COOLDOWN_MS * Math.pow(2, Math.min(4, health.failureStreak - 1))
  );
  health.healthStatus = health.failureStreak >= 1 ? 'cooldown' : 'degraded';
  health.cooldownUntil = now + expCooldown;
  return health;
}

export function isModelHealthyAndReady(cfg: RegisteredModelConfig, now: number = Date.now()): {
  ready: boolean;
  reason?: string;
} {
  if (!cfg.enabled) return { ready: false, reason: 'disabled' };
  const hasKey =
    cfg.provider === 'gemini' ? Boolean(resolveGeminiApiKeySafe()) : Boolean(resolveOpenAIApiKeySafe());
  if (!hasKey) return { ready: false, reason: 'missing_api_key' };

  const health = getModelHealth(cfg.provider, cfg.modelId);
  if (health.cooldownUntil > now) {
    return {
      ready: false,
      reason: health.healthStatus === 'auth_failed' ? 'auth_cooldown' : 'cooldown',
    };
  }
  if (health.recentRequestTimestamps.length >= cfg.rateLimits.rpm) {
    return { ready: false, reason: 'local_rpm_limit' };
  }
  return { ready: true };
}

export function getRegisteredModels(): RegisteredModelConfig[] {
  return buildDefaultRegistry();
}

export function getModelConfig(provider: ProviderId, modelId: string): RegisteredModelConfig | undefined {
  return buildDefaultRegistry().find((m) => m.provider === provider && m.modelId === modelId);
}

export function getInternalRegistryDiagnostics() {
  const models = buildDefaultRegistry();
  const now = Date.now();
  return models.map((cfg) => {
    const health = getModelHealth(cfg.provider, cfg.modelId);
    const readiness = isModelHealthyAndReady(cfg, now);
    return {
      provider: cfg.provider,
      modelId: cfg.modelId,
      tier: cfg.tier,
      internalRole: cfg.internalRole,
      capabilities: cfg.capabilities,
      contextWindow: cfg.contextWindow,
      maxOutputTokens: cfg.maxOutputTokens,
      priority: cfg.priority,
      fallbackPriority: cfg.fallbackPriority,
      rateLimits: cfg.rateLimits,
      pricing: cfg.pricing,
      available: readiness.ready,
      readinessReason: readiness.reason || 'ready',
      healthStatus: health.healthStatus,
      lastFailureCode: health.lastFailureCode ?? null,
      lastFailureStatusCode: health.lastFailureStatusCode ?? null,
      lastFailureHint: health.lastFailureHint ?? null,
      failureStreak: health.failureStreak,
      cooldownRemainingMs: Math.max(0, health.cooldownUntil - now),
      lastLatencyMs: health.lastLatencyMs ?? null,
    };
  });
}

export function resetModelRegistryHealthForTests(): void {
  runtimeHealthStore.clear();
  recentRouteEvents.length = 0;
}

export type RequestComplexity = 'low' | 'medium' | 'high';

export function classifyRequestComplexity(params: {
  prompt: string;
  historyCount?: number;
  hasImages?: boolean;
  hasPdfs?: boolean;
  composerMode?: string;
}): RequestComplexity {
  if (params.hasImages || params.hasPdfs) return 'high';
  if (params.composerMode === 'deep_research' || params.composerMode === 'reasoning' || params.composerMode === 'building_workflow') {
    return 'high';
  }
  const text = (params.prompt || '').trim();
  if (text.length > 650 || (params.historyCount || 0) >= 12) return 'high';
  if (
    /\b(architect|algorithm|optimize|debug|stack trace|refactor|concurrency|race condition|typescript|postgresql|firestore rules|three\.js|webgl|theorem|proof|step-by-step|compare|analyze)\b/i.test(
      text
    )
  ) {
    return 'high';
  }
  if (text.length <= 80 && !/```|\n/.test(text)) return 'low';
  return 'medium';
}

export interface RouteModelSelection {
  candidates: RegisteredModelConfig[];
  complexity: RequestComplexity;
  skippedReasons: Record<string, string>;
}

/**
 * Intelligent automatic model router:
 * Evaluates complexity, required multimodal/PDF capabilities, health/cooldown state,
 * rate limits, available user credits, provider preference, and fallback rules.
 */
export function routeInfraModels(params: {
  requestedTier: ModelTier;
  providerPreference?: 'auto' | ProviderId;
  allowFallback?: boolean;
  prompt: string;
  historyCount?: number;
  hasImages?: boolean;
  hasPdfs?: boolean;
  composerMode?: string;
  fastAnswers?: boolean;
  availableCredits?: number;
  isOwner?: boolean;
}): RouteModelSelection {
  const registry = buildDefaultRegistry();
  const complexity = classifyRequestComplexity({
    prompt: params.prompt,
    historyCount: params.historyCount,
    hasImages: params.hasImages,
    hasPdfs: params.hasPdfs,
    composerMode: params.composerMode,
  });

  const pref = params.providerPreference || 'auto';
  const allowFallback = params.allowFallback !== false;
  const now = Date.now();
  const skippedReasons: Record<string, string> = {};

  // Filter by configured keys, provider preference, and capability requirements
  const capable = registry.filter((cfg) => {
    const keySet =
      cfg.provider === 'gemini' ? Boolean(resolveGeminiApiKeySafe()) : Boolean(resolveOpenAIApiKeySafe());
    if (!keySet) {
      skippedReasons[`${cfg.provider}:${cfg.modelId}`] = 'missing_api_key';
      return false;
    }
    if (!allowFallback && pref !== 'auto' && cfg.provider !== pref) {
      skippedReasons[`${cfg.provider}:${cfg.modelId}`] = 'provider_locked';
      return false;
    }
    if (params.hasPdfs && !cfg.capabilities.includes('pdf')) {
      skippedReasons[`${cfg.provider}:${cfg.modelId}`] = 'no_pdf_support';
      return false;
    }
    if (params.hasImages && !cfg.capabilities.includes('vision')) {
      skippedReasons[`${cfg.provider}:${cfg.modelId}`] = 'no_vision_support';
      return false;
    }
    // Credit guardrail: if low credits (e.g., 1 credit left) and not owner, avoid costlier 2-credit backup first unless needed
    if (
      !params.isOwner &&
      typeof params.availableCredits === 'number' &&
      params.availableCredits > 0 &&
      params.availableCredits < cfg.pricing.minCreditsPerTurn
    ) {
      skippedReasons[`${cfg.provider}:${cfg.modelId}`] = 'insufficient_credits_for_tier';
      return false;
    }
    return true;
  });

  // Score each capable model deterministically
  const preferCapableFirst =
    params.hasImages ||
    params.hasPdfs ||
    (!params.fastAnswers && (params.requestedTier === 'atom' || complexity === 'high'));

  const scored = capable.map((cfg) => {
    const readiness = isModelHealthyAndReady(cfg, now);
    const health = getModelHealth(cfg.provider, cfg.modelId);
    let score = 0;

    // 1. Healthy models ALWAYS outrank cooled-down / degraded / auth-failed models
    if (readiness.ready) score += 10_000;
    else if (readiness.reason === 'cooldown' || readiness.reason === 'local_rpm_limit') score += 500;
    else score += 0; // auth_cooldown is lowest

    // 2. Explicit provider preference boosts primary provider while preserving fallback order
    if (pref !== 'auto') {
      score += cfg.provider === pref ? 2000 : 0;
    } else {
      // Auto mode prefers Gemini primary in INFRA (ultra-low latency + large context)
      score += cfg.provider === 'gemini' ? 500 : 250;
    }

    // 3. Capability / Speed routing by complexity & mode (avoid paid-only deep-reasoning-backup ahead of standard backups)
    if (preferCapableFirst) {
      if (cfg.internalRole === 'deep-reasoning-backup') {
        score += 100;
      } else {
        score += cfg.tier === 'atom' ? 400 : 180;
      }
    } else {
      score += cfg.tier === 'volt' ? 400 : cfg.internalRole === 'deep-reasoning-backup' ? 100 : 180;
    }

    // 4. Priority tie-breaker (lower priority value = preferred)
    score += Math.max(0, 100 - cfg.fallbackPriority * 10);
    score -= Math.min(80, health.failureStreak * 20);

    return { cfg, score, readiness };
  });

  scored.sort((a, b) => b.score - a.score);

  // Exclude auth_failed models if healthy models exist, EXCEPT keep fallback only if nothing else exists
  const healthyOrCooldown = scored.filter((s) => s.readiness.reason !== 'auth_cooldown');
  const finalOrdered = (healthyOrCooldown.length > 0 ? healthyOrCooldown : scored).map((s) => s.cfg);

  // If allowFallback is strictly false on 'auto', keep only the top single candidate?
  // Wait: existing contract keeps 'auto' fallback across providers ONLY when allowFallback !== false.
  // When allowFallback === false on 'auto', keep single top candidate; when allowFallback === false on explicit provider, filter already excluded others, allow intra-provider? Wait: Scenario 34 expects allowFallback: false to fail fast without switching providers!
  let candidates = finalOrdered;
  if (!allowFallback && pref !== 'auto') {
    candidates = finalOrdered.filter((c) => c.provider === pref).slice(0, 1);
  } else if (!allowFallback && pref === 'auto') {
    candidates = finalOrdered.slice(0, 1);
  }

  return {
    candidates,
    complexity,
    skippedReasons,
  };
}

/**
 * Calculates actual credit deduction for a completed turn using real model pricing + usage tokens.
 * Never returns negative or NaN values.
 */
export function calculateCreditsForTurn(params: {
  provider: ProviderId;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  isImageGeneration?: boolean;
}): number {
  if (params.isImageGeneration) {
    return parseBoundedIntEnv(process.env.INFRA_IMAGE_CREDIT_COST, 10, 1, 100);
  }
  const cfg = getModelConfig(params.provider, params.modelId);
  const pricing: ModelPricingRule = cfg?.pricing || {
    inputUsdPer1M: 0.15,
    outputUsdPer1M: 0.60,
    minCreditsPerTurn: 1,
    tokensPerAdditionalCredit: 3000,
    creditMultiplier: 1,
  };

  const totalTokens = Math.max(0, Math.round(params.inputTokens || 0)) + Math.max(0, Math.round(params.outputTokens || 0));
  if (totalTokens <= 0) {
    return 0;
  }

  const extraSteps = Math.floor(Math.max(0, totalTokens - pricing.tokensPerAdditionalCredit) / pricing.tokensPerAdditionalCredit);
  const scaled = pricing.minCreditsPerTurn + Math.round(extraSteps * pricing.creditMultiplier);
  return Math.max(pricing.minCreditsPerTurn, Math.min(20, scaled));
}
