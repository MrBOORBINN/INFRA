/**
 * PAIP — Personal AI Initialization Protocol
 * Automatically provisions an isolated Personal AI Assistant identity for every registered user.
 */

import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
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

/**
 * Executes the Personal AI Initialization Protocol on user authentication.
 * Guarantees every user has an active, isolated Personal AI record with zero manual friction.
 */
export async function initializePersonalAssistant(user: {
  uid: string;
  email?: string | null;
  displayName?: string | null;
  photoURL?: string | null;
}): Promise<PersonalAssistant> {
  const uid = user.uid;
  const storageKey = `infra_paip_${uid}`;
  const legacyStorageKey = `infbott_paip_${uid}`;

  // 1. Check local storage cache for instant readiness
  const cached = localStorage.getItem(storageKey) || localStorage.getItem(legacyStorageKey);
  if (cached) {
    try {
      const parsed = JSON.parse(cached) as PersonalAssistant;
      if (parsed.assistantId && parsed.userId === uid) {
        // Return cached immediately and refresh in background
        syncRemoteAssistant(user, parsed).catch(console.warn);
        return parsed;
      }
    } catch (e) {
      // Parse error, proceed to Firestore
    }
  }

  // 2. Query Firestore users/{uid}/assistant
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

  // 3. Document does not exist: Provision new Personal AI via PAIP
  const newAssistant: PersonalAssistant = {
    ...DEFAULT_PAIP_ASSISTANT,
    assistantId: `asst_${uid.slice(0, 12)}`,
    userId: uid,
    name: user.displayName ? `${user.displayName.split(' ')[0]}'s INFRA` : 'My Personal INFRA',
    avatar: (user.displayName || user.email || 'I')[0].toUpperCase(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  try {
    await setDoc(assistantDocRef, newAssistant, { merge: true });
  } catch (err) {
    console.warn("[PAIP] Firestore write fallback:", err);
  }

  localStorage.setItem(storageKey, JSON.stringify(newAssistant));
  return newAssistant;
}

async function syncRemoteAssistant(user: { uid: string }, current: PersonalAssistant) {
  try {
    const assistantDocRef = doc(db, 'users', user.uid, 'assistant', 'config');
    await updateDoc(assistantDocRef, {
      'learningProfile.lastActive': new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  } catch (e) {
    // Silent background sync
  }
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
  const assistantDocRef = doc(db, 'users', uid, 'assistant', 'config');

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

  try {
    await setDoc(assistantDocRef, updated, { merge: true });
  } catch (err) {
    console.warn("[PAIP] Failed to update assistant in Firestore:", err);
  }

  return updated;
}
