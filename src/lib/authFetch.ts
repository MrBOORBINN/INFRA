import { auth } from '../firebase';
import { getApiUrl } from './apiBase';

export interface TokenResolveOptions {
  forceRefresh?: boolean;
  allowAnonymous?: boolean;
  fallbackUser?: { getIdToken?: (forceRefresh?: boolean) => Promise<string> } | null;
}

const AUTH_READY_TIMEOUT_MS = 4000;

export async function waitForFirebaseAuthReady(): Promise<void> {
  try {
    if (typeof (auth as any).authStateReady === 'function') {
      await Promise.race([
        (auth as any).authStateReady(),
        new Promise<void>((resolve) => setTimeout(resolve, AUTH_READY_TIMEOUT_MS)),
      ]);
    }
  } catch {
    // Ignore readiness errors in non-browser/test environments
  }
}

export async function getFreshIdToken(options: TokenResolveOptions = {}): Promise<string | null> {
  const { forceRefresh = false, allowAnonymous = false, fallbackUser } = options;
  await waitForFirebaseAuthReady();

  const activeUser = auth.currentUser;
  if (activeUser) {
    if (!allowAnonymous && activeUser.isAnonymous) {
      return null;
    }
    try {
      const token = await activeUser.getIdToken(forceRefresh);
      if (token) return token;
    } catch {
      // Fallback below if provided
    }
  }

  if (fallbackUser && typeof fallbackUser.getIdToken === 'function') {
    try {
      const token = await fallbackUser.getIdToken(forceRefresh);
      if (token) return token;
    } catch {
      return null;
    }
  }

  return null;
}

export async function buildAuthHeaders(
  options: TokenResolveOptions & {
    json?: boolean;
    extra?: Record<string, string>;
  } = {}
): Promise<Record<string, string> | null> {
  const { json = false, extra, ...tokenOpts } = options;
  const token = await getFreshIdToken(tokenOpts);
  if (!token) return null;
  const headers: Record<string, string> = { ...(extra || {}) };
  if (json && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

export interface AuthFetchInit extends RequestInit {
  json?: boolean;
  allowAnonymous?: boolean;
  fallbackUser?: { getIdToken?: (forceRefresh?: boolean) => Promise<string> } | null;
  skipIfUnauthenticated?: boolean;
}

/**
 * Authenticated fetch wrapper:
 * - Waits for Firebase Auth hydration (authStateReady)
 * - Attaches a fresh Firebase ID Bearer token
 * - Automatically retries once with getIdToken(true) if the server returns 401
 */
export async function authFetch(pathOrUrl: string, init: AuthFetchInit = {}): Promise<Response> {
  const {
    json = false,
    allowAnonymous = false,
    fallbackUser,
    skipIfUnauthenticated = false,
    headers: initHeaders,
    ...fetchInit
  } = init;

  const url = pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://')
    ? pathOrUrl
    : getApiUrl(pathOrUrl);

  const token = await getFreshIdToken({ forceRefresh: false, allowAnonymous, fallbackUser });
  if (!token && skipIfUnauthenticated) {
    return new Response(
      JSON.stringify({ error: 'Please sign in to access this feature.', code: 'AUTH_REQUIRED' }),
      { status: 401, headers: { 'Content-Type': 'application/json' } }
    );
  }

  const makeHeaders = (bearer: string | null): Headers => {
    const h = new Headers(initHeaders || undefined);
    if (json && !h.has('Content-Type')) {
      h.set('Content-Type', 'application/json');
    }
    if (bearer) {
      h.set('Authorization', `Bearer ${bearer}`);
    }
    return h;
  };

  let res = await fetch(url, {
    ...fetchInit,
    headers: makeHeaders(token),
  });

  if (res.status === 401 && (auth.currentUser || fallbackUser)) {
    const refreshed = await getFreshIdToken({ forceRefresh: true, allowAnonymous, fallbackUser });
    if (refreshed && refreshed !== token) {
      res = await fetch(url, {
        ...fetchInit,
        headers: makeHeaders(refreshed),
      });
    }
  }

  return res;
}
