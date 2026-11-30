/**
 * Client-side URL & media src sanitization helpers.
 * Blocks javascript:, vbscript:, file:, and SVG data-URL script payloads.
 */

const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);
const SAFE_DATA_IMAGE_REGEX = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

export function sanitizeExternalHref(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  if (trimmed.startsWith('#')) {
    return trimmed;
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed, 'https://example.invalid');
    // Reject protocol-relative or unexpected base resolution unless raw explicitly has http/https/mailto
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
      return undefined;
    }
    if (!SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function sanitizeImageSrc(raw?: string | null): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }

  if (trimmed.toLowerCase().startsWith('data:')) {
    return SAFE_DATA_IMAGE_REGEX.test(trimmed) ? trimmed : undefined;
  }

  if (trimmed.toLowerCase().startsWith('blob:')) {
    return trimmed;
  }

  try {
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
      return undefined;
    }
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto !== 'https:' && proto !== 'http:') {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}
