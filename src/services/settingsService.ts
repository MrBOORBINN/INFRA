import { UserSettings } from '../types';
import { auth, db } from '../firebase';
import { doc, getDoc, setDoc } from 'firebase/firestore';

export const DEFAULT_SETTINGS: UserSettings = {
  account: {
    displayName: 'Explorer',
    email: '',
    avatarUrl: '',
    createdAt: new Date().toISOString(),
  },
  workspace: {
    name: 'Personal Workspace',
    autosave: true,
    syncFrequency: 'realtime',
    defaultExportFormat: 'markdown',
  },
  premium: {
    plan: 'free',
    status: 'active',
    credits: 500,
  },
  personalization: {
    aiStyle: 'balanced',
    language: 'english',
    responseLength: 'normal',
    customInstructions: '',
    emojiFrequency: 'medium',
    enableEmoji: true,
    codeFirst: false,
    provider: 'auto',
    allowFallback: true,
    defaultModel: 'atom',
  },
  memory: {
    enabled: true,
    autoExtract: false,
  },
  plugins: {
    webGrounding: true,
    librarySearch: true,
    codeSandbox: true,
    documentVision: true,
    minecraftEngine: true,
  },
  codex: {
    defaultLanguage: 'TypeScript',
    autoRunCode: true,
    showLineNumbers: true,
    fontSize: 13,
    tabSize: 2,
  },
  general: {
    theme: 'pure-black',
    soundEnabled: true,
    enterSendsMessage: true,
    fastAnswers: false,
    fontSize: 'base',
    reduceMotion: false,
  },
  usage: {
    totalMessages: 0,
    flashMessages: 0,
    proMessages: 0,
    storageUsedBytes: 0,
  },
  notifications: {
    enabled: true,
    chatDone: true,
    securityAlerts: true,
    soundAlerts: true,
  },
  voice: {
    voiceName: 'gemini:Zephyr',
    speechRate: 1.0,
    autoSpeakResponse: false,
    voiceInputEnabled: true,
  },
  safety: {
    filterLevel: 'standard',
    safeSearch: true,
    promptInjectionShield: true,
  },
  location: {
    enabled: false,
    shareWithAssistant: false,
    city: '',
    region: '',
    country: '',
    permissionStatus: 'prompt',
  },
};

const STORAGE_KEY = 'infra_user_settings_v2';
const LEGACY_STORAGE_KEY = 'infbott_user_settings_v2';

function normalizeDefaultModel(val: any): 'atom' | 'volt' | 'core' | 'code' | 'vision' | 'research' {
  const s = String(val || '').trim().toLowerCase();
  if (s === 'volt' || s === 'fast' || s === 'flash') return 'volt';
  if (s === 'core') return 'core';
  if (s === 'code') return 'code';
  if (s === 'vision') return 'vision';
  if (s === 'research') return 'research';
  if (s === 'atom' || s === 'pro') return 'atom';
  return 'atom';
}

export function getLocalSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw);
    const mergedPersonalization = {
      ...DEFAULT_SETTINGS.personalization,
      ...(parsed.personalization || {}),
      defaultModel: normalizeDefaultModel(parsed.personalization?.defaultModel),
    };
    if (!parsed.personalization?.emojiFrequency && parsed.personalization?.enableEmoji === false) {
      mergedPersonalization.emojiFrequency = 'none';
    }
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      account: { ...DEFAULT_SETTINGS.account, ...(parsed.account || {}) },
      workspace: { ...DEFAULT_SETTINGS.workspace, ...(parsed.workspace || {}) },
      premium: { ...DEFAULT_SETTINGS.premium, ...(parsed.premium || {}) },
      personalization: mergedPersonalization,
      memory: { ...DEFAULT_SETTINGS.memory, ...(parsed.memory || {}) },
      plugins: { ...DEFAULT_SETTINGS.plugins, ...(parsed.plugins || {}) },
      codex: { ...DEFAULT_SETTINGS.codex, ...(parsed.codex || {}) },
      general: { ...DEFAULT_SETTINGS.general, ...(parsed.general || {}) },
      usage: { ...DEFAULT_SETTINGS.usage, ...(parsed.usage || {}) },
      notifications: { ...DEFAULT_SETTINGS.notifications, ...(parsed.notifications || {}) },
      voice: { ...DEFAULT_SETTINGS.voice, ...(parsed.voice || {}) },
      safety: { ...DEFAULT_SETTINGS.safety, ...(parsed.safety || {}) },
      location: { ...DEFAULT_SETTINGS.location!, ...(parsed.location || {}) },
    };
  } catch (e) {
    console.warn('Failed to parse local settings, returning default:', e);
    return DEFAULT_SETTINGS;
  }
}

export function saveLocalSettings(settings: UserSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    window.dispatchEvent(new CustomEvent('infra-settings-changed', { detail: settings }));
    window.dispatchEvent(new CustomEvent('infbott-settings-changed', { detail: settings }));
  } catch (e) {
    console.warn('Failed to save settings locally:', e);
  }
}

/**
 * Read-only Firestore sync on sign-in.
 * Never performs unconditional setDoc writes on page load to protect Firestore write quota.
 */
export async function syncSettingsWithFirestore(userId: string, current: UserSettings): Promise<UserSettings> {
  if (!userId || userId === 'guest' || !auth.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== userId) {
    return current;
  }
  try {
    const userRef = doc(db, 'users', userId);
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      const data = snap.data();
      const firestoreSettings = data.settings;
      if (firestoreSettings) {
        const mergedPersonalization = {
          ...current.personalization,
          ...(firestoreSettings.personalization || {}),
          defaultModel: normalizeDefaultModel(
            firestoreSettings.personalization?.defaultModel ?? current.personalization.defaultModel
          ),
        };
        const merged: UserSettings = {
          ...current,
          ...firestoreSettings,
          personalization: mergedPersonalization,
          account: {
            ...current.account,
            displayName: data.displayName || current.account.displayName,
            email: data.email || current.account.email,
            avatarUrl: data.photoURL || current.account.avatarUrl,
            ...(firestoreSettings.account || {})
          }
        };
        saveLocalSettings(merged);
        return merged;
      }
    }
  } catch (err) {
    console.warn('Firestore settings sync notice:', err);
  }
  return current;
}

export async function updateRemoteSettingsCategory<K extends keyof UserSettings>(
  userId: string,
  category: K,
  values: Partial<UserSettings[K]>
): Promise<UserSettings> {
  const current = getLocalSettings();
  const updated: UserSettings = {
    ...current,
    [category]: {
      ...current[category],
      ...values,
    },
  };
  saveLocalSettings(updated);

  if (
    userId &&
    userId !== 'guest' &&
    auth.currentUser &&
    !auth.currentUser.isAnonymous &&
    auth.currentUser.uid === userId
  ) {
    try {
      const userRef = doc(db, 'users', userId);
      const ownerEmail = auth.currentUser?.email || updated.account.email || '';
      await setDoc(userRef, { uid: userId, email: ownerEmail, settings: { [category]: updated[category] } }, { merge: true });
    } catch (err) {
      console.warn('Error saving setting to Firestore:', err);
    }
  }

  return updated;
}
