/**
 * INFRA AI Unified Service
 * Connects to INFRA ATOM (Balanced Intelligence) and INFRA VOLT (High-Speed Inference)
 * powered by real Gemini and OpenAI inference on the server.
 */

import { Attachment, Memory } from "../types";

export type ModelType = 'atom' | 'volt' | 'fast' | 'pro' | 'brain-0.1' | 'brain-turbo';

export function normalizeClientModelType(model?: ModelType | string | null): 'atom' | 'volt' {
  const val = (model || '').trim().toLowerCase();
  if (val === 'atom' || val === 'pro' || val === 'brain-0.1') {
    return 'atom';
  }
  return 'volt';
}

export interface BrainStatus {
  engine: string;
  status: 'ready' | 'unconfigured' | 'training_in_progress' | 'loading';
  is_loaded: boolean;
  providers?: any;
  message: string;
}

export interface BrainQuota {
  limit: number;
  remaining: number;
  refillAt: number;
  refillInMs: number;
}

export async function getInfBrainStatus(): Promise<BrainStatus> {
  try {
    const res = await fetch('/api/infra/health');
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

export async function getInfBrainQuota(idToken?: string): Promise<BrainQuota> {
  try {
    const headers: Record<string, string> = {};
    if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
    const res = await fetch('/api/brain/quota', { headers });
    if (res.ok) {
      return await res.json();
    }
  } catch (err) {
    console.warn("Failed to fetch INFRA quota:", err);
  }
  return {
    limit: 2000,
    remaining: 2000,
    refillAt: Date.now() + 24 * 60 * 60 * 1000,
    refillInMs: 24 * 60 * 60 * 1000
  };
}

export async function generateChatTitle(prompt: string): Promise<string> {
  try {
    const res = await fetch('/api/title', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: prompt })
    });
    if (res.ok) {
      const data = await res.json();
      if (data.title && data.title !== 'New Conversation') {
        return data.title;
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
  modelType: ModelType = 'volt',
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
    fastAnswers?: boolean;
    webSearchEnabled?: boolean;
    librarySearchEnabled?: boolean;
    providerPreference?: 'auto' | 'gemini' | 'openai';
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
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    if (idToken) {
      headers['Authorization'] = `Bearer ${idToken}`;
    } else if (typeof window !== 'undefined') {
      let guestId = localStorage.getItem('infra_guest_id');
      if (!guestId) {
        guestId = `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        try { localStorage.setItem('infra_guest_id', guestId); } catch {}
      }
      headers['X-Guest-Id'] = guestId;
    }

    const requestPayload = safeStringify({
      requestId,
      message,
      previousMessages: history,
      modelType: normalizedModel,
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
      providerPreference: options?.providerPreference || options?.personalization?.provider,
      allowFallback: options?.allowFallback ?? options?.personalization?.allowFallback,
      personalization: options?.personalization,
      pluginPermissions: options?.pluginPermissions,
      manualModel: options?.manualModel
    });

    let response: Response | null = null;
    const retryDelays = [600, 1400];
    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        response = await fetch('/api/chat', {
          method: 'POST',
          headers,
          signal: options?.signal,
          body: requestPayload
        });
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
      throw new Error('Unable to establish chat connection.');
    }

    if (!response.ok) {
      const serverErrorText = await response.text();
      let errorMsg = "INFRA is temporarily busy. Your message is safe, and you can try again shortly.";
      let errCode = `HTTP_${response.status}`;
      let canRetry = true;
      try {
        const parsedErr = JSON.parse(serverErrorText);
        if (parsedErr.code) errCode = parsedErr.code;
        if (typeof parsedErr.canRetry === 'boolean') canRetry = parsedErr.canRetry;
        const candidate = parsedErr.error || parsedErr.message;
        if (candidate && !/gemini|openai|gpt-|google|\b(500|502|503|504|429)\b/i.test(String(candidate))) {
          errorMsg = candidate;
        }
      } catch {
        // Keep friendly fallback error message on non-JSON responses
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
    const safeMsg =
      rawMsg && !/gemini|openai|gpt-|google|\b(500|502|503|504|429)\b|failed to fetch|networkerror|unable to establish/i.test(rawMsg)
        ? rawMsg
        : "INFRA is temporarily busy. Your message is safe, and you can try again shortly.";
    yield {
      type: 'error',
      message: safeMsg,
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
  code?: string;
  error?: string;
}

export async function fetchAccountSessionPolicy(idToken?: string): Promise<AccountSessionPolicy> {
  try {
    const headers: Record<string, string> = {};
    if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
    const res = await fetch('/api/account/session-policy', { headers });
    const data = await res.json();
    if (res.status === 403 || data?.status === 'blocked') {
      return {
        status: 'blocked',
        mode: 'standard',
        code: data?.code || 'AGE_ELIGIBILITY_BLOCKED',
        error: data?.error || 'Account activation is unavailable due to age eligibility requirements.',
      };
    }
    return {
      status: 'active',
      mode: data?.mode === 'teen' ? 'teen' : 'standard',
    };
  } catch {
    return { status: 'active', mode: 'standard' };
  }
}
