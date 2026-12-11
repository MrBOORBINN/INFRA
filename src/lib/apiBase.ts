/**
 * Portable API Base URL helper for decoupled Frontend + Backend hosting.
 * When VITE_API_BASE_URL is unset, defaults cleanly to same-origin relative paths ('').
 */
export function getApiBaseUrl(): string {
  try {
    const raw = (import.meta as any)?.env?.VITE_API_BASE_URL;
    if (typeof raw === 'string' && raw.trim()) {
      return raw.trim().replace(/\/+$/, '');
    }
  } catch {
    // Ignore in non-Vite Node test environments
  }
  return '';
}

export function getApiUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const base = getApiBaseUrl();
  return base ? `${base}${normalized}` : normalized;
}

export function getWsUrl(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const base = getApiBaseUrl();
  if (base) {
    if (base.startsWith('https://')) {
      return `wss://${base.slice('https://'.length)}${normalized}`;
    }
    if (base.startsWith('http://')) {
      return `ws://${base.slice('http://'.length)}${normalized}`;
    }
    return `${base}${normalized}`;
  }
  const proto = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const host = typeof window !== 'undefined' ? window.location.host : 'localhost:3000';
  return `${proto}//${host}${normalized}`;
}

