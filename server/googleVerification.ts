import crypto from 'crypto';
import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };
import { resolveGeminiApiKey } from './aiProviders';
import {
  getAdminAuth,
  getAdminFirestore,
  resolveFirebaseProjectId,
  resolveFirestoreDatabaseId,
  verifyRawFirebaseIdTokenDetailed,
} from './firebaseAdmin';

export interface GoogleCheckDetail {
  status: 'verified' | 'iam_permission_required' | 'unconfigured' | 'error';
  latencyMs: number;
  message: string;
  details?: Record<string, unknown>;
}

export interface GoogleServerVerificationReport {
  timestamp: string;
  projectId: string;
  firestoreDatabaseId: string;
  authDomain: string;
  overallStatus: 'verified' | 'partial_iam_required' | 'degraded';
  checks: {
    firebaseSecureTokenCerts: GoogleCheckDetail;
    googleOAuthDiscovery: GoogleCheckDetail;
    geminiApi: GoogleCheckDetail;
    firebaseAdminAuth: GoogleCheckDetail;
    firebaseAdminFirestore: GoogleCheckDetail;
  };
  callerToken?: {
    provided: boolean;
    valid: boolean;
    uid?: string;
    signInProvider?: string;
    emailVerified?: boolean;
    errorCode?: string;
  };
}

const SECURE_TOKEN_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const GOOGLE_OPENID_CONFIG_URL =
  'https://accounts.google.com/.well-known/openid-configuration';

async function checkFirebaseSecureTokenCerts(): Promise<GoogleCheckDetail> {
  const started = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(SECURE_TOKEN_CERTS_URL, { signal: controller.signal });
    clearTimeout(timer);

    const googleDateHeader = res.headers.get('date');
    const googleTimeMs = googleDateHeader ? Date.parse(googleDateHeader) : NaN;
    const clockSkewMs = Number.isFinite(googleTimeMs) ? Math.abs(Date.now() - googleTimeMs) : null;

    if (!res.ok) {
      return {
        status: 'error',
        latencyMs: Date.now() - started,
        message: `Google SecureToken cert endpoint returned HTTP ${res.status}.`,
      };
    }

    const certs = (await res.json()) as Record<string, string>;
    const keyIds = Object.keys(certs || {});
    let validX509Count = 0;
    for (const kid of keyIds) {
      try {
        const parsed = new crypto.X509Certificate(certs[kid]);
        if (parsed.subject) validX509Count += 1;
      } catch {
        // Skip invalid entries
      }
    }

    if (validX509Count === 0) {
      return {
        status: 'error',
        latencyMs: Date.now() - started,
        message: 'Google SecureToken endpoint returned zero valid X.509 certificates.',
      };
    }

    return {
      status: 'verified',
      latencyMs: Date.now() - started,
      message: `Verified ${validX509Count} Google Firebase ID token signing certificates.`,
      details: {
        keyCount: validX509Count,
        keyIds,
        clockSkewMs,
      },
    };
  } catch (err: any) {
    return {
      status: 'error',
      latencyMs: Date.now() - started,
      message: err?.message || 'Unable to reach Google SecureToken public certificate endpoint.',
    };
  }
}

async function checkGoogleOAuthDiscovery(): Promise<GoogleCheckDetail> {
  const started = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(GOOGLE_OPENID_CONFIG_URL, { signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) {
      return {
        status: 'error',
        latencyMs: Date.now() - started,
        message: `Google OpenID discovery returned HTTP ${res.status}.`,
      };
    }

    const doc = (await res.json()) as { issuer?: string; token_endpoint?: string };
    const oauthClientConfigured = Boolean(
      process.env.GOOGLE_OAUTH_CLIENT_ID?.trim() ||
        process.env.GOOGLE_CLIENT_ID?.trim() ||
        (firebaseConfig as { oAuthClientId?: string }).oAuthClientId
    );

    return {
      status: 'verified',
      latencyMs: Date.now() - started,
      message: 'Google OAuth2 OpenID discovery verified.',
      details: {
        issuer: doc.issuer || 'https://accounts.google.com',
        oauthClientConfigured,
      },
    };
  } catch (err: any) {
    return {
      status: 'error',
      latencyMs: Date.now() - started,
      message: err?.message || 'Unable to reach Google OAuth discovery endpoint.',
    };
  }
}

async function checkGeminiApiWithGoogle(): Promise<GoogleCheckDetail> {
  const started = Date.now();
  const apiKey = resolveGeminiApiKey();
  if (!apiKey) {
    return {
      status: 'unconfigured',
      latencyMs: Date.now() - started,
      message: 'GEMINI_API_KEY is not configured on the server.',
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=5', {
      headers: { 'x-goog-api-key': apiKey },
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      return {
        status: 'error',
        latencyMs: Date.now() - started,
        message: `Google Gemini API verification returned HTTP ${res.status}.`,
      };
    }

    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    const count = Array.isArray(data?.models) ? data.models.length : 0;

    return {
      status: 'verified',
      latencyMs: Date.now() - started,
      message: 'Google Gemini API authenticated cleanly.',
      details: { sampleModelsReturned: count },
    };
  } catch (err: any) {
    return {
      status: 'error',
      latencyMs: Date.now() - started,
      message: err?.message || 'Unable to reach Google Gemini API.',
    };
  }
}

async function checkFirebaseAdminAuthSdk(): Promise<GoogleCheckDetail> {
  const started = Date.now();
  try {
    const adminAuth = getAdminAuth();
    const listRes = await adminAuth.listUsers(1);
    return {
      status: 'verified',
      latencyMs: Date.now() - started,
      message: 'Firebase Admin Auth SDK verified with Google Identity Toolkit.',
      details: { usersSampled: listRes.users.length },
    };
  } catch (err: any) {
    const rawMsg = String(err?.message || err || '');
    const code = String(err?.code || '');
    if (
      /identitytoolkit\.googleapis\.com|SERVICE_DISABLED|has not been used in project|is disabled|PERMISSION_DENIED|insufficient|forbidden|403|billing|credential|UNAUTHENTICATED/i.test(
        rawMsg
      ) ||
      code === 'auth/insufficient-permission' ||
      code === 'auth/internal-error'
    ) {
      return {
        status: 'iam_permission_required',
        latencyMs: Date.now() - started,
        message:
          'ID token verification works via Google public keys; Admin user management requires roles/firebaseauth.admin on the runtime service account.',
      };
    }
    return {
      status: 'error',
      latencyMs: Date.now() - started,
      message: 'Firebase Admin Auth probe could not complete against Identity Toolkit.',
    };
  }
}

async function checkFirebaseAdminFirestoreSdk(): Promise<GoogleCheckDetail> {
  const started = Date.now();
  try {
    await getAdminFirestore().collection('accountPolicies').doc('_health_probe').get();
    return {
      status: 'verified',
      latencyMs: Date.now() - started,
      message: 'Firebase Admin Firestore SDK connected and verified.',
    };
  } catch (err: any) {
    const rawMsg = String(err?.message || err || '');
    if (
      /PERMISSION_DENIED|Missing or insufficient permissions|UNAUTHENTICATED|credential|SERVICE_DISABLED|firestore\.googleapis\.com/i.test(
        rawMsg
      )
    ) {
      return {
        status: 'iam_permission_required',
        latencyMs: Date.now() - started,
        message:
          'Firestore Admin access requires roles/datastore.user on the runtime service account for this Firebase project.',
      };
    }
    return {
      status: 'error',
      latencyMs: Date.now() - started,
      message: 'Firebase Admin Firestore probe could not complete.',
    };
  }
}

export async function verifyServersWithGoogle(bearerToken?: string | null): Promise<GoogleServerVerificationReport> {
  const [
    firebaseSecureTokenCerts,
    googleOAuthDiscovery,
    geminiApi,
    firebaseAdminAuth,
    firebaseAdminFirestore,
  ] = await Promise.all([
    checkFirebaseSecureTokenCerts(),
    checkGoogleOAuthDiscovery(),
    checkGeminiApiWithGoogle(),
    checkFirebaseAdminAuthSdk(),
    checkFirebaseAdminFirestoreSdk(),
  ]);

  let callerToken: GoogleServerVerificationReport['callerToken'];
  if (bearerToken) {
    const tokenResult = await verifyRawFirebaseIdTokenDetailed(bearerToken);
    callerToken = {
      provided: true,
      valid: Boolean(tokenResult.user),
      ...(tokenResult.user
        ? {
            uid: tokenResult.user.uid,
            signInProvider: tokenResult.user.signInProvider,
            emailVerified: tokenResult.user.emailVerified,
          }
        : {
            errorCode: tokenResult.errorCode || 'auth/verification-failed',
          }),
    };
  }

  const coreHealthy =
    firebaseSecureTokenCerts.status === 'verified' &&
    googleOAuthDiscovery.status === 'verified' &&
    geminiApi.status === 'verified';

  const anyError =
    !coreHealthy ||
    firebaseAdminAuth.status === 'error' ||
    firebaseAdminFirestore.status === 'error';

  const iamPending =
    firebaseAdminAuth.status === 'iam_permission_required' ||
    firebaseAdminFirestore.status === 'iam_permission_required';

  const overallStatus: GoogleServerVerificationReport['overallStatus'] = anyError
    ? 'degraded'
    : iamPending
    ? 'partial_iam_required'
    : 'verified';

  return {
    timestamp: new Date().toISOString(),
    projectId: resolveFirebaseProjectId(),
    firestoreDatabaseId: resolveFirestoreDatabaseId(),
    authDomain: firebaseConfig.authDomain,
    overallStatus,
    checks: {
      firebaseSecureTokenCerts,
      googleOAuthDiscovery,
      geminiApi,
      firebaseAdminAuth,
      firebaseAdminFirestore,
    },
    ...(callerToken ? { callerToken } : {}),
  };
}
