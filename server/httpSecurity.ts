import crypto from 'crypto';
import type express from 'express';
import type { VerifiedFirebaseUser } from './firebaseAdmin';

const DEFAULT_DEV_ORIGINS = [
  'http://localhost:3000',
  'https://localhost:3000',
  'http://127.0.0.1:3000',
  'https://ais-dev-gd6n3d5iy5jn2kc2eheoy4-288275379223.asia-east1.run.app',
  'https://ais-pre-gd6n3d5iy5jn2kc2eheoy4-288275379223.asia-east1.run.app',
];

export function getAllowedOrigins(): Set<string> {
  const allowed = new Set<string>(DEFAULT_DEV_ORIGINS);
  const envOriginCandidates = [
    ...(process.env.ALLOWED_ORIGIN || '').split(','),
    process.env.APP_URL || '',
    process.env.APP_BASE_URL || '',
    process.env.PUBLIC_APP_URL || '',
    process.env.URL || '',
    process.env.DEPLOY_PRIME_URL || '',
    process.env.DEPLOY_URL || '',
  ];
  for (const item of envOriginCandidates) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    try {
      allowed.add(new URL(trimmed).origin);
    } catch {
      // Ignore malformed origin entries safely
    }
  }
  return allowed;
}

export function isOriginAllowed(origin?: string | null): boolean {
  if (!origin || typeof origin !== 'string') return false;
  try {
    const parsed = new URL(origin);
    const normalized = parsed.origin;
    if (getAllowedOrigins().has(normalized)) return true;
    // Allow same-platform Netlify preview/branch deploys when running inside Netlify runtime
    if (
      Boolean(process.env.NETLIFY || process.env.SITE_NAME) &&
      parsed.protocol === 'https:' &&
      /^[a-z0-9-]+\.netlify\.app$/i.test(parsed.hostname)
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function buildCorsHeaders(
  origin?: string | null,
  methods: string = 'GET, POST, OPTIONS'
): Record<string, string> {
  if (!origin || !isOriginAllowed(origin)) return {};
  const normalized = new URL(origin).origin;
  return {
    'Access-Control-Allow-Origin': normalized,
    Vary: 'Origin',
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-admin-token, X-Google-Access-Token',
  };
}

export function strictCorsMiddleware(
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  if (reqOrigin && isOriginAllowed(reqOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', new URL(reqOrigin).origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token, X-Google-Access-Token');
  }
  if (req.method === 'OPTIONS') {
    res.sendStatus(204);
    return;
  }
  next();
}

export function securityHeadersMiddleware(
  _req: express.Request,
  res: express.Response,
  next: express.NextFunction
): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self), interest-cohort=()');
  next();
}

const rateLimitBuckets = new Map<string, number[]>();

export function checkRateLimit(bucketKey: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const cutoff = now - windowMs;
  const prev = rateLimitBuckets.get(bucketKey) || [];
  const recent = prev.filter((ts) => ts > cutoff);
  if (recent.length >= maxRequests) {
    rateLimitBuckets.set(bucketKey, recent);
    return false;
  }
  recent.push(now);
  rateLimitBuckets.set(bucketKey, recent);
  if (rateLimitBuckets.size > 5000) {
    const oldestKey = rateLimitBuckets.keys().next().value;
    if (oldestKey) rateLimitBuckets.delete(oldestKey);
  }
  return true;
}

export function createRateLimiter(
  prefix: string,
  maxRequests: number,
  windowMs: number
): express.RequestHandler {
  return (req, res, next) => {
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${prefix}:${ip}`;
    if (!checkRateLimit(key, maxRequests, windowMs)) {
      res.status(429).json({
        error: 'Rate limit exceeded. Please wait briefly before trying again.',
        code: 'RATE_LIMITED',
      });
      return;
    }
    next();
  };
}

/**
 * Reads owner emails exclusively from process.env.OWNER_EMAILS (comma-separated).
 * Empty OWNER_EMAILS => zero owners (fail-closed).
 */
export function getOwnerEmails(): string[] {
  const raw = process.env.OWNER_EMAILS || '';
  return raw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.length > 3 && e.includes('@'));
}

export function isSystemOwnerEmail(email?: string | null): boolean {
  if (!email || typeof email !== 'string') return false;
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  const owners = getOwnerEmails();
  if (owners.length === 0) return false;
  return owners.includes(normalized);
}

export function isVerifiedOwner(authUser?: VerifiedFirebaseUser | null): boolean {
  if (!authUser) return false;
  if (authUser.isAnonymous) return false;
  if (authUser.emailVerified !== true) return false;
  return isSystemOwnerEmail(authUser.email);
}

/**
 * Constant-time validation for ADMIN_TOKEN. Returns { configured: boolean, valid: boolean }.
 * When ADMIN_TOKEN is unset/empty, configured=false and valid=false (fail-closed -> 503).
 */
export function validateAdminToken(providedToken?: string | null): {
  configured: boolean;
  valid: boolean;
} {
  const expected = (process.env.ADMIN_TOKEN || '').trim();
  if (!expected) {
    return { configured: false, valid: false };
  }
  const provided = typeof providedToken === 'string' ? providedToken.trim() : '';
  if (!provided) {
    return { configured: true, valid: false };
  }
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    return { configured: true, valid: false };
  }
  return {
    configured: true,
    valid: crypto.timingSafeEqual(a, b),
  };
}
