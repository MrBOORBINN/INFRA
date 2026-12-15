import { cert, getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth, type DecodedIdToken } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  phoneNumber?: string;
  emailVerified: boolean;
  isAnonymous: boolean;
  signInProvider: string;
  customAttributes: Record<string, any>;
}

export interface FirebaseTokenVerifyResult {
  user: VerifiedFirebaseUser | null;
  errorCode?: string;
  errorMessage?: string;
}

const VERIFIED_TOKEN_CACHE_TTL_MS = 60_000;
const verifiedTokenCache = new Map<string, { expiresAt: number; user: VerifiedFirebaseUser }>();

const GCP_PROJECT_ID_REGEX = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

export function isValidGcpProjectId(value?: string | null): value is string {
  const trimmed = String(value || '').trim();
  return GCP_PROJECT_ID_REGEX.test(trimmed);
}

export function resolveFirebaseProjectId(): string {
  const candidates = [
    firebaseConfig.projectId,
    process.env.FIREBASE_PROJECT_ID,
    process.env.GOOGLE_CLOUD_PROJECT,
    process.env.GCLOUD_PROJECT,
  ];
  for (const candidate of candidates) {
    if (isValidGcpProjectId(candidate)) {
      return candidate.trim();
    }
  }
  return firebaseConfig.projectId;
}

export function resolveFirestoreDatabaseId(): string {
  return (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId || '(default)';
}

function resolveValidServiceAccountCreds(): { clientEmail: string; privateKey: string } | null {
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim() || '';
  const rawPrivateKey = process.env.FIREBASE_PRIVATE_KEY?.trim() || '';
  if (!clientEmail || !rawPrivateKey) return null;
  if (/^infra@/i.test(clientEmail) || /^infra@/i.test(rawPrivateKey)) return null;
  if (!clientEmail.includes('@') || !clientEmail.includes('.')) return null;
  const privateKey = rawPrivateKey.replace(/\\n/g, '\n');
  if (!privateKey.includes('BEGIN') || !privateKey.includes('PRIVATE KEY')) return null;
  return { clientEmail, privateKey };
}

export function hasFirebaseAdminServiceAccount(): boolean {
  return Boolean(resolveValidServiceAccountCreds());
}

export function getFirebaseAdminApp(): App {
  if (getApps().length > 0) {
    return getApp();
  }
  const projectId = resolveFirebaseProjectId();
  const creds = resolveValidServiceAccountCreds();

  if (creds) {
    try {
      return initializeApp({
        credential: cert({
          projectId,
          clientEmail: creds.clientEmail,
          privateKey: creds.privateKey,
        }),
        projectId,
      });
    } catch {
      // Fall back to projectId-scoped ADC initialization if cert parsing fails
    }
  }

  return initializeApp({ projectId });
}

export function getAdminAuth(): Auth {
  return getAuth(getFirebaseAdminApp());
}

export function getAdminFirestore(): Firestore {
  const app = getFirebaseAdminApp();
  const dbId = resolveFirestoreDatabaseId();
  if (dbId && dbId !== '(default)') {
    return getFirestore(app, dbId);
  }
  return getFirestore(app);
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

function isPlausibleJwt(token: string): boolean {
  const parts = token.split('.');
  return parts.length === 3 && parts[0].length > 0 && parts[1].length > 0 && parts[2].length > 0;
}

/**
 * Verifies a Firebase ID token via Firebase Admin Auth SDK and returns structured diagnostics.
 * Never passes checkRevoked=true so preview & ADC setups verify directly via Google public X.509 certs.
 */
export async function verifyRawFirebaseIdTokenDetailed(token: string): Promise<FirebaseTokenVerifyResult> {
  const trimmed = String(token || '').trim();
  if (!trimmed || trimmed.length > 8192) {
    return { user: null, errorCode: 'auth/missing-token', errorMessage: 'Missing or oversized ID token.' };
  }
  if (!isPlausibleJwt(trimmed)) {
    return { user: null, errorCode: 'auth/invalid-jwt-format', errorMessage: 'Malformed JWT token format.' };
  }

  const now = Date.now();
  const cached = verifiedTokenCache.get(trimmed);
  if (cached && cached.expiresAt > now) {
    return { user: cached.user };
  }

  try {
    const decoded: DecodedIdToken = await getAdminAuth().verifyIdToken(trimmed);
    if (!decoded || !decoded.uid) {
      return { user: null, errorCode: 'auth/missing-uid', errorMessage: 'Decoded token is missing uid.' };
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
      phoneNumber: typeof decoded.phone_number === 'string' ? decoded.phone_number : undefined,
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

    return { user: verifiedUser };
  } catch (err: any) {
    const errorCode = typeof err?.code === 'string' ? err.code : 'auth/verification-failed';
    const errorMessage = typeof err?.message === 'string' ? err.message : 'Token verification failed.';
    if (process.env.NODE_ENV !== 'production') {
      console.warn(`[FirebaseAdmin] verifyIdToken failed (${errorCode})`);
    }
    return { user: null, errorCode, errorMessage };
  }
}

export async function verifyRawFirebaseIdToken(token: string): Promise<VerifiedFirebaseUser | null> {
  const result = await verifyRawFirebaseIdTokenDetailed(token);
  return result.user;
}

export function extractBearerToken(authHeader?: string | null): string | null {
  if (!authHeader || typeof authHeader !== 'string') return null;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) return null;
  return match[1].trim();
}

export async function verifyFirebaseBearerTokenDetailed(authHeader?: string | null): Promise<FirebaseTokenVerifyResult> {
  const token = extractBearerToken(authHeader);
  if (!token) {
    return { user: null, errorCode: 'auth/missing-bearer', errorMessage: 'Missing Authorization Bearer header.' };
  }
  return verifyRawFirebaseIdTokenDetailed(token);
}

export function verifyFirebaseBearerToken(authHeader?: string | null): Promise<VerifiedFirebaseUser | null> {
  return verifyFirebaseBearerTokenDetailed(authHeader).then((result) => result.user);
}

export function seedVerifiedTokenForTests(token: string, user: VerifiedFirebaseUser): void {
  if (process.env.NODE_ENV === 'production' || process.env.NETLIFY === 'true') {
    throw new Error('Test token seeding is disabled in production.');
  }
  if (!isPlausibleJwt(token)) {
    throw new Error('Test token must be a plausible 3-segment JWT.');
  }
  verifiedTokenCache.set(token.trim(), { expiresAt: Date.now() + 60_000, user });
}

export function clearVerifiedTokenCacheForTests(): void {
  verifiedTokenCache.clear();
}
