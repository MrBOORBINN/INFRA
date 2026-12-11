import { User, GoogleAuthProvider, signInWithPopup } from 'firebase/auth';
import { auth, googleProvider, createWorkspaceGoogleProvider, GOOGLE_WORKSPACE_SCOPE_MAP } from '../firebase';

let cachedAccessToken: string | null = null;
const workspaceTokenMemory = new Map<string, { accessToken: string; grantedAt: number; email?: string }>();

export const setCachedAccessToken = (token: string | null) => {
  cachedAccessToken = token;
};

export const getCachedAccessToken = () => {
  return cachedAccessToken;
};

export const clearWorkspaceTokens = () => {
  cachedAccessToken = null;
  workspaceTokenMemory.clear();
};

export const getWorkspaceAccessToken = (serviceId: string): { accessToken: string; grantedAt: number; email?: string } | null => {
  return workspaceTokenMemory.get(serviceId) || null;
};

export const clearWorkspaceServiceToken = (serviceId: string): void => {
  workspaceTokenMemory.delete(serviceId);
};

export const connectGoogleWorkspaceService = async (
  serviceId: 'google_drive' | 'gmail' | 'google_calendar' | 'google_sheets'
): Promise<{ user: User; accessToken: string; scope: string }> => {
  const scope = GOOGLE_WORKSPACE_SCOPE_MAP[serviceId];
  if (!scope) {
    throw new Error(`Unsupported Google Workspace integration: ${serviceId}`);
  }
  const provider = createWorkspaceGoogleProvider([scope]);
  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error('Google OAuth completed, but no Workspace access token was returned. Retry and allow access.');
  }
  cachedAccessToken = credential.accessToken;
  workspaceTokenMemory.set(serviceId, {
    accessToken: credential.accessToken,
    grantedAt: Date.now(),
    email: result.user.email || undefined,
  });
  return { user: result.user, accessToken: credential.accessToken, scope };
};

export const googleSignInWithToken = async (): Promise<{ user: User; accessToken: string } | null> => {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Failed to get access token from Firebase Auth');
    }

    cachedAccessToken = credential.accessToken;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error: any) {
    console.error('Sign in error:', error);
    throw error;
  }
};
