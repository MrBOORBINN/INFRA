import { getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAnonymous: boolean;
  signInProvider: string;
  customAttributes: Record<string, any>;
}

const VERIFIED_TOKEN_CACHE_TTL_MS = 60_000;
const verifiedTokenCache = new Map<string, { expiresAt: number; user: VerifiedFirebaseUser }>();

function getFirebaseAdminApp(): App {
  if (getApps().length > 0) {
    return getApp();
  }
  const projectId =
    process.env.FIREBASE_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    process.env.GCLOUD_PROJECT ||
    firebaseConfig.projectId;
  return initializeApp({ projectId });
}

function pruneTokenCache(now: number): void {
  if (verifiedTokenCache.size <= 500) return;
  for (const [key, entry] of verifiedTokenCache.entries()) {
    if (entry.expiresAt <= now) {
      verifiedTokenCache.delete(key);
    }
  }
  if (verifiedTokenCache.size > 500) {
    verifiedTokenCache.clear();
  }
}

/**
 * Verifies a raw Firebase ID token locally/via Google public JWKS using Firebase Admin SDK.
 * Never passes checkRevoked=true (Starter Tier IAM safe — requires zero extra GCP IAM roles).
 */
export async function verifyRawFirebaseIdToken(token: string): Promise<VerifiedFirebaseUser | null> {
  const trimmed = String(token || '').trim();
  if (!trimmed || trimmed.length > 8192) {
    return null;
  }

  const now = Date.now();
  const cached = verifiedTokenCache.get(trimmed);
  if (cached && cached.expiresAt > now) {
    return cached.user;
  }

  try {
    const app = getFirebaseAdminApp();
    // Starter Tier IAM compliance: call verifyIdToken(token) without checkRevoked=true
    const decoded: DecodedIdToken = await getAuth(app).verifyIdToken(trimmed);
    if (!decoded || !decoded.uid) {
      return null;
    }

    const reservedClaims = new Set([
      'iss', 'aud', 'auth_time', 'user_id', 'sub', 'iat', 'exp', 'email',
      'email_verified', 'phone_number', 'name', 'picture', 'firebase',
    ]);
    const customAttributes: Record<string, any> = {};
    for (const [k, v] of Object.entries(decoded)) {
      if (!reservedClaims.has(k)) {
        customAttributes[k] = v;
      }
    }

    const signInProvider =
      typeof decoded.firebase?.sign_in_provider === 'string'
        ? decoded.firebase.sign_in_provider
        : 'unknown';
    const isAnonymous = signInProvider === 'anonymous';

    const verifiedUser: VerifiedFirebaseUser = {
      uid: decoded.uid,
      email: typeof decoded.email === 'string' ? decoded.email : '',
      emailVerified: !isAnonymous && decoded.email_verified === true,
      isAnonymous,
      signInProvider,
      customAttributes,
    };

    const jwtExpMs = typeof decoded.exp === 'number' ? decoded.exp * 1000 : now + VERIFIED_TOKEN_CACHE_TTL_MS;
    const cacheUntil = Math.min(now + VERIFIED_TOKEN_CACHE_TTL_MS, jwtExpMs);
    if (cacheUntil > now) {
      pruneTokenCache(now);
      verifiedTokenCache.set(trimmed, { expiresAt: cacheUntil, user: verifiedUser });
    }

    return verifiedUser;
  } catch {
    return null;
  }
}

export function extractBearerToken(authHeader?: string | null): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) return null;
  return match[1].trim();
}

export async function verifyFirebaseBearerToken(authHeader?: string | null): Promise<VerifiedFirebaseUser | null> {
  const token = extractBearerToken(authHeader);
  if (!token) return null;
  return verifyRawFirebaseIdToken(token);
}
