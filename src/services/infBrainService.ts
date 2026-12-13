/**
 * INFRA AI Unified Service
 * Connects strictly to server-side INFRA model orchestration
 * with zero client-side API keys or browser-direct fallback calls.
 */

import { Attachment, Memory, ProviderId, ProviderPreference } from "../types";
import { auth } from "../firebase";
import { getApiUrl } from "../lib/apiBase";

export type InfraModelId =
  | 'atom'
  | 'volt'
  | 'turbo'
  | 'core'
  | 'code'
  | 'vision'
  | 'research'
  | 'apex';
export type ModelType = InfraModelId | 'fast' | 'pro' | 'brain-0.1' | 'brain-turbo';

export interface InfraModelMeta {
  id: InfraModelId;
  name: string;
  shortName: string;
  tagline: string;
  description: string;
  speedLabel: string;
  accentHex: string;
}

export const INFRA_MODEL_CATALOG: InfraModelMeta[] = [
  {
    id: 'volt',
    name: 'INFRA VOLT',
    shortName: 'VOLT',
    tagline: 'Ultra-Fast Inference',
    description: 'Sub-second responses, simple questions and instant everyday tasks.',
    speedLabel: '<1s',
    accentHex: '#4285F4',
  },
  {
    id: 'turbo',
    name: 'INFRA TURBO',
    shortName: 'TURBO',
    tagline: 'Instant Flash Lite',
    description: 'Rapid lightweight reasoning, fast drafting and quick summaries.',
    speedLabel: '<1s',
    accentHex: '#F59E0B',
  },
  {
    id: 'atom',
    name: 'INFRA ATOM',
    shortName: 'ATOM',
    tagline: 'Balanced Intelligence',
    description: 'General conversations, explanations, research and everyday assistance.',
    speedLabel: '~1.2s',
    accentHex: '#FFFFFF',
  },
  {
    id: 'code',
    name: 'INFRA CODE',
    shortName: 'CODE',
    tagline: 'Development Intelligence',
    description: 'Programming, debugging, code generation, repository analysis and dev workflows.',
    speedLabel: '~1.3s',
    accentHex: '#10B981',
  },
  {
    id: 'vision',
    name: 'INFRA VISION',
    shortName: 'VISION',
    tagline: 'Visual Intelligence',
    description: 'Image understanding, screenshot analysis, camera photos, OCR and visual documents.',
    speedLabel: '~1.3s',
    accentHex: '#EC4899',
  },
  {
    id: 'research',
    name: 'INFRA RESEARCH',
    shortName: 'RESEARCH',
    tagline: 'Research Intelligence',
    description: 'Live web search, source verification, current facts and multi-source synthesis.',
    speedLabel: 'Live Web',
    accentHex: '#22D3EE',
  },
  {
    id: 'core',
    name: 'INFRA CORE',
    shortName: 'CORE',
    tagline: 'Advanced Reasoning',
    description: 'Complex questions, deeper analysis, mathematics and difficult problems.',
    speedLabel: 'Deep',
    accentHex: '#8B5CF6',
  },
  {
    id: 'apex',
    name: 'INFRA APEX',
    shortName: 'APEX',
    tagline: 'Flagship Reasoning',
    description: 'Maximum-depth problem solving with automatic instant backup failover.',
    speedLabel: 'Pro Deep',
    accentHex: '#A855F7',
  },
];

export function normalizeClientModelType(model?: ModelType | string | null): InfraModelId {
  const val = (model || '').trim().toLowerCase();
  if (val === 'atom' || val === 'pro' || val === 'brain-0.1') {
    return 'atom';
  }
  if (val === 'turbo' || val === 'brain-turbo' || val === 'flash-lite' || val === 'instant') {
    return 'turbo';
  }
  if (val === 'apex' || val === 'deep' || val === 'hydrogen' || val === 'ultra') {
    return 'apex';
  }
  if (val === 'core' || val === 'reasoning') {
    return 'core';
  }
  if (val === 'code' || val === 'coding') {
    return 'code';
  }
  if (val === 'vision' || val === 'visual') {
    return 'vision';
  }
  if (val === 'research' || val === 'search') {
    return 'research';
  }
  return 'volt';
}

export function getInfraModelDisplayLabel(modelTier?: string | null): string {
  const normalized = normalizeClientModelType(modelTier);
  return INFRA_MODEL_CATALOG.find((m) => m.id === normalized)?.name || 'INFRA ATOM';
}

export interface BrainStatus {
  engine: string;
  status: 'ready' | 'unconfigured' | 'training_in_progress' | 'loading';
  is_loaded: boolean;
  providers?: Record<ProviderId, { configured: boolean; available: boolean; model: string }>;
  message: string;
}

export interface BrainQuota {
  limit: number;
  remaining: number;
  refillAt: number;
  refillInMs: number;
}

export interface ProviderStatusEntry {
  provider: ProviderId;
  label: string;
  configured: boolean;
  available: boolean;
  inCooldown: boolean;
  model: string;
}

export async function getInfBrainStatus(): Promise<BrainStatus> {
  try {
    const res = await fetch(getApiUrl('/api/infra/health'));
    if (res.ok) {
      return await res.json();
    }
  } catch (err) {
    console.warn("Failed to check INFRA AI status:", err);
  }
  return {
    engine: "INFRA Unified AI Orchestrator",
    status: "unconfigured",
    is_loaded: false,
    message: "Unable to reach INFRA backend health check endpoint."
  };
}

export async function getProvidersStatus(idToken?: string): Promise<ProviderStatusEntry[]> {
  try {
    const { authFetch } = await import('../lib/authFetch');
    const res = await authFetch('/api/providers/status', {
      headers: idToken ? { Authorization: `Bearer ${idToken}` } : undefined,
    });
    if (res.ok) {
      const data = await res.json();
      return Array.isArray(data?.providers) ? data.providers : [];
    }
  } catch (err) {
    console.warn("Failed to fetch provider status:", err);
  }
  return [];
}

export async function getInfBrainQuota(idToken?: string): Promise<BrainQuota> {
  try {
    const { authFetch } = await import('../lib/authFetch');
    const res = await authFetch('/api/brain/quota', {
      skipIfUnauthenticated: !idToken,
      headers: idToken ? { Authorization: `Bearer ${idToken}` } : undefined,
    });
    if (res.ok) {
      return await res.json();
    }
  } catch (err) {
    console.warn("Failed to fetch INFRA quota:", err);
  }
  return {
    limit: 2000,
    remaining: 2000,
    refillAt: Date.now() + 5 * 60 * 60 * 1000,
    refillInMs: 5 * 60 * 60 * 1000
  };
}

export async function generateChatTitle(prompt: string, idToken?: string): Promise<string> {
  try {
    const { authFetch, getFreshIdToken } = await import('../lib/authFetch');
    const resolvedToken = idToken || (await getFreshIdToken());
    if (resolvedToken) {
      const res = await authFetch('/api/title', {
        method: 'POST',
        json: true,
        headers: {
          'Authorization': `Bearer ${resolvedToken}`,
        },
        body: JSON.stringify({ message: prompt })
      });
      if (res.ok) {
        const data = await res.json();
        if (data.title && data.title !== 'New Conversation') {
          return data.title;
        }
      }
    }
  } catch (e) {
    console.warn("Failed to generate title via API:", e);
  }

  const words = prompt.trim().split(/\s+/).slice(0, 5).join(' ');
  return words.length > 30 ? words.slice(0, 30) + '...' : words || 'New Conversation';
}

export async function* getChatResponseStream(
  message: string,
  history: { role: 'user' | 'assistant'; content: string }[],
  modelType: ModelType = 'atom',
  attachments: Attachment[] = [],
  temperature: number = 0.7,
  enableSearch: boolean = false,
  idToken?: string,
  memories?: Memory[],
  customSystemInstructions?: string,
  userData?: { name?: string; email?: string; credits?: number; memories?: any[]; knowledge?: any[]; [key: string]: any },
  chatId?: string,
  agentId?: string,
  userPreferences?: any,
  options?: {
    requestId?: string;
    composerMode?: string;
    botId?: string;
    customBot?: {
      id?: string;
      name: string;
      defaultModel: InfraModelId;
      systemDirective: string;
      thinkHarder?: boolean;
    };
    thinkHarder?: boolean;
    fastAnswers?: boolean;
    webSearchEnabled?: boolean;
    librarySearchEnabled?: boolean;
    providerPreference?: ProviderPreference;
    allowFallback?: boolean;
    personalization?: any;
    pluginPermissions?: any;
    manualModel?: any;
    signal?: AbortSignal;
  }
) {
  function safeStringify(obj: any) {
    const cache = new Set();
    return JSON.stringify(obj, (_key, value) => {
      if (typeof value === 'object' && value !== null) {
        if (cache.has(value)) return;
        cache.add(value);
      }
      return value;
    });
  }

  const normalizedModel = normalizeClientModelType(modelType);
  const requestId =
    options?.requestId ||
    `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  try {
    const { getFreshIdToken } = await import('../lib/authFetch');
    let resolvedToken = idToken || (await getFreshIdToken());
    if (!resolvedToken) {
      yield {
        type: 'error',
        code: 'AUTH_REQUIRED',
        message: 'Please sign in to send messages to INFRA.',
        canRetry: false
      };
      return;
    }

    const requestPayload = safeStringify({
      requestId,
      message,
      previousMessages: history,
      modelType: normalizedModel,
      botId: options?.botId,
      customBot: options?.customBot,
      thinkHarder: Boolean(options?.thinkHarder),
      attachments,
      temperature,
      enableSearch,
      memories,
      customSystemInstructions,
      userData,
      chatId,
      agentId,
      userPreferences,
      composerMode: options?.composerMode,
      fastAnswers: options?.fastAnswers,
      webSearchEnabled: options?.webSearchEnabled ?? enableSearch,
      librarySearchEnabled: options?.librarySearchEnabled,
      providerPreference: options?.providerPreference || options?.personalization?.provider || 'auto',
      allowFallback: options?.allowFallback ?? options?.personalization?.allowFallback,
      personalization: options?.personalization,
      pluginPermissions: options?.pluginPermissions,
      manualModel: options?.manualModel
    });

    let response: Response | null = null;
    const retryDelays = [600, 1400];
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        response = await fetch(getApiUrl('/api/chat'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${resolvedToken}`
          },
          signal: options?.signal,
          body: requestPayload
        });
        if (response.status === 401 && auth.currentUser) {
          const refreshed = await getFreshIdToken({ forceRefresh: true });
          if (refreshed && refreshed !== resolvedToken) {
            resolvedToken = refreshed;
            response = await fetch(getApiUrl('/api/chat'), {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${resolvedToken}`
              },
              signal: options?.signal,
              body: requestPayload
            });
          }
        }
        break;
      } catch (fetchErr: any) {
        if (fetchErr?.name === 'AbortError' || options?.signal?.aborted) {
          throw fetchErr;
        }
        if (attempt >= retryDelays.length) {
          throw fetchErr;
        }
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            options?.signal?.removeEventListener('abort', onAbort);
            resolve();
          }, retryDelays[attempt]);
          const onAbort = () => {
            clearTimeout(timer);
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          };
          options?.signal?.addEventListener('abort', onAbort, { once: true });
        });
      }
    }

    if (!response) {
      throw new Error('Unable to reach INFRA backend server. Please check your connection.');
    }

    if (!response.ok) {
      const serverErrorText = await response.text();
      let errorMsg = response.status === 503 || response.status >= 500
        ? "INFRA is temporarily busy right now. Please try again in a moment."
        : "Request could not be processed. Please review your input or account limits.";
      let errCode = `HTTP_${response.status}`;
      let canRetry = response.status >= 500 || response.status === 429;
      if (response.status === 503) {
        try {
          const parsedErr = JSON.parse(serverErrorText);
          if (parsedErr.code) errCode = parsedErr.code;
        } catch {}
      } else {
        try {
          const parsedErr = JSON.parse(serverErrorText);
          if (parsedErr.code) errCode = parsedErr.code;
          if (typeof parsedErr.canRetry === 'boolean') canRetry = parsedErr.canRetry;
          const candidate = parsedErr.error || parsedErr.message;
          if (candidate && typeof candidate === 'string' && candidate.trim()) {
            errorMsg = candidate.trim();
          }
        } catch {
          // Non-JSON HTML/text response (e.g. proxy 502/504); keep clean fallback
        }
      }
      yield {
        type: 'error',
        code: errCode,
        message: errorMsg,
        canRetry
      };
      return;
    }

    const reader = response.body?.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = '';

    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) continue;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === '[DONE]') {
            if (dataStr === '[DONE]') return;
            continue;
          }
          try {
            const parsed = JSON.parse(dataStr);
            yield parsed;
          } catch (e: any) {
            if (e?.message && !e.message.includes('JSON')) {
              throw e;
            }
          }
        }
      }

      const trailing = buffer.trim();
      if (trailing.startsWith('data:')) {
        const dataStr = trailing.slice(5).trim();
        if (dataStr && dataStr !== '[DONE]') {
          try {
            const parsed = JSON.parse(dataStr);
            yield parsed;
          } catch {}
        }
      }
    }
  } catch (error: any) {
    if (error?.name === 'AbortError' || options?.signal?.aborted) {
      yield { type: 'aborted' };
      return;
    }
    const rawMsg = typeof error?.message === 'string' ? error.message : '';
    console.warn("INFRA AI stream interrupted:", rawMsg || "Connection reset");
    const isNetworkErr = /failed to fetch|networkerror|load failed|unable to reach/i.test(rawMsg);
    yield {
      type: 'error',
      code: isNetworkErr ? 'BACKEND_UNAVAILABLE' : 'STREAM_ERROR',
      message: isNetworkErr
        ? "Unable to connect to the INFRA backend server. Please verify the server is running and try again."
        : (rawMsg || "INFRA connection interrupted. Your message is safe — you can retry."),
      canRetry: true
    };
  }
}

export async function summarizeContent(content: string): Promise<string> {
  const clean = content.replace(/[#*`_~[\]()]/g, '').trim();
  const sentences = clean.split(/[.!?]+/).filter(s => s.trim().length > 10);
  if (sentences.length <= 3) {
    return clean.slice(0, 300);
  }
  return sentences.slice(0, 3).map(s => `• ${s.trim()}`).join('\n');
}

export interface AccountSessionPolicy {
  status: 'active' | 'blocked';
  mode: 'teen' | 'standard';
  isOwner: boolean;
  isGuest: boolean;
  code?: string;
  error?: string;
}

export async function fetchAccountSessionPolicy(idToken?: string): Promise<AccountSessionPolicy> {
  try {
    const { authFetch } = await import('../lib/authFetch');
    const res = await authFetch('/api/account/session-policy', {
      skipIfUnauthenticated: !idToken,
      headers: idToken ? { Authorization: `Bearer ${idToken}` } : undefined,
    });
    if (res.status === 401) {
      return { status: 'active', mode: 'standard', isOwner: false, isGuest: false };
    }
    const data = await res.json();
    if (res.status === 403 || data?.status === 'blocked') {
      return {
        status: 'blocked',
        mode: 'standard',
        isOwner: false,
        isGuest: Boolean(data?.isGuest),
        code: data?.code || 'AGE_ELIGIBILITY_BLOCKED',
        error: data?.error || 'Account activation is unavailable due to age eligibility requirements.',
      };
    }
    return {
      status: 'active',
      mode: data?.mode === 'teen' ? 'teen' : 'standard',
      isOwner: Boolean(data?.isOwner),
      isGuest: false,
    };
  } catch {
    return { status: 'active', mode: 'standard', isOwner: false, isGuest: false };
  }
}
