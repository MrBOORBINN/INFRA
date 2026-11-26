import { GoogleGenAI, ThinkingLevel, type FunctionDeclaration } from '@google/genai';
import OpenAI from 'openai';
import {
  getInfraModelProfile,
  InfraModelMode,
  parseBoundedIntEnv,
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
  ProviderId,
  recordRouteAttemptEvent,
  RequestComplexity,
  resolveGeminiApiKeySafe,
  resolveOpenAIApiKeySafe,
  routeInfraModels,
} from './modelRegistry';
import { evaluateOutputSafety, redactSecrets, TEEN_SAFETY_SYSTEM_GUARDRAIL } from './safetyEngine';

export type { ProviderId } from './modelRegistry';
export type ComposerMode = 'standard' | 'browsing' | 'deep_research' | 'reasoning' | 'building_workflow';

export const INFRA_FRIENDLY_BUSY_MESSAGE =
  'INFRA is temporarily busy. Your message is safe, and you can try again shortly.';

export interface InfraExecutionParams {
  uid: string;
  requestId?: string;
  isTeen: boolean;
  isOwner?: boolean;
  availableCredits?: number;
  modelMode: InfraModelMode;
  providerPreference?: ProviderPreference;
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

export function getGeminiClient(): GoogleGenAI | null {
  const key = resolveGeminiApiKey();
  if (!key) return null;
  const customBaseUrl = process.env.INFRA_GEMINI_BASE_URL?.trim();
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: customBaseUrl
      ? { baseUrl: customBaseUrl, headers: { 'User-Agent': 'aistudio-build' } }
      : { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export function getOpenAIClient(): OpenAI | null {
  const key = resolveOpenAIApiKey();
  if (!key) return null;
  const customBaseUrl = process.env.INFRA_OPENAI_BASE_URL?.trim();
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

  // Google Gemini API embeds google.rpc.RetryInfo { retryDelay: "12s" } in ApiError message JSON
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
      : /401|UNAUTHENTICATED|invalid.*api.*key|API_KEY_INVALID|incorrect api key/i.test(rawMsg)
      ? 401
      : /400|INVALID_ARGUMENT/i.test(rawMsg) && /key|api_key/i.test(rawMsg)
      ? 400
      : /404|NOT_FOUND/i.test(rawMsg)
      ? 404
      : /429|RESOURCE_EXHAUSTED|rate limit|quota/i.test(rawMsg)
      ? 429
      : /504|DEADLINE_EXCEEDED/i.test(rawMsg)
      ? 504
      : /503|UNAVAILABLE|overloaded/i.test(rawMsg)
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
  const atomProfile = getInfraModelProfile('atom');
  const voltProfile = getInfraModelProfile('volt');
  const hasGemini = Boolean(resolveGeminiApiKey());
  const hasOpenAI = Boolean(resolveOpenAIApiKey());

  return {
    infra: {
      available: hasGemini || hasOpenAI,
      modes: {
        atom: {
          id: 'atom',
          name: atomProfile.displayName,
          tagline: atomProfile.tagline,
          geminiModel: atomProfile.geminiModel,
          openaiModel: atomProfile.openaiModel,
        },
        volt: {
          id: 'volt',
          name: voltProfile.displayName,
          tagline: voltProfile.tagline,
          geminiModel: voltProfile.geminiModel,
          openaiModel: voltProfile.openaiModel,
        },
      },
    },
    gemini: {
      available: hasGemini,
      models: [atomProfile.geminiModel, voltProfile.geminiModel],
    },
    openai: {
      available: hasOpenAI,
      models: [atomProfile.openaiModel, voltProfile.openaiModel],
    },
  };
}

export function buildProviderPlan(params: {
  providerPreference?: ProviderPreference;
  allowFallback?: boolean;
}): ProviderId[] {
  const pref = params.providerPreference || 'auto';
  const allowFallback = params.allowFallback !== false;
  const hasGemini = Boolean(resolveGeminiApiKey());
  const hasOpenAI = Boolean(resolveOpenAIApiKey());

  if (pref === 'gemini') {
    if (allowFallback && hasOpenAI) return ['gemini', 'openai'];
    return ['gemini'];
  }
  if (pref === 'openai') {
    if (allowFallback && hasGemini) return ['openai', 'gemini'];
    return ['openai'];
  }

  const list: ProviderId[] = [];
  if (hasGemini) list.push('gemini');
  if (hasOpenAI && (allowFallback || !hasGemini)) list.push('openai');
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
  if (params.functionDecls.length > 0 && params.onToolCall) {
    toolsConfig.push({ functionDeclarations: params.functionDecls });
  } else if (params.useGoogleSearchGrounding) {
    toolsConfig.push({ googleSearch: {} });
  }

  const effectiveThinkingLevel =
    params.model === 'gemini-3.1-flash-lite'
      ? ThinkingLevel.MINIMAL
      : params.thinkingLevel === ThinkingLevel.MINIMAL
      ? ThinkingLevel.LOW
      : params.thinkingLevel;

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

  for (let step = 0; step < 3; step++) {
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
      const stream = await params.openai.chat.completions.create(
        {
          model: params.model,
          messages,
          stream: true,
          stream_options: { include_usage: true },
          max_tokens: params.maxTokens,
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
 * Unified INFRA Execution Router:
 * - Registry-driven model selection & complexity routing
 * - Jittered exponential backoff with configurable retries
 * - Provider/model cooldown circuit breaker & automatic half-open recovery
 * - Full history, system instructions, and attachment preservation across failover
 * - Friendly error masking on total outage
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

  const hasGeminiKey = Boolean(resolveGeminiApiKey());
  const hasOpenAIKey = Boolean(resolveOpenAIApiKey());
  if (!hasGeminiKey && !hasOpenAIKey) {
    throw Object.assign(
      new Error('No AI provider credentials are configured on the server.'),
      { code: 'NO_AI_PROVIDER_CONFIGURED', canRetry: false, requestId }
    );
  }

  const profile = getInfraModelProfile(modelMode);
  const startMs = Date.now();
  const hasImages = attachments.some((a) => a?.type === 'image');
  const hasPdfs = pdfParts.length > 0;

  const routing = routeInfraModels({
    requestedTier: modelMode,
    providerPreference,
    allowFallback,
    prompt,
    historyCount: history.length,
    hasImages,
    hasPdfs,
    composerMode,
    fastAnswers,
    availableCredits,
    isOwner,
  });

  if (routing.candidates.length === 0) {
    throw Object.assign(
      new Error(INFRA_FRIENDLY_BUSY_MESSAGE),
      { code: 'NO_AI_PROVIDER_CONFIGURED', canRetry: false, requestId }
    );
  }

  // Max retries defaults to 2 (i.e. up to 3 total attempts: initial + 2 retries) and guards against NaN env values
  const maxRetries = parseBoundedIntEnv(
    params.maxRetries ?? process.env.INFRA_PROVIDER_MAX_RETRIES,
    2,
    0,
    2
  );

  const enforcedSystemInstruction = isTeen
    ? `${TEEN_SAFETY_SYSTEM_GUARDRAIL}\n\n${systemInstruction}`
    : systemInstruction;

  const userMessageWithContext = extraContextText.trim()
    ? `${extraContextText.trim()}\n\n[USER MESSAGE]\n${prompt || 'Analyze the attached input.'}`
    : prompt || 'Analyze the attached input.';

  const geminiDecls = enableNativeTools ? getGeminiFunctionDeclarations(pluginPermissions) : [];
  const openAITools = enableNativeTools ? getOpenAIToolDefinitions(pluginPermissions) : [];

  const attemptedProviders: string[] = [];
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
    // Only call a cooled-down candidate if there is literally only 1 candidate left
    if (!readiness.ready && cIdx < routing.candidates.length - 1) {
      continue;
    }

    const fallbackUsed = attemptedProviders.length > 0;
    const candidateTag = `${candidate.provider}:${candidate.modelId}`;
    attemptedProviders.push(candidateTag);
    emitStatusOnce(fallbackUsed ? 'Refining response path' : 'INFRA is thinking...');

    const totalAttempts = fallbackUsed ? 1 : maxRetries + 1;
    let emittedTokensFromCandidate = false;
    let candidateLastFailure: ReturnType<typeof classifyUpstreamApiError> | null = null;

    for (let attempt = 0; attempt < totalAttempts; attempt++) {
      if (abortSignal?.aborted) {
        throw Object.assign(new Error('Generation stopped by user.'), { code: 'MODEL_ABORTED', canRetry: false, requestId });
      }

      const attemptStart = Date.now();
      markModelRequestStarted(candidate.provider, candidate.modelId);

      try {
        let out: {
          reply: string;
          inputTokens: number;
          outputTokens: number;
          totalTokens: number;
          ttftMs: number;
          toolCallsExecuted: number;
          sources: Array<{ title: string; url: string }>;
        };

        if (candidate.provider === 'gemini') {
          const ai = getGeminiClient();
          if (!ai) {
            throw Object.assign(new Error('Gemini client unavailable'), { status: 401 });
          }
          out = await runGeminiTurn({
            ai,
            model: candidate.modelId,
            thinkingLevel: candidate.tier === 'volt' ? ThinkingLevel.MINIMAL : profile.geminiThinking,
            systemInstruction: enforcedSystemInstruction,
            userMessageWithContext,
            history,
            attachments,
            pdfParts,
            functionDecls: geminiDecls,
            useGoogleSearchGrounding:
              (composerMode === 'browsing' || composerMode === 'deep_research') &&
              pluginPermissions.webGrounding !== false &&
              candidate.capabilities.includes('search_grounding'),
            timeoutMs: candidate.timeoutMs,
            abortSignal,
            onStatus: emitStatusOnce,
            onChunk: (piece) => {
              if (piece) emittedTokensFromCandidate = true;
              onChunk?.(piece);
            },
            onToolCall,
          });
        } else {
          const openai = getOpenAIClient();
          if (!openai) {
            throw Object.assign(new Error('OpenAI client unavailable'), { status: 401 });
          }
          out = await runOpenAITurn({
            openai,
            model: candidate.modelId,
            maxTokens: candidate.maxOutputTokens,
            systemInstruction: enforcedSystemInstruction,
            userMessageWithContext,
            history,
            attachments,
            tools: openAITools,
            timeoutMs: candidate.timeoutMs,
            abortSignal,
            onStatus: emitStatusOnce,
            onChunk: (piece) => {
              if (piece) emittedTokensFromCandidate = true;
              onChunk?.(piece);
            },
            onToolCall,
          });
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
          modelTier: modelMode,
          complexity: routing.complexity,
          thinkingLevel: candidate.provider === 'gemini' ? String(profile.geminiThinking) : undefined,
          fallbackUsed,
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

        // If partial output already streamed to user, do not duplicate output or silently switch mid-sentence
        if (emittedTokensFromCandidate || !classified.canRetry || attempt >= totalAttempts - 1) {
          break;
        }

        // Fast fail over on rate-limit 429 (or long Retry-After) if another healthy model is ready immediately
        const hasImmediateBackup = routing.candidates.slice(cIdx + 1).some((b) => isModelHealthyAndReady(b).ready);
        if (
          hasImmediateBackup &&
          (classified.code === 'PROVIDER_RATE_LIMITED' || (classified.retryAfterMs && classified.retryAfterMs > 5000))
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
        hint: candidateLastFailure.message.replace(/gemini-[a-z0-9.-]+|gpt-[a-z0-9.-]+/gi, 'INFRA'),
      });
    }
  }

  console.error(
    JSON.stringify({
      event: 'infra.route.exhausted',
      requestId,
      attemptedProviders,
      lastCode: (primaryTransientError || lastClassifiedError)?.code || 'PROVIDER_UNAVAILABLE',
    })
  );

  // Preserve friendly message for chat UI while exposing machine-readable code cleanly
  const terminalCode =
    lastAuthOrConfigError && attemptedProviders.length === 1
      ? lastAuthOrConfigError.code
      : (primaryTransientError || lastClassifiedError)?.code || 'PROVIDER_UNAVAILABLE';

  throw Object.assign(new Error(INFRA_FRIENDLY_BUSY_MESSAGE), {
    code: terminalCode,
    internalReason: (primaryTransientError || lastClassifiedError)?.message || 'All configured models unavailable.',
    canRetry: true,
    requestId,
    attemptedProviders,
  });
}
