import { authFetch } from '../lib/authFetch';
import { getApiBaseUrl } from '../lib/apiBase';
import type { IntegrationStatus } from '../types';
import { clearWorkspaceServiceToken, connectGoogleWorkspaceService } from './authService';

export type IntegrationId =
  | 'google_drive'
  | 'github'
  | 'gmail'
  | 'google_calendar'
  | 'discord'
  | 'notion'
  | 'google_sheets'
  | 'dropbox'
  | 'gitlab'
  | 'trello'
  | 'figma'
  | 'slack'
  | 'onedrive';

export type IntegrationCategory =
  | 'Google Workspace'
  | 'Developer & Code'
  | 'Productivity'
  | 'Cloud Storage'
  | 'Communication'
  | 'Design & Product';

export interface IntegrationSettings {
  autoContext: boolean;
  readOnly: boolean;
  syncNotifications: boolean;
}

export interface IntegrationPublicView {
  id: IntegrationId;
  name: string;
  category: IntegrationCategory;
  description: string;
  brandColor: string;
  authType: 'google_workspace' | 'oauth2' | 'trello_oauth';
  scopes: string[];
  permissionsSummary: string[];
  requiredEnvVars: string[];
  defaultActionLabel: string;
  configured: boolean;
  connected: boolean;
  enabled: boolean;
  status?: IntegrationStatus;
  connectedAt?: string;
  expiresAt?: number;
  lastError?: string;
  accountLabel?: string;
  accountEmail?: string;
  settings: IntegrationSettings;
  callbackUrl: string;
}

export interface IntegrationConnectResult {
  ok: boolean;
  accountLabel?: string;
  integrations?: IntegrationPublicView[];
  message?: string;
  configRequired?: boolean;
  requiredEnvVars?: string[];
  callbackUrl?: string;
  popupBlockedUrl?: string;
  cancelled?: boolean;
}

export interface IntegrationQueryResult {
  ok: boolean;
  items: Array<{ title: string; subtitle?: string; url?: string }>;
  message: string;
  needsReconnect?: boolean;
  status?: IntegrationStatus;
}

export async function fetchIntegrations(): Promise<{
  integrations: IntegrationPublicView[];
  error?: string;
}> {
  try {
    const res = await authFetch('/api/integrations', { skipIfUnauthenticated: true });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return {
        integrations: [],
        error: data?.error || `Unable to load integrations (${res.status}).`,
      };
    }
    return {
      integrations: Array.isArray(data?.integrations) ? data.integrations : [],
    };
  } catch (err: any) {
    return {
      integrations: [],
      error: err?.message || 'Unable to reach INFRA backend server.',
    };
  }
}

export async function connectGoogleWorkspacePlugin(
  id: 'google_drive' | 'gmail' | 'google_calendar' | 'google_sheets'
): Promise<IntegrationConnectResult> {
  try {
    const { accessToken } = await connectGoogleWorkspaceService(id);
    const res = await authFetch(`/api/integrations/${encodeURIComponent(id)}/workspace/connect`, {
      method: 'POST',
      json: true,
      skipIfUnauthenticated: true,
      headers: {
        'X-Google-Access-Token': accessToken,
      },
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      return {
        ok: false,
        message: data?.error || 'Could not complete Google Workspace verification.',
      };
    }
    return {
      ok: true,
      accountLabel: data.accountLabel,
      integrations: data.integrations,
    };
  } catch (err: any) {
    const rawMsg = String(err?.message || '');
    const code = String(err?.code || '');
    const msg =
      code === 'auth/popup-closed-by-user'
        ? 'Google authorization window was closed before completion.'
        : code === 'auth/popup-blocked'
          ? 'Browser blocked the Google OAuth popup. Allow popups for this site and retry.'
          : /access_denied|403|verification/i.test(rawMsg)
            ? 'Google blocked Workspace access (Error 403: access_denied). Add this account as an OAuth Test User or complete Google app verification in Google Cloud Console.'
            : rawMsg || 'Google Workspace connection failed.';
    return { ok: false, message: msg };
  }
}

function isTrustedOAuthOrigin(origin: string): boolean {
  if (!origin) return false;
  if (origin === window.location.origin) return true;
  const apiBase = getApiBaseUrl();
  if (apiBase && origin === apiBase) return true;
  try {
    const u = new URL(origin);
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return true;
  } catch {
    return false;
  }
  return false;
}

export async function startOAuthIntegrationPopup(id: IntegrationId): Promise<IntegrationConnectResult> {
  // Pre-open blank window synchronously inside user click gesture to bypass browser popup blockers
  const popup = typeof window !== 'undefined'
    ? window.open('about:blank', `infra_oauth_${id}`, 'width=620,height=720,noopener=no')
    : null;

  try {
    const res = await authFetch(`/api/integrations/${encodeURIComponent(id)}/oauth/url`, {
      method: 'POST',
      json: true,
      skipIfUnauthenticated: true,
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));

    if (!res.ok || !data?.url) {
      if (popup && !popup.closed) popup.close();
      return {
        ok: false,
        configRequired: data?.code === 'CONFIG_REQUIRED' || res.status === 503,
        requiredEnvVars: Array.isArray(data?.requiredEnvVars) ? data.requiredEnvVars : undefined,
        callbackUrl: typeof data?.callbackUrl === 'string' ? data.callbackUrl : undefined,
        message: data?.error || 'Could not initialize OAuth authorization URL.',
      };
    }

    const authUrl: string = data.url;
    if (!popup || popup.closed) {
      return {
        ok: false,
        popupBlockedUrl: authUrl,
        message: 'Browser blocked the authorization popup. Open the authorization link below to continue.',
      };
    }

    popup.location.href = authUrl;

    return await new Promise<IntegrationConnectResult>((resolve) => {
      let settled = false;

      const cleanup = () => {
        window.removeEventListener('message', onMessage);
        clearInterval(closedPoll);
        clearTimeout(timeoutTimer);
      };

      const finish = (result: IntegrationConnectResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          if (!popup.closed) popup.close();
        } catch {}
        resolve(result);
      };

      const onMessage = async (event: MessageEvent) => {
        if (!isTrustedOAuthOrigin(event.origin)) return;
        const payload = event.data;
        if (!payload || typeof payload !== 'object') return;

        if (payload.type === 'INFRA_PLUGIN_OAUTH_SUCCESS' && payload.integrationId === id) {
          const list = await fetchIntegrations();
          finish({
            ok: true,
            accountLabel: payload.accountLabel,
            integrations: list.integrations,
          });
          return;
        }

        if (payload.type === 'INFRA_TRELLO_TOKEN_FRAGMENT' && id === 'trello') {
          try {
            const compRes = await authFetch('/api/integrations/trello/complete', {
              method: 'POST',
              json: true,
              skipIfUnauthenticated: true,
              body: JSON.stringify({ state: payload.state, token: payload.token }),
            });
            const compData = await compRes.json().catch(() => ({}));
            if (compRes.ok && compData?.success) {
              finish({
                ok: true,
                accountLabel: compData.accountLabel,
                integrations: compData.integrations,
              });
            } else {
              finish({ ok: false, message: compData?.error || 'Trello token verification failed.' });
            }
          } catch (err: any) {
            finish({ ok: false, message: err?.message || 'Trello authorization failed.' });
          }
          return;
        }

        if (payload.type === 'INFRA_PLUGIN_OAUTH_ERROR') {
          finish({
            ok: false,
            message: typeof payload.error === 'string' ? payload.error : 'Authorization cancelled or failed.',
          });
        }
      };

      window.addEventListener('message', onMessage);

      const closedPoll = setInterval(() => {
        try {
          if (popup.closed) {
            finish({ ok: false, cancelled: true, message: 'Authorization window closed before completion.' });
          }
        } catch {
          // Cross-origin window checks can ignore errors until callback navigates back
        }
      }, 500);

      const timeoutTimer = setTimeout(() => {
        finish({ ok: false, message: 'Authorization timed out after 5 minutes. Please try again.' });
      }, 5 * 60_000);
    });
  } catch (err: any) {
    if (popup && !popup.closed) popup.close();
    return {
      ok: false,
      message: err?.message || 'Failed to launch OAuth flow.',
    };
  }
}

export async function disconnectIntegrationPlugin(id: IntegrationId): Promise<{
  ok: boolean;
  integrations?: IntegrationPublicView[];
  error?: string;
}> {
  try {
    clearWorkspaceServiceToken(id);
    const res = await authFetch(`/api/integrations/${encodeURIComponent(id)}/disconnect`, {
      method: 'POST',
      json: true,
      skipIfUnauthenticated: true,
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Failed to disconnect integration.' };
    }
    return { ok: true, integrations: data.integrations };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Network error while disconnecting.' };
  }
}

export async function updateIntegrationPluginSettings(
  id: IntegrationId,
  patch: { enabled?: boolean; settings?: Partial<IntegrationSettings> }
): Promise<{ ok: boolean; integrations?: IntegrationPublicView[]; error?: string }> {
  try {
    const res = await authFetch(`/api/integrations/${encodeURIComponent(id)}/settings`, {
      method: 'PATCH',
      json: true,
      skipIfUnauthenticated: true,
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Failed to update plugin settings.' };
    }
    return { ok: true, integrations: data.integrations };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Network error saving plugin settings.' };
  }
}

export async function queryIntegrationPlugin(
  id: IntegrationId,
  query?: string
): Promise<IntegrationQueryResult> {
  try {
    const res = await authFetch(`/api/integrations/${encodeURIComponent(id)}/query`, {
      method: 'POST',
      json: true,
      skipIfUnauthenticated: true,
      body: JSON.stringify({ query: query || '' }),
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(res.ok && data?.ok),
      items: Array.isArray(data?.items) ? data.items : [],
      message: data?.message || data?.error || (res.ok ? 'Completed' : `Request failed (${res.status})`),
      needsReconnect: Boolean(data?.needsReconnect || res.status === 401),
      status: data?.status,
    };
  } catch (err: any) {
    return {
      ok: false,
      items: [],
      message: err?.message || 'Unable to query integration.',
    };
  }
}
