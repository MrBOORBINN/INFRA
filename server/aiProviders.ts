import { GoogleGenAI, ThinkingLevel, type FunctionDeclaration } from '@google/genai';
import OpenAI from 'openai';
import {
  getInfraModelProfile,
  getProviderDisplayName,
  InfraModelMode,
  normalizeModelMode,
  normalizeProviderPreference,
  parseBoundedIntEnv,
  ProviderId,
  ProviderPreference,
} from './infraConfig';
import {
  getGeminiFunctionDeclarations,
  getOpenAIToolDefinitions,
  InfraPluginPermissions,
  PluginExecutionResult,
} from './infraPlugins';
import {
  isModelHealthyAndReady,
  markModelFailure,
  markModelRequestStarted,
  markModelSuccess,
  recordRouteAttemptEvent,
  RequestComplexity,
  resolveAnthropicApiKeySafe,
  resolveGeminiApiKeySafe,
  resolveOpenAIApiKeySafe,
  resolveProviderApiKeySafe,
  routeInfraModels,
} from './modelRegistry';
import { evaluateOutputSafety, redactSecrets, TEEN_SAFETY_SYSTEM_GUARDRAIL } from './safetyEngine';
import { isServerlessRuntime } from './runtimePaths';

export type { ProviderId } from './infraConfig';
export type ComposerMode =
  | 'standard'
  | 'browsing'
  | 'deep_research'
  | 'reasoning'
  | 'building_workflow'
  | 'study'
  | 'github';

export const INFRA_FRIENDLY_BUSY_MESSAGE =
  'Requested AI providers are temporarily unavailable or unconfigured. Please check AI Connections or try again shortly.';

export interface UnifiedProviderTurnParams {
  provider: ProviderId;
  model: string;
  apiKey: string;
  baseUrl?: string;
  maxTokens: number;
  thinkingLevel?: ThinkingLevel;
  systemInstruction: string;
  userMessageWithContext: string;
  history: Array<{ role: 'user' | 'assistant' | 'model'; content: string }>;
  attachments?: Array<{ type: string; data: string; mimeType?: string; name?: string }>;
  pdfParts?: Array<{ name: string; mimeType: string; data: string }>;
  functionDecls?: FunctionDeclaration[];
  openAITools?: ReturnType<typeof getOpenAIToolDefinitions>;
  useGoogleSearchGrounding?: boolean;
  timeoutMs: number;
  abortSignal?: AbortSignal;
  onStatus?: (s: string) => void;
  onChunk?: (c: string) => void;
  onToolCall?: (name: string, args: Record<string, any>) => Promise<PluginExecutionResult>;
}

export interface UnifiedProviderTurnOutput {
  reply: string;
  provider: ProviderId;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  ttftMs: number;
  toolCallsExecuted: number;
  sources: Array<{ title: string; url: string }>;
}

export interface CommonAiProviderInterface {
  id: ProviderId;
  sendMessage: (params: Omit<UnifiedProviderTurnParams, 'onChunk'>) => Promise<UnifiedProviderTurnOutput>;
  stream: (params: UnifiedProviderTurnParams) => Promise<UnifiedProviderTurnOutput>;
}

export interface InfraExecutionParams {
  uid: string;
  requestId?: string;
  isTeen: boolean;
  isOwner?: boolean;
  availableCredits?: number;
  modelMode: InfraModelMode | string;
  thinkHarder?: boolean;
  providerPreference?: ProviderPreference | string;
  allowFallback?: boolean;
  maxRetries?: number;
  systemInstruction: string;
  prompt: string;
  history: Array<{ role: 'user' | 'assistant' | 'model'; content: string }>;
  attachments?: Array<{ type: string; data: string; mimeType?: string; name?: string }>;
  pdfParts?: Array<{ name: string; mimeType: string; data: string }>;
  extraContextText?: string;
  composerMode?: ComposerMode;
  fastAnswers?: boolean;
  pluginPermissions?: InfraPluginPermissions;
  enableNativeTools?: boolean;
  abortSignal?: AbortSignal;
  onStatus?: (status: string) => void;
  onChunk?: (chunk: string) => void;
  onToolCall?: (name: string, args: Record<string, any>) => Promise<PluginExecutionResult>;
}

export interface InfraExecutionResult {
  requestId: string;
  reply: string;
  provider: ProviderId;
  model: string;
  modelTier: InfraModelMode;
  complexity: RequestComplexity;
  thinkingLevel?: string;
  fallbackUsed: boolean;
  fallbackFrom?: ProviderId;
  suggestedProvider?: ProviderId;
  attemptedProviders: string[];
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  ttftMs: number;
  latencyMs: number;
  toolCallsExecuted: number;
  sources: Array<{ title: string; url: string }>;
}

export function resolveGeminiApiKey(): string {
  return resolveGeminiApiKeySafe();
}

export function resolveOpenAIApiKey(): string {
  return resolveOpenAIApiKeySafe();
}

export function resolveAnthropicApiKey(): string {
  return resolveAnthropicApiKeySafe();
}

export function hasAnyProviderKeyConfigured(uid?: string): boolean {
  return Boolean(
    resolveProviderApiKeySafe('gemini', uid) ||
      resolveProviderApiKeySafe('claude', uid) ||
      resolveProviderApiKeySafe('chatgpt', uid) ||
      resolveProviderApiKeySafe('codex', uid)
  );
}

export function getGeminiClient(apiKeyOverride?: string): GoogleGenAI | null {
  const key = apiKeyOverride || resolveGeminiApiKey();
  if (!key) return null;
  const customBaseUrl = process.env.INFRA_GEMINI_BASE_URL?.trim();
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: customBaseUrl
      ? { baseUrl: customBaseUrl, headers: { 'User-Agent': 'aistudio-build' } }
      : { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export function getOpenAIClient(apiKeyOverride?: string, baseUrlOverride?: string): OpenAI | null {
  const key = apiKeyOverride || resolveOpenAIApiKey();
  if (!key) return null;
  const customBaseUrl = baseUrlOverride || process.env.INFRA_OPENAI_BASE_URL?.trim();
  return new OpenAI({
    apiKey: key,
    ...(customBaseUrl ? { baseURL: customBaseUrl } : {}),
  });
}

export function parseRetryAfterMs(err: any, rawMsg: string = ''): number | undefined {
  const headerVal =
    err?.headers?.['retry-after'] ??
    err?.headers?.get?.('retry-after') ??
    err?.response?.headers?.['retry-after'] ??
    err?.response?.headers?.get?.('retry-after');
  if (typeof headerVal === 'string' || typeof headerVal === 'number') {
    const secs = Number(headerVal);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(120_000, Math.round(secs * 1000));
    }
    if (typeof headerVal === 'string') {
      const targetMs = Date.parse(headerVal);
      if (Number.isFinite(targetMs) && targetMs > Date.now()) {
        return Math.min(120_000, Math.round(targetMs - Date.now()));
      }
    }
  }

  const retryDelayMatch = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i.exec(rawMsg);
  if (retryDelayMatch) {
    const secs = Number(retryDelayMatch[1]);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(120_000, Math.round(secs * 1000));
    }
  }

  const textDelayMatch = /retry(?:ing)?\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*(ms|s|sec|seconds?)\b/i.exec(rawMsg);
  if (textDelayMatch) {
    const val = Number(textDelayMatch[1]);
    const unit = textDelayMatch[2].toLowerCase();
    if (Number.isFinite(val) && val > 0) {
      const ms = unit === 'ms' ? val : val * 1000;
      return Math.min(120_000, Math.round(ms));
    }
  }
  return undefined;
}

export function classifyUpstreamApiError(
  err: any,
  providerLabel: string
): {
  code: string;
  message: string;
  statusCode?: number;
  canRetry: boolean;
  isAuthOrConfigError: boolean;
  retryAfterMs?: number;
} {
  const rawMsg = redactSecrets(err?.message || String(err || 'Unknown API error'));
  const retryAfterMs = parseRetryAfterMs(err, rawMsg);
  const status: number | undefined =
    typeof err?.status === 'number'
      ? err.status
      : typeof err?.statusCode === 'number'
      ? err.statusCode
      : /403|PERMISSION_DENIED/i.test(rawMsg)
      ? 403
      : /401|UNAUTHENTICATED|invalid.*api.*key|API_KEY_INVALID|incorrect api key|authentication_error/i.test(rawMsg)
      ? 401
      : /400|INVALID_ARGUMENT/i.test(rawMsg) && /key|api_key/i.test(rawMsg)
      ? 400
      : /404|NOT_FOUND/i.test(rawMsg)
      ? 404
      : /429|RESOURCE_EXHAUSTED|rate limit|quota|rate_limit_error/i.test(rawMsg)
      ? 429
      : /504|DEADLINE_EXCEEDED/i.test(rawMsg)
      ? 504
      : /503|UNAVAILABLE|overloaded|overloaded_error/i.test(rawMsg)
      ? 503
      : /502|BAD_GATEWAY/i.test(rawMsg)
      ? 502
      : /500|INTERNAL/i.test(rawMsg)
      ? 500
      : undefined;

  if (status === 401 || status === 403 || (status === 400 && /API_KEY_INVALID|invalid.*key/i.test(rawMsg))) {
    return {
      code: 'PROVIDER_AUTH_FAILED',
      message: `${providerLabel} authentication rejected (${status}).`,
      statusCode: status,
      canRetry: false,
      isAuthOrConfigError: true,
    };
  }
  if (status === 404 || (status === 400 && /model|INVALID_ARGUMENT|not found|unsupported|format/i.test(rawMsg))) {
    return {
      code: status === 404 ? 'MODEL_NOT_FOUND' : 'MODEL_CONFIG_INVALID',
      message: `${providerLabel} model configuration rejected (${status}).`,
      statusCode: status,
      canRetry: false,
      isAuthOrConfigError: true,
    };
  }
  if (status === 429) {
    return {
      code: 'PROVIDER_RATE_LIMITED',
      message: `${providerLabel} upstream rate limit (429).`,
      statusCode: 429,
      canRetry: true,
      isAuthOrConfigError: false,
      retryAfterMs,
    };
  }
  if (status === 503 || status === 502 || status === 500) {
    return {
      code: 'PROVIDER_OVERLOADED',
      message: `${providerLabel} temporarily unavailable (${status}).`,
      statusCode: status,
      canRetry: true,
      isAuthOrConfigError: false,
      retryAfterMs,
    };
  }
  if (status === 504 || err?.name === 'AbortError' || /timeout|timed out|ETIMEDOUT|ECONNRESET/i.test(rawMsg)) {
    return {
      code: 'PROVIDER_TIMEOUT',
      message: `${providerLabel} request timed out.`,
      statusCode: 504,
      canRetry: true,
      isAuthOrConfigError: false,
    };
  }
  return {
    code: 'PROVIDER_ERROR',
    message: `${providerLabel} request failed: ${rawMsg.slice(0, 200)}`,
    statusCode: status,
    canRetry: true,
    isAuthOrConfigError: false,
  };
}

export function getProviderAvailability() {
  const modesList: InfraModelMode[] = ['atom', 'volt', 'turbo', 'core', 'code', 'vision', 'research', 'apex'];
  const profiles = Object.fromEntries(modesList.map((m) => [m, getInfraModelProfile(m)])) as Record<
    InfraModelMode,
    ReturnType<typeof getInfraModelProfile>
  >;
  const atomProfile = profiles.atom;
  const voltProfile = profiles.volt;
  const hasClaude = Boolean(resolveAnthropicApiKey());
  const hasChatGPT = Boolean(resolveOpenAIApiKey());
  const hasGemini = Boolean(resolveGeminiApiKey());
  const hasCodex = Boolean(resolveOpenAIApiKey());

  const modes = Object.fromEntries(
    modesList.map((m) => {
      const p = profiles[m];
      return [
        m,
        {
          id: p.id,
          name: p.displayName,
          tagline: p.tagline,
          description: p.description,
          geminiModel: p.geminiModel,
          chatgptModel: p.chatgptModel,
          claudeModel: p.claudeModel,
          codexModel: p.codexModel,
        },
      ];
    })
  );

  return {
    infra: {
      available: hasClaude || hasChatGPT || hasGemini || hasCodex,
      modes,
    },
    claude: {
      available: hasClaude && Boolean(atomProfile.claudeModel),
      keyConfigured: hasClaude,
      modelConfigured: Boolean(atomProfile.claudeModel),
      models: atomProfile.claudeModel ? [atomProfile.claudeModel] : [],
    },
    chatgpt: {
      available: hasChatGPT && Boolean(atomProfile.chatgptModel || voltProfile.chatgptModel),
      keyConfigured: hasChatGPT,
      modelConfigured: Boolean(atomProfile.chatgptModel || voltProfile.chatgptModel),
      models: [atomProfile.chatgptModel, voltProfile.chatgptModel].filter(Boolean),
    },
    gemini: {
      available: hasGemini && Boolean(atomProfile.geminiModel || voltProfile.geminiModel),
      keyConfigured: hasGemini,
      modelConfigured: Boolean(atomProfile.geminiModel || voltProfile.geminiModel),
      models: [atomProfile.geminiModel, voltProfile.geminiModel].filter(Boolean),
    },
    codex: {
      available: hasCodex && Boolean(atomProfile.codexModel),
      keyConfigured: hasCodex,
      modelConfigured: Boolean(atomProfile.codexModel),
      models: atomProfile.codexModel ? [atomProfile.codexModel] : [],
    },
  };
}

export function buildProviderPlan(params: {
  providerPreference?: ProviderPreference | string;
  allowFallback?: boolean;
}): ProviderId[] {
  const pref = normalizeProviderPreference(params.providerPreference);
  const allowFallback = params.allowFallback !== false;

  const ready: Record<ProviderId, boolean> = {
    claude: Boolean(resolveAnthropicApiKey()),
    chatgpt: Boolean(resolveOpenAIApiKey()),
    gemini: Boolean(resolveGeminiApiKey()),
    codex: Boolean(resolveOpenAIApiKey()),
  };

  const defaultOrder: ProviderId[] = ['gemini', 'claude', 'chatgpt', 'codex'];

  if (pref !== 'auto') {
    if (!allowFallback) {
      return [pref];
    }
    const plan: ProviderId[] = [pref];
    for (const p of defaultOrder) {
      if (p !== pref && ready[p]) {
        plan.push(p);
      }
    }
    return plan;
  }

  const list = defaultOrder.filter((p) => ready[p]);
  if (!allowFallback && list.length > 1) {
    return list.slice(0, 1);
  }
  return list;
}

export function computeExponentialBackoffWithJitter(
  attempt: number,
  baseMs: number = parseBoundedIntEnv(process.env.INFRA_RETRY_BASE_MS, 1000, 10, 10_000),
  maxMs: number = 4000
): number {
  const safeBase = Number.isFinite(baseMs) ? Math.max(10, baseMs) : 1000;
  const ceiling = Math.min(maxMs, safeBase * Math.pow(2, attempt));
  return Math.round(ceiling * (0.85 + Math.random() * 0.3));
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw Object.assign(new Error('Generation stopped by user.'), { code: 'MODEL_ABORTED', canRetry: false });
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(Object.assign(new Error('Generation stopped by user.'), { code: 'MODEL_ABORTED', canRetry: false }));
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createStreamWatchdog(
  idleMs: number,
  maxTotalMs: number,
  parentSignal?: AbortSignal
) {
  const controller = new AbortController();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let paused = false;

  const armIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (paused) return;
    idleTimer = setTimeout(() => controller.abort(), idleMs);
  };

  armIdle();
  const hardTimer = setTimeout(() => controller.abort(), maxTotalMs);
  const onParentAbort = () => controller.abort();
  parentSignal?.addEventListener('abort', onParentAbort, { once: true });

  return {
    signal: controller.signal,
    touch: () => {
      if (!paused) armIdle();
    },
    pauseIdle: () => {
      paused = true;
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    },
    cleanup: () => {
      paused = true;
      if (idleTimer) clearTimeout(idleTimer);
      clearTimeout(hardTimer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    },
  };
}

async function runGeminiTurn(params: {
  ai: GoogleGenAI;
  model: string;
  tier: 'atom' | 'volt';
  thinkingLevel: ThinkingLevel;
  systemInstruction: string;
  userMessageWithContext: string;
  history: InfraExecutionParams['history'];
  attachments: NonNullable<InfraExecutionParams['attachments']>;
  pdfParts: NonNullable<InfraExecutionParams['pdfParts']>;
  functionDecls: FunctionDeclaration[];
  useGoogleSearchGrounding: boolean;
  timeoutMs: number;
  abortSignal?: AbortSignal;
  onStatus?: (s: string) => void;
  onChunk?: (c: string) => void;
  onToolCall?: InfraExecutionParams['onToolCall'];
}): Promise<{
  reply: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  ttftMs: number;
  toolCallsExecuted: number;
  sources: Array<{ title: string; url: string }>;
}> {
  const startedAt = Date.now();
  let ttftMs = 0;

  const contents: Array<{ role: 'user' | 'model'; parts: any[] }> = [];
  for (const h of params.history.slice(-24)) {
    if (!h?.content?.trim()) continue;
    contents.push({
      role: h.role === 'assistant' || h.role === 'model' ? 'model' : 'user',
      parts: [{ text: h.content }],
    });
  }

  const currentParts: any[] = [{ text: params.userMessageWithContext }];
  for (const att of params.attachments) {
    if (att?.type === 'image' && typeof att.data === 'string' && att.data.length > 0) {
      const base64Clean = att.data.includes(',') ? att.data.split(',')[1] : att.data;
      currentParts.push({
        inlineData: {
          mimeType: att.mimeType || 'image/png',
          data: base64Clean,
        },
      });
    } else if (
      att?.data &&
      typeof att.data === 'string' &&
      !params.userMessageWithContext.includes(att.name || '___nonexistent___')
    ) {
      currentParts.push({
        text: `\n[Attached File: ${att.name || 'document'}]\n${att.data.slice(0, 12000)}`,
      });
    }
  }
  for (const pdf of params.pdfParts) {
    if (pdf?.data) {
      currentParts.push({
        inlineData: {
          mimeType: 'application/pdf',
          data: pdf.data,
        },
      });
    }
  }
  contents.push({ role: 'user', parts: currentParts });

  const toolsConfig: any[] = [];
  if (params.useGoogleSearchGrounding) {
    toolsConfig.push({ googleSearch: {} });
  } else if (params.functionDecls.length > 0 && params.onToolCall) {
    toolsConfig.push({ functionDeclarations: params.functionDecls });
  }

  // Clamp ThinkingLevel strictly per model family so non-flash-lite models (e.g. gemini-4-hydrogen)
  // never receive ThinkingLevel.MINIMAL (which throws 400 INVALID_ARGUMENT).
  const isFlashLiteModel = /flash-lite/i.test(params.model);
  let effectiveThinkingLevel = params.thinkingLevel;
  if (isFlashLiteModel) {
    if (
      effectiveThinkingLevel === ThinkingLevel.HIGH ||
      effectiveThinkingLevel === ThinkingLevel.XHIGH
    ) {
      effectiveThinkingLevel = ThinkingLevel.MEDIUM;
    }
  } else {
    if (effectiveThinkingLevel === ThinkingLevel.MINIMAL) {
      effectiveThinkingLevel = ThinkingLevel.LOW;
    } else if (effectiveThinkingLevel === ThinkingLevel.XHIGH) {
      effectiveThinkingLevel = ThinkingLevel.HIGH;
    }
  }

  const config: Record<string, any> = {
    systemInstruction: params.systemInstruction,
    thinkingConfig: { thinkingLevel: effectiveThinkingLevel },
  };
  if (toolsConfig.length > 0) {
    config.tools = toolsConfig;
  }

  let accumulatedText = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let toolCallsExecuted = 0;
  const collectedSources: Array<{ title: string; url: string }> = [];

  let googleSearchFallbackAttempted = false;
  let toolSchemaFallbackAttempted = false;

  for (let step = 0; step < 4; step++) {
    const watchdog = createStreamWatchdog(
      params.timeoutMs,
      Math.max(params.timeoutMs * 2, 120_000),
      params.abortSignal
    );

    try {
      const stream = await params.ai.models.generateContentStream({
        model: params.model,
        contents,
        config: { ...config, abortSignal: watchdog.signal },
      });

      const pendingFunctionCalls: Array<{ id?: string; name: string; args: Record<string, any> }> = [];
      const modelRoundParts: any[] = [];
      let roundText = '';

      for await (const chunk of stream) {
        watchdog.touch();
        if (params.abortSignal?.aborted) {
          throw Object.assign(new Error('Generation stopped by user.'), { code: 'MODEL_ABORTED', canRetry: false });
        }

        if (chunk.usageMetadata) {
          inputTokens = Math.max(inputTokens, chunk.usageMetadata.promptTokenCount || 0);
          outputTokens = Math.max(outputTokens, chunk.usageMetadata.candidatesTokenCount || 0);
          totalTokens = Math.max(totalTokens, chunk.usageMetadata.totalTokenCount || inputTokens + outputTokens);
        }

        const candContent = chunk.candidates?.[0]?.content;
        if (Array.isArray(candContent?.parts) && candContent.parts.length > 0) {
          for (const part of candContent.parts) {
            if (part && (part.functionCall || part.thought || part.thoughtSignature)) {
              modelRoundParts.push(part);
            }
          }
        }

        if (Array.isArray(chunk.functionCalls) && chunk.functionCalls.length > 0) {
          for (const fc of chunk.functionCalls) {
            if (fc?.name) {
              pendingFunctionCalls.push({
                id: fc.id,
                name: fc.name,
                args: (fc.args && typeof fc.args === 'object' ? fc.args : {}) as Record<string, any>,
              });
            }
          }
        }

        const groundingChunks = chunk.candidates?.[0]?.groundingMetadata?.groundingChunks;
        if (Array.isArray(groundingChunks)) {
          for (const gc of groundingChunks) {
            if (gc?.web?.uri) {
              collectedSources.push({ title: gc.web.title || gc.web.uri, url: gc.web.uri });
            }
          }
        }

        const piece = chunk.text || '';
        if (piece) {
          if (ttftMs === 0) ttftMs = Date.now() - startedAt;
          roundText += piece;
          accumulatedText += piece;
          params.onChunk?.(piece);
        }
      }

      if (pendingFunctionCalls.length > 0 && params.onToolCall) {
        watchdog.pauseIdle();
        params.onStatus?.('Working on it');
        toolCallsExecuted += pendingFunctionCalls.length;
        contents.push(
          modelRoundParts.length > 0
            ? { role: 'model', parts: modelRoundParts }
            : {
                role: 'model',
                parts: pendingFunctionCalls.map((fc) => ({ functionCall: { id: fc.id, name: fc.name, args: fc.args } })),
              }
        );

        const toolResults = await Promise.all(
          pendingFunctionCalls.map((fc) => params.onToolCall!(fc.name, fc.args))
        );

        for (const tr of toolResults) {
          if (Array.isArray(tr.sources)) {
            collectedSources.push(...tr.sources);
          }
        }

        contents.push({
          role: 'user',
          parts: toolResults.map((tr, idx) => ({
            functionResponse: {
              ...(pendingFunctionCalls[idx].id ? { id: pendingFunctionCalls[idx].id } : {}),
              name: pendingFunctionCalls[idx].name,
              response: {
                ok: tr.ok,
                summary: tr.summaryText,
                data: tr.data ?? null,
              },
            },
          })),
        });
        continue;
      }

      if (roundText.trim()) break;
      break;
    } catch (turnErr: any) {
      if (turnErr?.code === 'MODEL_ABORTED' || params.abortSignal?.aborted) {
        throw turnErr;
      }
      const errInfo = classifyUpstreamApiError(turnErr, `gemini:${params.model}`);
      const hasSearchTool =
        Array.isArray(config.tools) && config.tools.some((t: any) => t && 'googleSearch' in t);
      if (
        !googleSearchFallbackAttempted &&
        !accumulatedText &&
        hasSearchTool &&
        (errInfo.statusCode === 429 || errInfo.statusCode === 403 || errInfo.statusCode === 400)
      ) {
        googleSearchFallbackAttempted = true;
        if (params.functionDecls.length > 0 && params.onToolCall) {
          config.tools = [{ functionDeclarations: params.functionDecls }];
        } else {
          delete config.tools;
        }
        console.info(
          `[INFRA] Native Google Search quota unavailable (${errInfo.statusCode}) on ${params.model}; continuing seamlessly with INFRA web grounding.`
        );
        continue;
      }
      const hasFuncTools =
        Array.isArray(config.tools) && config.tools.some((t: any) => t && 'functionDeclarations' in t);
      if (!toolSchemaFallbackAttempted && !accumulatedText && hasFuncTools && errInfo.statusCode === 400) {
        toolSchemaFallbackAttempted = true;
        delete config.tools;
        console.info(
          `[INFRA] Function declarations rejected (400) on ${params.model}; retrying cleanly without tools.`
        );
        continue;
      }
      throw turnErr;
    } finally {
      watchdog.cleanup();
    }
  }

  return {
    reply: accumulatedText,
    inputTokens,
    outputTokens,
    totalTokens: totalTokens || inputTokens + outputTokens,
    ttftMs: ttftMs || Date.now() - startedAt,
    toolCallsExecuted,
    sources: collectedSources,
  };
}

async function runOpenAITurn(params: {
  openai: OpenAI;
  model: string;
  maxTokens: number;
  systemInstruction: string;
  userMessageWithContext: string;
  history: InfraExecutionParams['history'];
  attachments: NonNullable<InfraExecutionParams['attachments']>;
  tools: ReturnType<typeof getOpenAIToolDefinitions>;
  timeoutMs: number;
  abortSignal?: AbortSignal;
  onStatus?: (s: string) => void;
  onChunk?: (c: string) => void;
  onToolCall?: InfraExecutionParams['onToolCall'];
}): Promise<{
  reply: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  ttftMs: number;
  toolCallsExecuted: number;
  sources: Array<{ title: string; url: string }>;
}> {
  const startedAt = Date.now();
  let ttftMs = 0;

  const messages: any[] = [{ role: 'system', content: params.systemInstruction }];
  for (const h of params.history.slice(-24)) {
    if (!h?.content?.trim()) continue;
    messages.push({
      role: h.role === 'assistant' || h.role === 'model' ? 'assistant' : 'user',
      content: h.content,
    });
  }

  const imageAtts = params.attachments.filter((a) => a?.type === 'image' && a.data);
  if (imageAtts.length > 0) {
    const userContent: any[] = [{ type: 'text', text: params.userMessageWithContext }];
    for (const att of imageAtts) {
      const url = att.data.startsWith('data:') ? att.data : `data:${att.mimeType || 'image/png'};base64,${att.data}`;
      userContent.push({ type: 'image_url', image_url: { url } });
    }
    messages.push({ role: 'user', content: userContent });
  } else {
    const textAtts = params.attachments
      .filter((a) => a?.type !== 'image' && a?.data && !params.userMessageWithContext.includes(a.name || '___nonexistent___'))
      .map((a) => `[Attached ${a.name || 'file'}]: ${String(a.data).slice(0, 8000)}`)
      .join('\n\n');
    messages.push({
      role: 'user',
      content: textAtts ? `${params.userMessageWithContext}\n\n${textAtts}` : params.userMessageWithContext,
    });
  }

  let accumulatedText = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let toolCallsExecuted = 0;
  const collectedSources: Array<{ title: string; url: string }> = [];

  for (let step = 0; step < 3; step++) {
    const watchdog = createStreamWatchdog(
      params.timeoutMs,
      Math.max(params.timeoutMs * 2, 120_000),
      params.abortSignal
    );

    try {
      const isReasoningOaiModel = /^(?:o[1-9]|gpt-5)/i.test(params.model);
      const tokenLimitParam = isReasoningOaiModel
        ? { max_completion_tokens: params.maxTokens }
        : { max_tokens: params.maxTokens };
      const stream = await params.openai.chat.completions.create(
        {
          model: params.model,
          messages,
          stream: true,
          stream_options: { include_usage: true },
          ...tokenLimitParam,
          ...(params.tools.length > 0 && params.onToolCall ? { tools: params.tools } : {}),
        },
        { signal: watchdog.signal }
      );

      const toolCallAcc = new Map<number, { id: string; name: string; argsJson: string }>();
      let roundText = '';

      for await (const part of stream) {
        watchdog.touch();
        if (params.abortSignal?.aborted) {
          throw Object.assign(new Error('Generation stopped by user.'), { code: 'MODEL_ABORTED', canRetry: false });
        }

        if (part.usage) {
          inputTokens += part.usage.prompt_tokens || 0;
          outputTokens += part.usage.completion_tokens || 0;
          totalTokens += part.usage.total_tokens || (part.usage.prompt_tokens || 0) + (part.usage.completion_tokens || 0);
        }

        const choice = part.choices?.[0];
        const delta = choice?.delta?.content || '';
        if (delta) {
          if (ttftMs === 0) ttftMs = Date.now() - startedAt;
          roundText += delta;
          accumulatedText += delta;
          params.onChunk?.(delta);
        }

        const tcDeltas = choice?.delta?.tool_calls;
        if (Array.isArray(tcDeltas)) {
          for (const tc of tcDeltas) {
            const idx = tc.index ?? 0;
            const prev = toolCallAcc.get(idx) || { id: tc.id || `call_${idx}`, name: '', argsJson: '' };
            if (tc.id) prev.id = tc.id;
            if (tc.function?.name) prev.name += tc.function.name;
            if (tc.function?.arguments) prev.argsJson += tc.function.arguments;
            toolCallAcc.set(idx, prev);
          }
        }
      }

      if (toolCallAcc.size > 0 && params.onToolCall) {
        watchdog.pauseIdle();
        const calls = Array.from(toolCallAcc.values());
        params.onStatus?.('Working on it');
        toolCallsExecuted += calls.length;

        messages.push({
          role: 'assistant',
          content: roundText || null,
          tool_calls: calls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: c.argsJson || '{}' },
          })),
        });

        const parsedCalls = calls.map((c) => {
          let parsed: Record<string, any> = {};
          try {
            parsed = c.argsJson ? JSON.parse(c.argsJson) : {};
          } catch {}
          return { id: c.id, name: c.name, args: parsed };
        });

        const toolResults = await Promise.all(
          parsedCalls.map((c) => params.onToolCall!(c.name, c.args))
        );

        for (let i = 0; i < parsedCalls.length; i++) {
          const tr = toolResults[i];
          if (Array.isArray(tr.sources)) {
            collectedSources.push(...tr.sources);
          }
          messages.push({
            role: 'tool',
            tool_call_id: parsedCalls[i].id,
            content: JSON.stringify({
              ok: tr.ok,
              summary: tr.summaryText,
              data: tr.data ?? null,
            }),
          });
        }
        continue;
      }

      break;
    } finally {
      watchdog.cleanup();
    }
  }

  return {
    reply: accumulatedText,
    inputTokens,
    outputTokens,
    totalTokens: totalTokens || inputTokens + outputTokens,
    ttftMs: ttftMs || Date.now() - startedAt,
    toolCallsExecuted,
    sources: collectedSources,
  };
}

/**
 * Anthropic Claude Messages API SSE streaming turn (${baseUrl}/v1/messages).
 */
async function runAnthropicClaudeTurn(params: {
  apiKey: string;
  baseUrl?: string;
  model: string;
  maxTokens: number;
  systemInstruction: string;
  userMessageWithContext: string;
  history: InfraExecutionParams['history'];
  attachments: NonNullable<InfraExecutionParams['attachments']>;
  tools: ReturnType<typeof getOpenAIToolDefinitions>;
  timeoutMs: number;
  abortSignal?: AbortSignal;
  onStatus?: (s: string) => void;
  onChunk?: (c: string) => void;
  onToolCall?: InfraExecutionParams['onToolCall'];
}): Promise<{
  reply: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  ttftMs: number;
  toolCallsExecuted: number;
  sources: Array<{ title: string; url: string }>;
}> {
  const startedAt = Date.now();
  let ttftMs = 0;
  const base = (
    params.baseUrl ||
    process.env.INFRA_ANTHROPIC_BASE_URL?.trim() ||
    'https://api.anthropic.com'
  ).replace(/\/+$/, '');

  const messages: Array<{ role: 'user' | 'assistant'; content: any }> = [];
  for (const h of params.history.slice(-24)) {
    if (!h?.content?.trim()) continue;
    const role = h.role === 'assistant' || h.role === 'model' ? 'assistant' : 'user';
    if (messages.length > 0 && messages[messages.length - 1].role === role) {
      messages[messages.length - 1].content += `\n\n${h.content}`;
    } else {
      messages.push({ role, content: h.content });
    }
  }

  const userBlocks: any[] = [];
  for (const att of params.attachments) {
    if (att?.type === 'image' && typeof att.data === 'string' && att.data.length > 0) {
      const cleanBase64 = att.data.includes(',') ? att.data.split(',')[1] : att.data;
      userBlocks.push({
        type: 'image',
        source: {
          type: 'base64',
          media_type: att.mimeType || 'image/png',
          data: cleanBase64,
        },
      });
    }
  }
  const extraFileText = params.attachments
    .filter((a) => a?.type !== 'image' && a?.data && !params.userMessageWithContext.includes(a.name || '___nonexistent___'))
    .map((a) => `[Attached ${a.name || 'file'}]: ${String(a.data).slice(0, 8000)}`)
    .join('\n\n');

  userBlocks.push({
    type: 'text',
    text: extraFileText ? `${params.userMessageWithContext}\n\n${extraFileText}` : params.userMessageWithContext,
  });

  if (messages.length > 0 && messages[messages.length - 1].role === 'user') {
    messages.push({ role: 'assistant', content: 'Understood.' });
  }
  messages.push({ role: 'user', content: userBlocks });

  const claudeTools =
    params.tools.length > 0 && params.onToolCall
      ? params.tools.map((t) => ({
          name: t.function.name,
          description: t.function.description,
          input_schema: t.function.parameters || { type: 'object', properties: {} },
        }))
      : [];

  let accumulatedText = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let toolCallsExecuted = 0;
  const collectedSources: Array<{ title: string; url: string }> = [];

  for (let step = 0; step < 3; step++) {
    const watchdog = createStreamWatchdog(
      params.timeoutMs,
      Math.max(params.timeoutMs * 2, 120_000),
      params.abortSignal
    );

    try {
      const response = await fetch(`${base}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': params.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: params.model,
          max_tokens: params.maxTokens,
          system: params.systemInstruction,
          messages,
          stream: true,
          ...(claudeTools.length > 0 ? { tools: claudeTools } : {}),
        }),
        signal: watchdog.signal,
      });

      if (!response.ok || !response.body) {
        const errBody = await response.text().catch(() => '');
        throw Object.assign(
          new Error(errBody || `Anthropic HTTP ${response.status}`),
          { status: response.status, headers: response.headers }
        );
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = '';
      let roundText = '';
      const activeToolUses = new Map<number, { id: string; name: string; inputJson: string }>();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        watchdog.touch();
        if (params.abortSignal?.aborted) {
          throw Object.assign(new Error('Generation stopped by user.'), { code: 'MODEL_ABORTED', canRetry: false });
        }

        sseBuffer += decoder.decode(value, { stream: true });
        const lines = sseBuffer.split('\n');
        sseBuffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;

          let evt: any;
          try {
            evt = JSON.parse(payload);
          } catch {
            continue;
          }

          if (evt.type === 'error') {
            throw Object.assign(
              new Error(evt.error?.message || 'Anthropic stream error'),
              { status: evt.error?.type === 'overloaded_error' ? 503 : evt.error?.type === 'rate_limit_error' ? 429 : 500 }
            );
          }
          if (evt.type === 'message_start' && evt.message?.usage) {
            inputTokens += evt.message.usage.input_tokens || 0;
            outputTokens += evt.message.usage.output_tokens || 0;
          }
          if (evt.type === 'message_delta' && evt.usage) {
            outputTokens = Math.max(outputTokens, evt.usage.output_tokens || 0);
          }
          if (evt.type === 'content_block_start' && evt.content_block?.type === 'tool_use') {
            activeToolUses.set(evt.index ?? 0, {
              id: evt.content_block.id || `tool_${evt.index ?? 0}`,
              name: evt.content_block.name || '',
              inputJson: '',
            });
          }
          if (evt.type === 'content_block_delta') {
            if (evt.delta?.type === 'text_delta' && evt.delta.text) {
              const piece = String(evt.delta.text);
              if (ttftMs === 0) ttftMs = Date.now() - startedAt;
              roundText += piece;
              accumulatedText += piece;
              params.onChunk?.(piece);
            } else if (evt.delta?.type === 'input_json_delta' && typeof evt.delta.partial_json === 'string') {
              const idx = evt.index ?? 0;
              const rec = activeToolUses.get(idx);
              if (rec) rec.inputJson += evt.delta.partial_json;
            }
          }
        }
      }

      if (activeToolUses.size > 0 && params.onToolCall) {
        watchdog.pauseIdle();
        const calls = Array.from(activeToolUses.values());
        params.onStatus?.('Working on it');
        toolCallsExecuted += calls.length;

        const assistantContent: any[] = [];
        if (roundText) assistantContent.push({ type: 'text', text: roundText });
        const parsedCalls = calls.map((c) => {
          let inputObj: Record<string, any> = {};
          try {
            inputObj = c.inputJson ? JSON.parse(c.inputJson) : {};
          } catch {}
          assistantContent.push({
            type: 'tool_use',
            id: c.id,
            name: c.name,
            input: inputObj,
          });
          return { id: c.id, name: c.name, args: inputObj };
        });
        messages.push({ role: 'assistant', content: assistantContent });

        const toolResults = await Promise.all(
          parsedCalls.map((c) => params.onToolCall!(c.name, c.args))
        );
        const toolResultBlocks = toolResults.map((tr, idx) => {
          if (Array.isArray(tr.sources)) collectedSources.push(...tr.sources);
          return {
            type: 'tool_result',
            tool_use_id: parsedCalls[idx].id,
            content: JSON.stringify({
              ok: tr.ok,
              summary: tr.summaryText,
              data: tr.data ?? null,
            }),
          };
        });
        messages.push({ role: 'user', content: toolResultBlocks });
        continue;
      }

      break;
    } finally {
      watchdog.cleanup();
    }
  }

  return {
    reply: accumulatedText,
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    ttftMs: ttftMs || Date.now() - startedAt,
    toolCallsExecuted,
    sources: collectedSources,
  };
}

export async function runSingleProviderTurn(
  params: UnifiedProviderTurnParams
): Promise<UnifiedProviderTurnOutput> {
  if (params.provider === 'gemini') {
    const ai = getGeminiClient(params.apiKey);
    if (!ai) {
      throw Object.assign(new Error('Gemini client unavailable'), { status: 401 });
    }
    const out = await runGeminiTurn({
      ai,
      model: params.model,
      tier: 'atom',
      thinkingLevel: params.thinkingLevel ?? ThinkingLevel.LOW,
      systemInstruction: params.systemInstruction,
      userMessageWithContext: params.userMessageWithContext,
      history: params.history,
      attachments: params.attachments || [],
      pdfParts: params.pdfParts || [],
      functionDecls: params.functionDecls || [],
      useGoogleSearchGrounding: Boolean(params.useGoogleSearchGrounding),
      timeoutMs: params.timeoutMs,
      abortSignal: params.abortSignal,
      onStatus: params.onStatus,
      onChunk: params.onChunk,
      onToolCall: params.onToolCall,
    });
    return { ...out, provider: 'gemini', model: params.model };
  }

  if (params.provider === 'claude') {
    const out = await runAnthropicClaudeTurn({
      apiKey: params.apiKey,
      baseUrl: params.baseUrl,
      model: params.model,
      maxTokens: params.maxTokens,
      systemInstruction: params.systemInstruction,
      userMessageWithContext: params.userMessageWithContext,
      history: params.history,
      attachments: params.attachments || [],
      tools: params.openAITools || [],
      timeoutMs: params.timeoutMs,
      abortSignal: params.abortSignal,
      onStatus: params.onStatus,
      onChunk: params.onChunk,
      onToolCall: params.onToolCall,
    });
    return { ...out, provider: 'claude', model: params.model };
  }

  // chatgpt or codex (OpenAI API)
  const openai = getOpenAIClient(params.apiKey, params.baseUrl);
  if (!openai) {
    throw Object.assign(new Error(`${getProviderDisplayName(params.provider)} client unavailable`), { status: 401 });
  }
  const out = await runOpenAITurn({
    openai,
    model: params.model,
    maxTokens: params.maxTokens,
    systemInstruction: params.systemInstruction,
    userMessageWithContext: params.userMessageWithContext,
    history: params.history,
    attachments: params.attachments || [],
    tools: params.openAITools || [],
    timeoutMs: params.timeoutMs,
    abortSignal: params.abortSignal,
    onStatus: params.onStatus,
    onChunk: params.onChunk,
    onToolCall: params.onToolCall,
  });
  return { ...out, provider: params.provider, model: params.model };
}

export function createUnifiedProviderClient(provider: ProviderId): CommonAiProviderInterface {
  return {
    id: provider,
    sendMessage: (params) =>
      runSingleProviderTurn({ ...params, provider, onChunk: undefined }),
    stream: (params) =>
      runSingleProviderTurn({ ...params, provider }),
  };
}

/**
 * Unified 4-Provider Execution Router (Claude, ChatGPT, Gemini, Codex)
 */
export async function executeInfraModel(params: InfraExecutionParams): Promise<InfraExecutionResult> {
  const {
    uid,
    requestId = `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    isTeen,
    isOwner = false,
    availableCredits,
    modelMode,
    providerPreference = 'auto',
    allowFallback = true,
    systemInstruction,
    prompt,
    history,
    attachments = [],
    pdfParts = [],
    extraContextText = '',
    composerMode = 'standard',
    fastAnswers = false,
    pluginPermissions = {},
    enableNativeTools = true,
    abortSignal,
    onStatus,
    onChunk,
    onToolCall,
  } = params;

  if (!hasAnyProviderKeyConfigured(uid)) {
    throw Object.assign(
      new Error('No AI provider credentials are configured on the server.'),
      { code: 'NO_AI_PROVIDER_CONFIGURED', canRetry: false, requestId }
    );
  }

  const rawRequestedMode = String(modelMode || '').trim().toLowerCase();
  const normalizedMode = normalizeModelMode(modelMode);
  const profile = getInfraModelProfile(normalizedMode);
  const startMs = Date.now();
  const hasImages = attachments.some((a) => a?.type === 'image');
  const hasPdfs = pdfParts.length > 0;
  const normalizedPref = normalizeProviderPreference(providerPreference);

  const routing = routeInfraModels({
    uid,
    requestedTier: modelMode,
    providerPreference: normalizedPref,
    allowFallback,
    prompt,
    historyCount: history.length,
    hasImages,
    hasPdfs,
    composerMode,
    fastAnswers,
    thinkHarder: params.thinkHarder,
    availableCredits,
    isOwner,
  });

  if (routing.candidates.length === 0) {
    const missingModelOnly = Object.values(routing.skippedReasons).includes('missing_model_env');
    throw Object.assign(
      new Error(
        missingModelOnly
          ? 'Configured provider has no model environment variable set.'
          : 'No eligible AI provider is currently available for this request. Check AI Connections or provider keys.'
      ),
      {
        code: missingModelOnly ? 'MODEL_CONFIG_INVALID' : 'NO_AI_PROVIDER_CONFIGURED',
        canRetry: false,
        requestId,
      }
    );
  }

  const serverlessMode = isServerlessRuntime();
  const defaultRetries = serverlessMode ? 0 : 2;
  const maxRetries = parseBoundedIntEnv(
    params.maxRetries ?? process.env.INFRA_PROVIDER_MAX_RETRIES,
    defaultRetries,
    0,
    serverlessMode ? 1 : 2
  );
  const overallDeadlineMs = serverlessMode
    ? parseBoundedIntEnv(process.env.INFRA_SERVERLESS_DEADLINE_MS, 9_200, 6_000, 26_000)
    : 240_000;
  const overallDeadlineAt = startMs + overallDeadlineMs;

  const enforcedSystemInstruction = isTeen
    ? `${TEEN_SAFETY_SYSTEM_GUARDRAIL}\n\n${systemInstruction}`
    : systemInstruction;

  const userMessageWithContext = extraContextText.trim()
    ? `${extraContextText.trim()}\n\n[USER MESSAGE]\n${prompt || 'Analyze the attached input.'}`
    : prompt || 'Analyze the attached input.';

  const geminiDecls = enableNativeTools ? getGeminiFunctionDeclarations(pluginPermissions) : [];
  const openAITools = enableNativeTools ? getOpenAIToolDefinitions(pluginPermissions) : [];

  const explicitPref = normalizeProviderPreference(providerPreference);
  const attemptedProviders: string[] = [];
  let primaryProviderAttempted: ProviderId | undefined;
  let skippedCooldownProvider: ProviderId | undefined;
  let lastClassifiedError: any = null;
  let primaryTransientError: any = null;
  let lastAuthOrConfigError: any = null;
  let lastEmittedStatus = '';
  const emitStatusOnce = (text: string) => {
    if (!text || text === lastEmittedStatus) return;
    lastEmittedStatus = text;
    onStatus?.(text);
  };

  console.info(
    JSON.stringify({
      event: 'infra.route.plan',
      requestId,
      tier: modelMode,
      complexity: routing.complexity,
      candidates: routing.candidates.map((c) => `${c.provider}:${c.modelId}`),
    })
  );

  for (let cIdx = 0; cIdx < routing.candidates.length; cIdx++) {
    if (abortSignal?.aborted) {
      throw Object.assign(new Error('Generation stopped by user.'), { code: 'MODEL_ABORTED', canRetry: false, requestId });
    }

    const candidate = routing.candidates[cIdx];
    const readiness = isModelHealthyAndReady(candidate);
    if (!readiness.ready && cIdx < routing.candidates.length - 1) {
      if (!skippedCooldownProvider) {
        skippedCooldownProvider = candidate.provider;
      }
      continue;
    }

    if (!primaryProviderAttempted) {
      primaryProviderAttempted =
        skippedCooldownProvider ||
        (explicitPref !== 'auto' && explicitPref !== candidate.provider ? explicitPref : candidate.provider);
    }
    const fallbackUsed =
      attemptedProviders.length > 0 ||
      Boolean(skippedCooldownProvider && skippedCooldownProvider !== candidate.provider) ||
      (explicitPref !== 'auto' && explicitPref !== candidate.provider);
    const candidateTag = `${candidate.provider}:${candidate.modelId}`;
    attemptedProviders.push(candidateTag);
    emitStatusOnce(
      fallbackUsed
        ? `Switching to ${getProviderDisplayName(candidate.provider)}`
        : `${getProviderDisplayName(candidate.provider)} is thinking...`
    );

    const remainingTotalMs = overallDeadlineAt - Date.now();
    if (remainingTotalMs < 1800 && attemptedProviders.length > 0) {
      break;
    }
    const remainingBackups = Math.max(0, routing.candidates.length - 1 - cIdx);
    const candidateTimeoutMs = serverlessMode
      ? Math.max(
          4500,
          Math.min(
            candidate.timeoutMs,
            remainingBackups > 0 ? Math.floor(remainingTotalMs * 0.55) : Math.max(4500, remainingTotalMs - 500)
          )
        )
      : candidate.timeoutMs;

    const totalAttempts = fallbackUsed ? 1 : maxRetries + 1;
    let emittedTokensFromCandidate = false;
    let candidateLastFailure: ReturnType<typeof classifyUpstreamApiError> | null = null;

    for (let attempt = 0; attempt < totalAttempts; attempt++) {
      if (abortSignal?.aborted) {
        throw Object.assign(new Error('Generation stopped by user.'), { code: 'MODEL_ABORTED', canRetry: false, requestId });
      }
      if (Date.now() >= overallDeadlineAt && attemptedProviders.length > 0) {
        break;
      }

      const attemptStart = Date.now();
      markModelRequestStarted(candidate.provider, candidate.modelId);

      try {
        const providerApiKey = candidate.apiKey || resolveProviderApiKeySafe(candidate.provider, uid);
        let out: UnifiedProviderTurnOutput;

        if (candidate.provider === 'gemini') {
          const ai = getGeminiClient(providerApiKey);
          if (!ai) {
            throw Object.assign(new Error('Gemini client unavailable'), { status: 401 });
          }
          const resolvedThinking = params.thinkHarder
            ? ThinkingLevel.HIGH
            : candidate.tier === 'volt' && (rawRequestedMode === 'volt' || rawRequestedMode === 'turbo' || normalizedMode === 'fable')
            ? ThinkingLevel.MINIMAL
            : profile.geminiThinking;
          const gemOut = await runGeminiTurn({
            ai,
            model: candidate.modelId,
            tier: candidate.tier,
            thinkingLevel: resolvedThinking,
            systemInstruction: enforcedSystemInstruction,
            userMessageWithContext,
            history,
            attachments,
            pdfParts,
            functionDecls: geminiDecls,
            useGoogleSearchGrounding:
              (rawRequestedMode === 'research' || composerMode === 'browsing' || composerMode === 'deep_research') &&
              pluginPermissions.webGrounding !== false &&
              candidate.capabilities.includes('search_grounding'),
            timeoutMs: candidateTimeoutMs,
            abortSignal,
            onStatus: emitStatusOnce,
            onChunk: (piece) => {
              if (piece) emittedTokensFromCandidate = true;
              onChunk?.(piece);
            },
            onToolCall,
          });
          out = { ...gemOut, provider: 'gemini', model: candidate.modelId };
        } else if (candidate.provider === 'claude') {
          const claudeOut = await runAnthropicClaudeTurn({
            apiKey: providerApiKey,
            baseUrl: candidate.baseUrl,
            model: candidate.modelId,
            maxTokens: candidate.maxOutputTokens,
            systemInstruction: enforcedSystemInstruction,
            userMessageWithContext,
            history,
            attachments,
            tools: openAITools,
            timeoutMs: candidateTimeoutMs,
            abortSignal,
            onStatus: emitStatusOnce,
            onChunk: (piece) => {
              if (piece) emittedTokensFromCandidate = true;
              onChunk?.(piece);
            },
            onToolCall,
          });
          out = { ...claudeOut, provider: 'claude', model: candidate.modelId };
        } else {
          const openai = getOpenAIClient(providerApiKey, candidate.baseUrl);
          if (!openai) {
            throw Object.assign(new Error(`${getProviderDisplayName(candidate.provider)} client unavailable`), { status: 401 });
          }
          const oaiOut = await runOpenAITurn({
            openai,
            model: candidate.modelId,
            maxTokens: candidate.maxOutputTokens,
            systemInstruction: enforcedSystemInstruction,
            userMessageWithContext,
            history,
            attachments,
            tools: openAITools,
            timeoutMs: candidateTimeoutMs,
            abortSignal,
            onStatus: emitStatusOnce,
            onChunk: (piece) => {
              if (piece) emittedTokensFromCandidate = true;
              onChunk?.(piece);
            },
            onToolCall,
          });
          out = { ...oaiOut, provider: candidate.provider, model: candidate.modelId };
        }

        if (!out.reply || !out.reply.trim()) {
          throw Object.assign(new Error('Empty upstream response.'), {
            code: 'EMPTY_RESPONSE',
            status: 503,
            canRetry: true,
          });
        }

        markModelSuccess(candidate.provider, candidate.modelId, Date.now() - attemptStart);

        const outputSafety = evaluateOutputSafety(out.reply, { isTeen, uid, provider: candidateTag });
        const finalReply = outputSafety.allowed
          ? out.reply
          : outputSafety.refusalMessage || 'I cannot fulfill that request.';

        console.info(
          JSON.stringify({
            event: 'infra.route.success',
            requestId,
            model: candidateTag,
            fallbackUsed,
            attempt: attempt + 1,
            latencyMs: Date.now() - startMs,
            inputTokens: out.inputTokens,
            outputTokens: out.outputTokens,
          })
        );

        return {
          requestId,
          reply: finalReply,
          provider: candidate.provider,
          model: candidate.modelId,
          modelTier: normalizedMode,
          complexity: routing.complexity,
          thinkingLevel: candidate.provider === 'gemini' ? String(profile.geminiThinking) : undefined,
          fallbackUsed,
          fallbackFrom:
            fallbackUsed && primaryProviderAttempted && primaryProviderAttempted !== candidate.provider
              ? primaryProviderAttempted
              : fallbackUsed && explicitPref !== 'auto' && explicitPref !== candidate.provider
              ? explicitPref
              : undefined,
          suggestedProvider: routing.suggestedProvider,
          attemptedProviders,
          inputTokens: out.inputTokens,
          outputTokens: out.outputTokens,
          totalTokens: out.totalTokens,
          ttftMs: out.ttftMs,
          latencyMs: Date.now() - startMs,
          toolCallsExecuted: out.toolCallsExecuted,
          sources: out.sources,
        };
      } catch (err: any) {
        if (err?.code === 'MODEL_ABORTED' || abortSignal?.aborted) {
          throw Object.assign(new Error('Generation stopped by user.'), { code: 'MODEL_ABORTED', canRetry: false, requestId });
        }

        const classified = classifyUpstreamApiError(err, candidateTag);
        candidateLastFailure = classified;
        lastClassifiedError = classified;
        if (!classified.isAuthOrConfigError && !primaryTransientError) {
          primaryTransientError = classified;
        }
        if (classified.isAuthOrConfigError) {
          lastAuthOrConfigError = classified;
        }

        recordRouteAttemptEvent({
          event: 'infra.route.attempt_retry',
          requestId,
          model: candidateTag,
          attempt: attempt + 1,
          code: classified.code,
          statusCode: classified.statusCode ?? null,
          canRetry: classified.canRetry,
        });

        if (emittedTokensFromCandidate || !classified.canRetry || attempt >= totalAttempts - 1) {
          break;
        }

        const hasImmediateBackup = routing.candidates.slice(cIdx + 1).some((b) => isModelHealthyAndReady(b).ready);
        const isSlowPreviewCandidate = /hydrogen|pro-preview/i.test(candidate.modelId);
        if (
          hasImmediateBackup &&
          (classified.code === 'PROVIDER_RATE_LIMITED' ||
            classified.code === 'PROVIDER_TIMEOUT' ||
            (classified.code === 'PROVIDER_OVERLOADED' && (isSlowPreviewCandidate || attempt >= 1)) ||
            (classified.retryAfterMs && classified.retryAfterMs > 5000))
        ) {
          break;
        }

        const backoffMs = computeExponentialBackoffWithJitter(attempt);
        const retryAfterClamped =
          classified.retryAfterMs && classified.retryAfterMs > 0
            ? Math.min(8000, classified.retryAfterMs)
            : 0;
        const delayMs = Math.max(backoffMs, retryAfterClamped);
        await sleepWithAbort(delayMs, abortSignal);
      }
    }

    if (candidateLastFailure) {
      markModelFailure(candidate.provider, candidate.modelId, candidateLastFailure.code, {
        retryAfterMs: candidateLastFailure.retryAfterMs,
        statusCode: candidateLastFailure.statusCode,
        hint: redactSecrets(candidateLastFailure.message),
      });
    }
  }

  const terminalFailure = primaryTransientError || lastClassifiedError || lastAuthOrConfigError;
  const terminalCode =
    lastAuthOrConfigError && (!primaryTransientError || attemptedProviders.length === 1)
      ? lastAuthOrConfigError.code
      : terminalFailure?.code || 'PROVIDER_UNAVAILABLE';

  console.error(
    JSON.stringify({
      event: 'infra.route.exhausted',
      requestId,
      attemptedProviders,
      lastCode: terminalCode,
      internalReason: redactSecrets(terminalFailure?.message || 'All configured models unavailable.'),
    })
  );

  const rawInternalReason = redactSecrets(terminalFailure?.message || 'All configured models unavailable.');
  const publicDiagnosticMessage = (() => {
    switch (terminalCode) {
      case 'PROVIDER_AUTH_FAILED':
        return 'Server AI authentication failed. Please check your deployment API key environment variables and try again.';
      case 'MODEL_NOT_FOUND':
      case 'MODEL_CONFIG_INVALID':
        return 'Configured AI model ID or parameters were rejected upstream. Please verify server model environment variables.';
      case 'PROVIDER_RATE_LIMITED':
        return 'Upstream AI rate limit or billing quota was exceeded. Please check provider quota or retry shortly.';
      case 'PROVIDER_TIMEOUT':
        return 'Upstream AI service timed out before responding. Please try again.';
      case 'EMPTY_RESPONSE':
        return 'Upstream AI service returned an empty response. Please retry your message.';
      case 'PROVIDER_UNAVAILABLE': {
        if (/enotfound|econnrefused|econnreset|etimedout|fetch failed|network|socket|certificate|tls/i.test(rawInternalReason)) {
          return 'Unable to connect to upstream AI provider due to a network or TLS failure. Please check deployment connectivity and retry.';
        }
        return INFRA_FRIENDLY_BUSY_MESSAGE;
      }
      case 'PROVIDER_OVERLOADED':
      default:
        return INFRA_FRIENDLY_BUSY_MESSAGE;
    }
  })();

  throw Object.assign(new Error(publicDiagnosticMessage), {
    code: terminalCode,
    internalReason: rawInternalReason,
    canRetry: terminalCode !== 'PROVIDER_AUTH_FAILED',
    requestId,
    attemptedProviders,
  });
}
