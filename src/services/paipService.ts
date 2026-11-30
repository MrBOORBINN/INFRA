/**
 * PAIP — Personal AI Initialization Protocol
 * Automatically provisions an isolated Personal AI Assistant identity.
 * Firestore quota safe: never writes unconditionally on read/page load, and skips Firestore in anonymous guest sessions.
 */

import { doc, getDoc, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { PersonalAssistant } from '../types';

export const DEFAULT_PAIP_ASSISTANT: Omit<PersonalAssistant, 'assistantId' | 'userId'> = {
  name: 'INFRA Personal AI',
  avatar: 'I',
  personality: 'balanced',
  language: 'english',
  learningProfile: {
    adaptationLevel: 100,
    correctionsCount: 0,
    interactionCount: 1,
    lastActive: new Date().toISOString(),
  },
  customInstructions: '',
  workspacePreferences: {
    browserIsolation: true,
    voiceEnabled: true,
    autoMemory: true,
  },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

function isRegisteredSession(uid: string): boolean {
  return Boolean(
    uid &&
    uid !== 'guest' &&
    auth.currentUser &&
    !auth.currentUser.isAnonymous &&
    auth.currentUser.uid === uid
  );
}

/**
 * Executes the Personal AI Initialization Protocol on user authentication.
 * Avoids unnecessary Firestore writes on load to preserve Spark free write quota.
 */
export async function initializePersonalAssistant(user: {
  uid: string;
  email?: string | null;
  displayName?: string | null;
  photoURL?: string | null;
  isAnonymous?: boolean;
}): Promise<PersonalAssistant> {
  const uid = user.uid;
  const storageKey = `infra_paip_${uid}`;
  const legacyStorageKey = `infbott_paip_${uid}`;

  // 1. Check local storage cache for instant readiness without hitting Firestore write quota
  const cached = localStorage.getItem(storageKey) || localStorage.getItem(legacyStorageKey);
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as PersonalAssistant;
      if (parsed.assistantId && parsed.userId === uid) {
        return parsed;
      }
    } catch {
      // Parse error, continue
    }
  }

  // 2. Read-only lookup from Firestore for registered (non-anonymous) users
  if (!user.isAnonymous && isRegisteredSession(uid)) {
    const assistantDocRef = doc(db, 'users', uid, 'assistant', 'config');
    try {
      const snap = await getDoc(assistantDocRef);
      if (snap.exists()) {
        const remoteData = snap.data() as PersonalAssistant;
        localStorage.setItem(storageKey, JSON.stringify(remoteData));
        return remoteData;
      }
    } catch (err) {
      console.warn("[PAIP] Firestore read note:", err);
    }
  }

  // 3. Provision default local record cleanly (persisted remotely only on explicit user update)
  const newAssistant: PersonalAssistant = {
    ...DEFAULT_PAIP_ASSISTANT,
    assistantId: `asst_${uid.slice(0, 12)}`,
    userId: uid,
    name: user.displayName ? `${user.displayName.split(' ')[0]}'s INFRA` : 'My Personal INFRA',
    avatar: (user.displayName || user.email || 'I')[0].toUpperCase(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  localStorage.setItem(storageKey, JSON.stringify(newAssistant));
  return newAssistant;
}

/**
 * Updates an assistant's personality, custom instructions, or workspace preferences.
 */
export async function updatePersonalAssistant(
  uid: string,
  updates: Partial<PersonalAssistant>
): Promise<PersonalAssistant | null> {
  const storageKey = `infra_paip_${uid}`;
  const legacyStorageKey = `infbott_paip_${uid}`;

  let current: PersonalAssistant;
  try {
    const raw = localStorage.getItem(storageKey) || localStorage.getItem(legacyStorageKey);
    current = raw ? JSON.parse(raw) : { ...DEFAULT_PAIP_ASSISTANT, assistantId: `asst_${uid}`, userId: uid };
  } catch {
    current = { ...DEFAULT_PAIP_ASSISTANT, assistantId: `asst_${uid}`, userId: uid };
  }

  const updated: PersonalAssistant = {
    ...current,
    ...updates,
    updatedAt: new Date().toISOString(),
  };

  localStorage.setItem(storageKey, JSON.stringify(updated));

  if (isRegisteredSession(uid)) {
    try {
      const assistantDocRef = doc(db, 'users', uid, 'assistant', 'config');
      await setDoc(assistantDocRef, updated, { merge: true });
    } catch (err) {
      console.warn("[PAIP] Failed to update assistant in Firestore:", err);
    }
  }

  return updated;
}
