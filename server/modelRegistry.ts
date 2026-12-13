import crypto from 'crypto';
import {
  InfraModelMode,
  isPlaceholderOrMalformedApiKey,
  normalizeProviderPreference,
  parseBoundedIntEnv,
  ProviderId,
  ProviderPreference,
  resolveModelFromEnv,
} from './infraConfig';
import { resolveEffectiveProviderAuth } from './aiConnectionsService';

export type { ProviderId } from './infraConfig';
export type ModelTier = InfraModelMode;
export type ModelHealthStatus = 'healthy' | 'degraded' | 'cooldown' | 'auth_failed';
export type ModelCapability =
  | 'text'
  | 'streaming'
  | 'tools'
  | 'vision'
  | 'pdf'
  | 'thinking'
  | 'search_grounding'
  | 'coding';

export interface ModelRateLimits {
  rpm: number;
  tpm: number;
}

export interface ModelPricingRule {
  inputUsdPer1M: number;
  outputUsdPer1M: number;
  minCreditsPerTurn: number;
  tokensPerAdditionalCredit: number;
  creditMultiplier: number;
}

export interface RegisteredModelConfig {
  provider: ProviderId;
  modelId: string;
  internalRole: string;
  tier: 'volt' | 'atom';
  capabilities: ModelCapability[];
  contextWindow: number;
  maxOutputTokens: number;
  timeoutMs: number;
  priority: number;
  fallbackPriority: number;
  enabled: boolean;
  pricing: ModelPricingRule;
  rateLimits: ModelRateLimits;
  apiKey?: string;
  baseUrl?: string;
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

/**
 * Gemini API key is strictly resolved from server env GEMINI_API_KEY only (zero API_KEY fallback).
 */
export function resolveGeminiApiKeySafe(): string {
  const raw = process.env.GEMINI_API_KEY?.trim() || '';
  const hasCustomBase = Boolean(process.env.INFRA_GEMINI_BASE_URL?.trim());
  return isPlaceholderOrMalformedApiKey(raw, 'gemini', { requireStandardPrefix: !hasCustomBase }) ? '' : raw;
}

export function resolveOpenAIApiKeySafe(): string {
  const raw = process.env.OPENAI_API_KEY?.trim() || '';
  const hasCustomBase = Boolean(process.env.INFRA_OPENAI_BASE_URL?.trim());
  return isPlaceholderOrMalformedApiKey(raw, 'chatgpt', { requireStandardPrefix: !hasCustomBase }) ? '' : raw;
}

export function resolveAnthropicApiKeySafe(): string {
  const raw = process.env.ANTHROPIC_API_KEY?.trim() || '';
  const hasCustomBase = Boolean(process.env.INFRA_ANTHROPIC_BASE_URL?.trim());
  return isPlaceholderOrMalformedApiKey(raw, 'claude', { requireStandardPrefix: !hasCustomBase }) ? '' : raw;
}

export function resolveProviderApiKeySafe(provider: ProviderId, uid?: string): string {
  if (uid) {
    return resolveEffectiveProviderAuth(uid, provider).apiKey;
  }
  if (provider === 'gemini') return resolveGeminiApiKeySafe();
  if (provider === 'claude') return resolveAnthropicApiKeySafe();
  return resolveOpenAIApiKeySafe();
}

function getProviderKeyFingerprint(provider: ProviderId, apiKeyOverride?: string): string {
  const raw = apiKeyOverride || resolveProviderApiKeySafe(provider);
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

function buildDefaultRegistry(uid?: string, requestedTier: InfraModelMode = 'atom'): RegisteredModelConfig[] {
  const geminiAuth = uid ? resolveEffectiveProviderAuth(uid, 'gemini') : null;
  const chatgptAuth = uid ? resolveEffectiveProviderAuth(uid, 'chatgpt') : null;
  const claudeAuth = uid ? resolveEffectiveProviderAuth(uid, 'claude') : null;
  const codexAuth = uid ? resolveEffectiveProviderAuth(uid, 'codex') : null;

  const capableTier: InfraModelMode =
    requestedTier === 'volt' || requestedTier === 'turbo' ? 'atom' : requestedTier;

  const voltGeminiModel = resolveModelFromEnv('gemini', 'volt') || geminiAuth?.modelId || '';
  const turboGeminiModel = resolveModelFromEnv('gemini', 'turbo') || '';
  const atomGeminiModel = resolveModelFromEnv('gemini', capableTier) || geminiAuth?.modelId || '';
  const fallbackCapableGemini =
    atomGeminiModel === 'gemini-3.5-flash'
      ? ''
      : resolveModelFromEnv('gemini', 'atom') || 'gemini-3.5-flash';
  const claudeModel = claudeAuth?.modelId || resolveModelFromEnv('claude', capableTier);
  const chatgptVoltModel = resolveModelFromEnv('chatgpt', 'volt') || chatgptAuth?.modelId || '';
  const chatgptAtomModel = resolveModelFromEnv('chatgpt', capableTier) || chatgptAuth?.modelId || '';
  const codexModel = codexAuth?.modelId || resolveModelFromEnv('codex', 'code');

  const voltTimeout = parseBoundedIntEnv(process.env.INFRA_VOLT_TIMEOUT_MS, 45_000, 8000, 120_000);
  const atomTimeout = parseBoundedIntEnv(process.env.INFRA_ATOM_TIMEOUT_MS, 60_000, 10_000, 120_000);
  const deepTimeout =
    requestedTier === 'core' || requestedTier === 'apex'
      ? parseBoundedIntEnv(process.env.INFRA_CORE_TIMEOUT_MS, 90_000, 15_000, 150_000)
      : requestedTier === 'code'
      ? parseBoundedIntEnv(process.env.INFRA_CODE_TIMEOUT_MS, 75_000, 10_000, 150_000)
      : atomTimeout;

  const geminiEnabled = geminiAuth ? geminiAuth.enabled : true;
  const geminiApiKey = geminiAuth?.apiKey || resolveGeminiApiKeySafe();

  const base: RegisteredModelConfig[] = [
    {
      provider: 'gemini',
      modelId: voltGeminiModel,
      internalRole: 'gemini-volt-ultra-fast',
      tier: 'volt',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'pdf', 'search_grounding'],
      contextWindow: 1_000_000,
      maxOutputTokens: 4096,
      timeoutMs: voltTimeout,
      priority: 1,
      fallbackPriority: 1,
      enabled: Boolean(voltGeminiModel) && geminiEnabled,
      pricing: {
        inputUsdPer1M: 0.10,
        outputUsdPer1M: 0.40,
        minCreditsPerTurn: 1,
        tokensPerAdditionalCredit: 4000,
        creditMultiplier: 1,
      },
      rateLimits: { rpm: 120, tpm: 1_000_000 },
      apiKey: geminiApiKey,
    },
    {
      provider: 'gemini',
      modelId: atomGeminiModel,
      internalRole: 'gemini-balanced',
      tier: 'atom',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'pdf', 'thinking', 'search_grounding'],
      contextWindow: 1_000_000,
      maxOutputTokens: requestedTier === 'core' || requestedTier === 'code' || requestedTier === 'apex' ? 16384 : 8192,
      timeoutMs: deepTimeout,
      priority: 2,
      fallbackPriority: 2,
      enabled:
        Boolean(atomGeminiModel) &&
        atomGeminiModel !== voltGeminiModel &&
        geminiEnabled,
      pricing: {
        inputUsdPer1M: 0.25,
        outputUsdPer1M: 1.0,
        minCreditsPerTurn: 1,
        tokensPerAdditionalCredit: 2500,
        creditMultiplier: 1.5,
      },
      rateLimits: { rpm: 60, tpm: 1_000_000 },
      apiKey: geminiApiKey,
    },
    {
      provider: 'gemini',
      modelId: turboGeminiModel,
      internalRole: 'gemini-turbo-lite',
      tier: 'volt',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'pdf', 'search_grounding'],
      contextWindow: 1_000_000,
      maxOutputTokens: 8192,
      timeoutMs: voltTimeout,
      priority: 3,
      fallbackPriority: 3,
      enabled:
        Boolean(turboGeminiModel) &&
        turboGeminiModel !== voltGeminiModel &&
        turboGeminiModel !== atomGeminiModel &&
        geminiEnabled,
      pricing: {
        inputUsdPer1M: 0.10,
        outputUsdPer1M: 0.40,
        minCreditsPerTurn: 1,
        tokensPerAdditionalCredit: 4000,
        creditMultiplier: 1,
      },
      rateLimits: { rpm: 120, tpm: 1_000_000 },
      apiKey: geminiApiKey,
    },
    {
      provider: 'gemini',
      modelId: fallbackCapableGemini,
      internalRole: 'gemini-capable-backup',
      tier: 'atom',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'pdf', 'thinking', 'search_grounding'],
      contextWindow: 1_000_000,
      maxOutputTokens: 8192,
      timeoutMs: atomTimeout,
      priority: 4,
      fallbackPriority: 4,
      enabled:
        Boolean(fallbackCapableGemini) &&
        fallbackCapableGemini !== voltGeminiModel &&
        fallbackCapableGemini !== turboGeminiModel &&
        fallbackCapableGemini !== atomGeminiModel &&
        geminiEnabled,
      pricing: {
        inputUsdPer1M: 0.25,
        outputUsdPer1M: 1.0,
        minCreditsPerTurn: 1,
        tokensPerAdditionalCredit: 2500,
        creditMultiplier: 1.5,
      },
      rateLimits: { rpm: 60, tpm: 1_000_000 },
      apiKey: geminiApiKey,
    },
    {
      provider: 'gemini',
      modelId: 'gemini-4-hydrogen',
      internalRole: 'gemini-hydrogen-backup',
      tier: 'atom',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'pdf', 'thinking', 'search_grounding'],
      contextWindow: 1_000_000,
      maxOutputTokens: 8192,
      timeoutMs: atomTimeout,
      priority: 5,
      fallbackPriority: 5,
      enabled:
        geminiEnabled &&
        'gemini-4-hydrogen' !== voltGeminiModel &&
        'gemini-4-hydrogen' !== turboGeminiModel &&
        'gemini-4-hydrogen' !== atomGeminiModel &&
        'gemini-4-hydrogen' !== fallbackCapableGemini,
      pricing: {
        inputUsdPer1M: 0.15,
        outputUsdPer1M: 0.6,
        minCreditsPerTurn: 1,
        tokensPerAdditionalCredit: 3000,
        creditMultiplier: 1.2,
      },
      rateLimits: { rpm: 60, tpm: 1_000_000 },
      apiKey: geminiApiKey,
    },
    {
      provider: 'claude',
      modelId: claudeModel,
      internalRole: 'claude-reasoning',
      tier: 'atom',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'thinking', 'coding'],
      contextWindow: 200_000,
      maxOutputTokens: 8192,
      timeoutMs: deepTimeout,
      priority: 3,
      fallbackPriority: 3,
      enabled: Boolean(claudeModel) && (claudeAuth ? claudeAuth.enabled : true),
      pricing: {
        inputUsdPer1M: 3.0,
        outputUsdPer1M: 15.0,
        minCreditsPerTurn: 1,
        tokensPerAdditionalCredit: 2500,
        creditMultiplier: 1.5,
      },
      rateLimits: { rpm: 60, tpm: 400_000 },
      apiKey: claudeAuth?.apiKey || resolveAnthropicApiKeySafe(),
      baseUrl: claudeAuth?.baseUrl,
    },
    {
      provider: 'chatgpt',
      modelId: chatgptVoltModel,
      internalRole: 'chatgpt-fast',
      tier: 'volt',
      capabilities: ['text', 'streaming', 'tools', 'vision'],
      contextWindow: 128_000,
      maxOutputTokens: 4096,
      timeoutMs: voltTimeout,
      priority: 4,
      fallbackPriority: 4,
      enabled: Boolean(chatgptVoltModel) && (chatgptAuth ? chatgptAuth.enabled : true),
      pricing: {
        inputUsdPer1M: 0.15,
        outputUsdPer1M: 0.60,
        minCreditsPerTurn: 1,
        tokensPerAdditionalCredit: 4000,
        creditMultiplier: 1,
      },
      rateLimits: { rpm: 60, tpm: 200_000 },
      apiKey: chatgptAuth?.apiKey || resolveOpenAIApiKeySafe(),
      baseUrl: chatgptAuth?.baseUrl,
    },
    {
      provider: 'chatgpt',
      modelId: chatgptAtomModel,
      internalRole: 'chatgpt-capable',
      tier: 'atom',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'thinking'],
      contextWindow: 128_000,
      maxOutputTokens: 8192,
      timeoutMs: deepTimeout,
      priority: 5,
      fallbackPriority: 5,
      enabled:
        Boolean(chatgptAtomModel) &&
        chatgptAtomModel !== chatgptVoltModel &&
        (chatgptAuth ? chatgptAuth.enabled : true),
      pricing: {
        inputUsdPer1M: 2.50,
        outputUsdPer1M: 10.0,
        minCreditsPerTurn: 2,
        tokensPerAdditionalCredit: 2000,
        creditMultiplier: 2,
      },
      rateLimits: { rpm: 30, tpm: 150_000 },
      apiKey: chatgptAuth?.apiKey || resolveOpenAIApiKeySafe(),
      baseUrl: chatgptAuth?.baseUrl,
    },
    {
      provider: 'codex',
      modelId: codexModel,
      internalRole: 'codex-engineering',
      tier: 'atom',
      capabilities: ['text', 'streaming', 'tools', 'coding', 'thinking'],
      contextWindow: 200_000,
      maxOutputTokens: 8192,
      timeoutMs: deepTimeout,
      priority: 6,
      fallbackPriority: 6,
      enabled: Boolean(codexModel) && (codexAuth ? codexAuth.enabled : true),
      pricing: {
        inputUsdPer1M: 2.0,
        outputUsdPer1M: 8.0,
        minCreditsPerTurn: 1,
        tokensPerAdditionalCredit: 2500,
        creditMultiplier: 1.5,
      },
      rateLimits: { rpm: 60, tpm: 300_000 },
      apiKey: codexAuth?.apiKey || resolveOpenAIApiKeySafe(),
      baseUrl: codexAuth?.baseUrl,
    },
  ];

  return base.filter((m) => m.enabled && Boolean(m.modelId));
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

export function getModelHealth(
  provider: ProviderId,
  modelId: string,
  apiKeyOverride?: string
): ModelRuntimeHealth {
  const key = getHealthKey(provider, modelId);
  const currentFingerprint = getProviderKeyFingerprint(provider, apiKeyOverride);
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
  if (
    (state.healthStatus === 'cooldown' ||
      state.healthStatus === 'degraded' ||
      state.healthStatus === 'auth_failed') &&
    state.cooldownUntil > 0 &&
    now >= state.cooldownUntil
  ) {
    state.healthStatus = 'healthy';
    state.cooldownUntil = 0;
  }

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
    const cooldown =
      options?.retryAfterMs && options.retryAfterMs > 0
        ? Math.min(MAX_COOLDOWN_MS, options.retryAfterMs)
        : Math.min(MAX_COOLDOWN_MS, RATE_LIMIT_COOLDOWN_MS * Math.pow(2, Math.min(3, health.failureStreak - 1)));
    health.healthStatus = 'cooldown';
    health.cooldownUntil = now + cooldown;
    return health;
  }

  const expCooldown = Math.min(
    MAX_COOLDOWN_MS,
    DEFAULT_BASE_COOLDOWN_MS * Math.pow(2, Math.min(4, health.failureStreak - 1))
  );
  health.healthStatus = health.failureStreak >= 1 ? 'cooldown' : 'degraded';
  health.cooldownUntil = now + expCooldown;
  return health;
}

export function isModelHealthyAndReady(
  cfg: RegisteredModelConfig,
  now: number = Date.now()
): {
  ready: boolean;
  reason?: string;
} {
  if (!cfg.enabled) return { ready: false, reason: 'disabled' };
  if (!cfg.modelId) return { ready: false, reason: 'missing_model_env' };
  const hasKey = Boolean(cfg.apiKey || resolveProviderApiKeySafe(cfg.provider));
  if (!hasKey) return { ready: false, reason: 'missing_api_key' };

  const health = getModelHealth(cfg.provider, cfg.modelId, cfg.apiKey);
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

export function getRegisteredModels(uid?: string): RegisteredModelConfig[] {
  return buildDefaultRegistry(uid);
}

export function getModelConfig(
  provider: ProviderId,
  modelId: string,
  uid?: string
): RegisteredModelConfig | undefined {
  return buildDefaultRegistry(uid).find((m) => m.provider === provider && m.modelId === modelId);
}

export function getInternalRegistryDiagnostics(uid?: string) {
  const models = buildDefaultRegistry(uid);
  const now = Date.now();
  return models.map((cfg) => {
    const health = getModelHealth(cfg.provider, cfg.modelId, cfg.apiKey);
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

export function isCodingWorkflowPrompt(prompt: string, composerMode?: string): boolean {
  if (composerMode === 'building_workflow') return true;
  return /\b(code|debug|fix|bug|error|stack\s*trace|function|class|component|typescript|javascript|python|react|sql|npm|pip|git|refactor|compile|test|workspace|script|terminal|command|api\s*route)\b|```/i.test(
    prompt || ''
  );
}

export function classifyRequestComplexity(params: {
  prompt: string;
  historyCount?: number;
  hasImages?: boolean;
  hasPdfs?: boolean;
  composerMode?: string;
}): RequestComplexity {
  if (params.hasImages || params.hasPdfs) return 'high';
  if (
    params.composerMode === 'deep_research' ||
    params.composerMode === 'reasoning' ||
    params.composerMode === 'building_workflow'
  ) {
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
  isCodingTask: boolean;
  suggestedProvider?: ProviderId;
  skippedReasons: Record<string, string>;
}

export function routeInfraModels(params: {
  uid?: string;
  requestedTier: ModelTier;
  providerPreference?: 'auto' | ProviderPreference;
  allowFallback?: boolean;
  prompt: string;
  historyCount?: number;
  hasImages?: boolean;
  hasPdfs?: boolean;
  composerMode?: string;
  fastAnswers?: boolean;
  thinkHarder?: boolean;
  availableCredits?: number;
  isOwner?: boolean;
}): RouteModelSelection {
  const registry = buildDefaultRegistry(params.uid, params.requestedTier);
  const complexity = classifyRequestComplexity({
    prompt: params.prompt,
    historyCount: params.historyCount,
    hasImages: params.hasImages,
    hasPdfs: params.hasPdfs,
    composerMode: params.composerMode,
  });
  const isCodingTask =
    params.requestedTier === 'code' || isCodingWorkflowPrompt(params.prompt, params.composerMode);

  const pref = normalizeProviderPreference(params.providerPreference);
  const allowFallback = params.allowFallback !== false;
  const now = Date.now();
  const skippedReasons: Record<string, string> = {};

  for (const p of ['claude', 'chatgpt', 'gemini', 'codex'] as ProviderId[]) {
    const auth = params.uid ? resolveEffectiveProviderAuth(params.uid, p) : null;
    const key = auth ? auth.apiKey : resolveProviderApiKeySafe(p);
    const mod = auth ? auth.modelId : resolveModelFromEnv(p, params.requestedTier);
    if (!key) skippedReasons[`${p}:key`] = 'missing_api_key';
    else if (!mod) skippedReasons[`${p}:model`] = 'missing_model_env';
  }

  const capable = registry.filter((cfg) => {
    const keySet = Boolean(cfg.apiKey || resolveProviderApiKeySafe(cfg.provider, params.uid));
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

  const isExplicitFastTier = params.requestedTier === 'volt' || params.requestedTier === 'turbo';
  const preferCapableFirst =
    Boolean(params.thinkHarder) ||
    params.hasPdfs ||
    (!isExplicitFastTier &&
      (params.hasImages ||
        params.requestedTier === 'core' ||
        params.requestedTier === 'apex' ||
        params.requestedTier === 'code' ||
        params.requestedTier === 'vision' ||
        params.requestedTier === 'research' ||
        (!params.fastAnswers && (params.requestedTier === 'atom' || complexity === 'high'))));

  const scored = capable.map((cfg) => {
    const readiness = isModelHealthyAndReady(cfg, now);
    const health = getModelHealth(cfg.provider, cfg.modelId, cfg.apiKey);
    let score = 0;

    if (readiness.ready) score += 10_000;
    else if (readiness.reason === 'cooldown' || readiness.reason === 'local_rpm_limit') score += 500;
    else score += 0;

    if (pref !== 'auto' && cfg.provider === pref) {
      score += 2500;
    }

    if (params.requestedTier === 'volt' && cfg.internalRole === 'gemini-volt-ultra-fast') {
      score += 650;
    } else if (params.requestedTier === 'turbo' && cfg.internalRole === 'gemini-turbo-lite') {
      score += 650;
    } else if (params.requestedTier === 'volt' && cfg.internalRole === 'gemini-balanced') {
      score += 260;
    } else if (!isExplicitFastTier && cfg.internalRole === 'gemini-balanced') {
      score += 450;
    }

    if (params.requestedTier === 'research' && cfg.capabilities.includes('search_grounding')) {
      score += 1200;
    } else if (params.requestedTier === 'vision' && cfg.provider === 'gemini') {
      score += 1100;
    } else if ((isCodingTask || params.requestedTier === 'code') && cfg.provider === 'codex') {
      score += 900;
    } else if ((isCodingTask || params.requestedTier === 'code') && cfg.provider === 'claude') {
      score += 700;
    } else {
      score +=
        cfg.provider === 'gemini'
          ? 550
          : cfg.provider === 'claude'
          ? 450
          : cfg.provider === 'chatgpt'
          ? 350
          : 300;
    }

    if (preferCapableFirst) {
      score += cfg.tier === 'atom' ? 400 : 180;
    } else {
      score += cfg.tier === 'volt' ? 400 : 180;
    }

    score += Math.max(0, 100 - cfg.fallbackPriority * 10);
    score -= Math.min(80, health.failureStreak * 20);

    return { cfg, score, readiness };
  });

  scored.sort((a, b) => b.score - a.score);

  const healthyOrCooldown = scored.filter((s) => s.readiness.reason !== 'auth_cooldown');
  const finalOrdered = (healthyOrCooldown.length > 0 ? healthyOrCooldown : scored).map((s) => s.cfg);

  let candidates = finalOrdered;
  if (!allowFallback && pref !== 'auto') {
    candidates = finalOrdered.filter((c) => c.provider === pref).slice(0, 1);
  } else if (!allowFallback && pref === 'auto') {
    candidates = finalOrdered.slice(0, 1);
  }

  return {
    candidates,
    complexity,
    isCodingTask,
    suggestedProvider: isCodingTask ? 'codex' : undefined,
    skippedReasons,
  };
}

export const TOOL_TOKEN_COSTS: Record<string, number> = {
  web_research: 2,
  deep_research: 4,
  url_reader: 1,
  youtube_research: 2,
  instagram_lookup: 1,
  github_inspect: 2,
  safe_code_runner: 2,
  code_assistant: 1,
  file_reader: 1,
  weather: 1,
  news_research: 1,
  calculator: 1,
  vision_analyzer: 2,
  user_library_search: 1,
  gmail_query: 1,
  calendar_query: 1,
  memory_recall: 0,
};

export interface TurnTokenBreakdown {
  inputTokenCost: number;
  outputTokenCost: number;
  toolCost: number;
  toolsUsed: string[];
  totalCost: number;
}

export function getToolExecutionCost(toolName: string): number {
  const clean = (toolName || '').trim().toLowerCase();
  if (!clean) return 0;
  return clean in TOOL_TOKEN_COSTS ? TOOL_TOKEN_COSTS[clean] : 1;
}

export function computeTurnTokenBreakdown(params: {
  provider: ProviderId;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  toolsUsed?: string[];
  usedVision?: boolean;
  isImageGeneration?: boolean;
}): TurnTokenBreakdown {
  const inTok = Math.max(0, Math.round(params.inputTokens || 0));
  const outTok = Math.max(0, Math.round(params.outputTokens || 0));
  const toolsList = Array.isArray(params.toolsUsed)
    ? params.toolsUsed.map((t) => String(t).trim()).filter(Boolean)
    : [];

  if (params.usedVision && !toolsList.includes('vision_analyzer')) {
    toolsList.push('vision_analyzer');
  }

  if (params.isImageGeneration) {
    const imgCost = parseBoundedIntEnv(process.env.INFRA_IMAGE_CREDIT_COST, 10, 1, 100);
    return {
      inputTokenCost: 0,
      outputTokenCost: imgCost,
      toolCost: 0,
      toolsUsed: toolsList,
      totalCost: imgCost,
    };
  }

  if (inTok + outTok <= 0 && toolsList.length === 0) {
    return {
      inputTokenCost: 0,
      outputTokenCost: 0,
      toolCost: 0,
      toolsUsed: [],
      totalCost: 0,
    };
  }

  const cfg = getModelConfig(params.provider, params.modelId);
  const pricing: ModelPricingRule = cfg?.pricing || {
    inputUsdPer1M: 0.15,
    outputUsdPer1M: 0.60,
    minCreditsPerTurn: 1,
    tokensPerAdditionalCredit: 3000,
    creditMultiplier: 1,
  };

  const multiplier = Math.max(0.5, pricing.creditMultiplier || 1);
  const inputTokenCost = inTok >= 600 ? Math.max(1, Math.ceil((inTok / 1500) * multiplier)) : 0;
  const outputTokenCost = outTok > 0 ? Math.max(1, Math.ceil((outTok / 800) * multiplier)) : 0;
  const toolCost = toolsList.reduce((acc, tool) => acc + getToolExecutionCost(tool), 0);

  const rawTotal = inputTokenCost + outputTokenCost + toolCost;
  const boundedTotal = Math.max(pricing.minCreditsPerTurn, Math.min(80, rawTotal));

  return {
    inputTokenCost,
    outputTokenCost,
    toolCost,
    toolsUsed: toolsList,
    totalCost: boundedTotal,
  };
}

export function calculateCreditsForTurn(params: {
  provider: ProviderId;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  toolsUsed?: string[];
  usedVision?: boolean;
  isImageGeneration?: boolean;
}): number {
  return computeTurnTokenBreakdown(params).totalCost;
}
