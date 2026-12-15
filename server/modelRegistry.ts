import crypto from 'crypto';
import {
  InfraModelMode,
  isPlaceholderOrMalformedApiKey,
  normalizeModelMode,
  normalizeProviderPreference,
  parseBoundedIntEnv,
  ProviderId,
  ProviderPreference,
  resolveModelFromEnv,
  resolveRequestTimeoutMs,
} from './infraConfig';
import { resolveEffectiveProviderAuth } from './aiConnectionsService';

export type { ProviderId } from './infraConfig';
export type ModelTier = InfraModelMode | string;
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

function buildDefaultRegistry(uid?: string, requestedTier: ModelTier = 'astra'): RegisteredModelConfig[] {
  const geminiAuth = uid ? resolveEffectiveProviderAuth(uid, 'gemini') : null;
  const chatgptAuth = uid ? resolveEffectiveProviderAuth(uid, 'chatgpt') : null;
  const claudeAuth = uid ? resolveEffectiveProviderAuth(uid, 'claude') : null;
  const codexAuth = uid ? resolveEffectiveProviderAuth(uid, 'codex') : null;

  const normalizedMode = normalizeModelMode(requestedTier);
  const rawLower = String(requestedTier || '').trim().toLowerCase();
  const isDeepIdentity = normalizedMode === 'forge' || normalizedMode === 'voxel' || rawLower === 'core' || rawLower === 'apex';
  const isFableTarget = normalizedMode === 'fable' || rawLower === 'turbo';

  const fastGeminiModel = resolveModelFromEnv('gemini', 'volt') || geminiAuth?.modelId || '';
  const fableGeminiModel = isFableTarget ? resolveModelFromEnv('gemini', 'fable') : '';
  const capableGeminiModel = resolveModelFromEnv('gemini', normalizedMode) || geminiAuth?.modelId || '';
  const backupCapableGemini =
    capableGeminiModel === 'gemini-3.5-flash'
      ? ''
      : resolveModelFromEnv('gemini', 'astra') || 'gemini-3.5-flash';

  const claudeModel = claudeAuth?.modelId || resolveModelFromEnv('claude', normalizedMode);
  const chatgptFastModel = resolveModelFromEnv('chatgpt', 'fable') || chatgptAuth?.modelId || '';
  const chatgptCapableModel = resolveModelFromEnv('chatgpt', normalizedMode) || chatgptAuth?.modelId || '';
  const codexModel = codexAuth?.modelId || resolveModelFromEnv('codex', 'forge');

  const requestTimeout = resolveRequestTimeoutMs(isDeepIdentity ? 75_000 : 60_000);
  const fastTimeout = Math.min(requestTimeout, 45_000);

  const geminiEnabled = geminiAuth ? geminiAuth.enabled : true;
  const geminiApiKey = geminiAuth?.apiKey || resolveGeminiApiKeySafe();

  const base: RegisteredModelConfig[] = [
    {
      provider: 'gemini',
      modelId: fastGeminiModel,
      internalRole: 'gemini-volt-ultra-fast',
      tier: 'volt',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'pdf', 'search_grounding'],
      contextWindow: 1_000_000,
      maxOutputTokens: 8192,
      timeoutMs: fastTimeout,
      priority: 1,
      fallbackPriority: 1,
      enabled: Boolean(fastGeminiModel) && geminiEnabled,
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
      modelId: capableGeminiModel,
      internalRole: isFableTarget ? 'gemini-turbo-lite' : 'gemini-balanced',
      tier: isFableTarget ? 'volt' : 'atom',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'pdf', 'thinking', 'search_grounding', 'coding'],
      contextWindow: 1_000_000,
      maxOutputTokens: isDeepIdentity ? 16384 : 12288,
      timeoutMs: requestTimeout,
      priority: 2,
      fallbackPriority: 2,
      enabled:
        Boolean(capableGeminiModel) &&
        capableGeminiModel !== fastGeminiModel &&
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
      modelId: fableGeminiModel,
      internalRole: 'gemini-turbo-lite',
      tier: 'volt',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'pdf', 'search_grounding'],
      contextWindow: 1_000_000,
      maxOutputTokens: 8192,
      timeoutMs: fastTimeout,
      priority: 3,
      fallbackPriority: 3,
      enabled:
        Boolean(fableGeminiModel) &&
        fableGeminiModel !== fastGeminiModel &&
        fableGeminiModel !== capableGeminiModel &&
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
      modelId: backupCapableGemini,
      internalRole: 'gemini-capable-backup',
      tier: 'atom',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'pdf', 'thinking', 'search_grounding', 'coding'],
      contextWindow: 1_000_000,
      maxOutputTokens: 12288,
      timeoutMs: requestTimeout,
      priority: 4,
      fallbackPriority: 4,
      enabled:
        Boolean(backupCapableGemini) &&
        backupCapableGemini !== fastGeminiModel &&
        backupCapableGemini !== fableGeminiModel &&
        backupCapableGemini !== capableGeminiModel &&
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
      timeoutMs: requestTimeout,
      priority: 5,
      fallbackPriority: 5,
      enabled:
        geminiEnabled &&
        'gemini-4-hydrogen' !== fastGeminiModel &&
        'gemini-4-hydrogen' !== fableGeminiModel &&
        'gemini-4-hydrogen' !== capableGeminiModel &&
        'gemini-4-hydrogen' !== backupCapableGemini,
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
      timeoutMs: requestTimeout,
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
      modelId: chatgptFastModel,
      internalRole: 'chatgpt-fast',
      tier: 'volt',
      capabilities: ['text', 'streaming', 'tools', 'vision'],
      contextWindow: 128_000,
      maxOutputTokens: 4096,
      timeoutMs: fastTimeout,
      priority: 4,
      fallbackPriority: 4,
      enabled: Boolean(chatgptFastModel) && (chatgptAuth ? chatgptAuth.enabled : true),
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
      modelId: chatgptCapableModel,
      internalRole: 'chatgpt-capable',
      tier: 'atom',
      capabilities: ['text', 'streaming', 'tools', 'vision', 'thinking', 'coding'],
      contextWindow: 128_000,
      maxOutputTokens: 8192,
      timeoutMs: requestTimeout,
      priority: 5,
      fallbackPriority: 5,
      enabled:
        Boolean(chatgptCapableModel) &&
        chatgptCapableModel !== chatgptFastModel &&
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
      timeoutMs: requestTimeout,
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
  return /\b(code|debug|fix|bug|error|stack\s*trace|function|class|component|typescript|javascript|python|react|sql|npm|pip|git|refactor|compile|test|workspace|script|terminal|command|api\s*route|godot|gdscript|blender|bpy|tscn)\b|```/i.test(
    prompt || ''
  );
}

export function isSpatialOr3DPrompt(prompt: string): boolean {
  return /\b(blender|bpy|\.blend|glb|gltf|3d\s*model|mesh|shader|pbr|rigging|godot|gdscript|\.tscn|\.tres|characterbody|tilemap)\b/i.test(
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
    /\b(architect|algorithm|optimize|debug|stack trace|refactor|concurrency|race condition|typescript|postgresql|firestore rules|three\.js|webgl|theorem|proof|step-by-step|compare|analyze|blender|godot)\b/i.test(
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
  const normalizedMode = normalizeModelMode(params.requestedTier);
  const rawLower = String(params.requestedTier || '').trim().toLowerCase();
  const registry = buildDefaultRegistry(params.uid, params.requestedTier);
  const complexity = classifyRequestComplexity({
    prompt: params.prompt,
    historyCount: params.historyCount,
    hasImages: params.hasImages,
    hasPdfs: params.hasPdfs,
    composerMode: params.composerMode,
  });
  const isSpatialTask = normalizedMode === 'voxel' || isSpatialOr3DPrompt(params.prompt);
  const isCodingTask =
    normalizedMode === 'forge' ||
    isSpatialTask ||
    isCodingWorkflowPrompt(params.prompt, params.composerMode);

  const pref = normalizeProviderPreference(params.providerPreference);
  const allowFallback = params.allowFallback !== false;
  const now = Date.now();
  const skippedReasons: Record<string, string> = {};

  for (const p of ['claude', 'chatgpt', 'gemini', 'codex'] as ProviderId[]) {
    const auth = params.uid ? resolveEffectiveProviderAuth(params.uid, p) : null;
    const key = auth ? auth.apiKey : resolveProviderApiKeySafe(p);
    const mod = auth ? auth.modelId : resolveModelFromEnv(p, normalizedMode);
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

  const isFastPath =
    rawLower === 'volt' ||
    rawLower === 'turbo' ||
    normalizedMode === 'fable' ||
    (normalizedMode === 'astra' && Boolean(params.fastAnswers) && !params.thinkHarder && !params.hasImages && !params.hasPdfs);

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

    if (rawLower === 'volt' && cfg.internalRole === 'gemini-volt-ultra-fast') {
      score += 650;
    } else if ((rawLower === 'turbo' || normalizedMode === 'fable') && cfg.internalRole === 'gemini-turbo-lite') {
      score += 650;
    } else if (!isFastPath && !isCodingTask && !isSpatialTask && cfg.internalRole === 'gemini-balanced') {
      score += 450;
    } else if (isFastPath && cfg.internalRole === 'gemini-volt-ultra-fast') {
      score += 420;
    }

    if ((rawLower === 'research' || params.composerMode === 'browsing' || params.composerMode === 'deep_research') && cfg.capabilities.includes('search_grounding')) {
      score += 1200;
    } else if ((rawLower === 'vision' || params.hasImages || params.hasPdfs) && cfg.provider === 'gemini') {
      score += 1100;
    } else if (normalizedMode === 'voxel' || isSpatialTask) {
      if (cfg.provider === 'claude') score += 1250;
      else if (cfg.provider === 'codex') score += 1150;
      else if (cfg.provider === 'gemini') score += 620;
      else score += 400;
    } else if (normalizedMode === 'forge' || isCodingTask) {
      if (cfg.provider === 'codex') score += 1300;
      else if (cfg.provider === 'claude') score += 1100;
      else if (cfg.provider === 'gemini') score += 550;
      else score += 450;
    } else if (normalizedMode === 'fable') {
      if (cfg.provider === 'gemini' && cfg.internalRole === 'gemini-turbo-lite') score += 800;
      else if (cfg.provider === 'claude') score += 650;
      else if (cfg.provider === 'chatgpt') score += 550;
      else if (cfg.provider === 'gemini') score += 520;
      else score += 300;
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

    if (!isFastPath) {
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
  github_inspect_repo: 2,
  safe_code_runner: 2,
  code_assistant: 1,
  file_reader: 1,
  workspace_read_file: 1,
  workspace_search: 1,
  godot_generate_project: 2,
  godot_validate: 1,
  godot_inspect_project: 1,
  godot_update_config: 1,
  godot_repair_scene: 1,
  blender_execute_task: 3,
  blender_inspect_project: 1,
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
