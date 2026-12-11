import { auth } from '../firebase';
import { getApiUrl } from '../lib/apiBase';
import {
  AiConnectionInfo,
  ProviderId,
  ProviderVerificationStatus,
  TaskRoutingPrefs,
} from '../types';

export interface AiConnectionsOverview {
  providers: AiConnectionInfo[];
  routing: TaskRoutingPrefs;
  updatedAt: string;
}

const DEFAULT_ROUTING: TaskRoutingPrefs = {
  general: 'auto',
  coding: 'codex',
  research: 'gemini',
  file_editing: 'claude',
  fallbackEnabled: true,
};

async function getAuthHeaders(json = true): Promise<Record<string, string>> {
  const token = await auth.currentUser?.getIdToken().catch(() => undefined);
  const headers: Record<string, string> = {};
  if (json) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

export async function getAiConnections(): Promise<AiConnectionsOverview> {
  const headers = await getAuthHeaders(false);
  const res = await fetch(getApiUrl('/api/ai-connections'), { headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to load AI connections (${res.status})`);
  }
  return {
    providers: Array.isArray(data.providers) ? data.providers : [],
    routing: data.routing || DEFAULT_ROUTING,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString(),
  };
}

export async function updateAiConnection(
  provider: ProviderId,
  updates: {
    enabled?: boolean;
    apiKey?: string;
    clearApiKey?: boolean;
    baseUrl?: string;
    modelOverride?: string;
  }
): Promise<AiConnectionsOverview> {
  const headers = await getAuthHeaders(true);
  // Security guardrail: Gemini uses server-side environment credentials only.
  const payload: Record<string, unknown> = {
    provider,
    enabled: updates.enabled,
    clearApiKey: updates.clearApiKey,
    baseUrl: updates.baseUrl,
    modelOverride: updates.modelOverride,
  };
  if (provider !== 'gemini' && updates.apiKey !== undefined) {
    payload.apiKey = updates.apiKey;
  }
  const res = await fetch(getApiUrl('/api/ai-connections'), {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to save ${provider} connection (${res.status})`);
  }
  return {
    providers: Array.isArray(data.providers) ? data.providers : [],
    routing: data.routing || DEFAULT_ROUTING,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString(),
  };
}

export async function verifyAiConnection(provider: ProviderId): Promise<{
  ok: boolean;
  status: ProviderVerificationStatus;
  message: string;
  snapshot?: AiConnectionsOverview;
}> {
  const headers = await getAuthHeaders(true);
  const res = await fetch(getApiUrl('/api/ai-connections/verify'), {
    method: 'POST',
    headers,
    body: JSON.stringify({ provider }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !data.status) {
    throw new Error(data?.error || `Failed to verify ${provider} connection (${res.status})`);
  }
  const status: ProviderVerificationStatus = data.status || 'unverified';
  return {
    ok: status === 'verified',
    status,
    message: data.message || (status === 'verified' ? 'Connection verified.' : 'Verification failed.'),
    snapshot: data.snapshot
      ? {
          providers: Array.isArray(data.snapshot.providers) ? data.snapshot.providers : [],
          routing: data.snapshot.routing || DEFAULT_ROUTING,
          updatedAt: data.snapshot.updatedAt || new Date().toISOString(),
        }
      : undefined,
  };
}

export async function updateTaskRouting(routing: Partial<TaskRoutingPrefs>): Promise<AiConnectionsOverview> {
  const headers = await getAuthHeaders(true);
  const res = await fetch(getApiUrl('/api/ai-connections/routing'), {
    method: 'POST',
    headers,
    body: JSON.stringify(routing),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Failed to save task routing (${res.status})`);
  }
  return {
    providers: Array.isArray(data.providers) ? data.providers : [],
    routing: data.routing || DEFAULT_ROUTING,
    updatedAt: typeof data.updatedAt === 'string' ? data.updatedAt : new Date().toISOString(),
  };
}
