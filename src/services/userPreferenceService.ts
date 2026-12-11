/**
 * User Behavior Adaptation & Preference Profile Service
 * Manages persistent user preferences (language style, technical depth, conciseness)
 * stored independently from conversation history.
 */

import { auth } from '../firebase';
import { getApiUrl } from '../lib/apiBase';
import { UserPreferenceProfile } from '../types';

export const DEFAULT_USER_PREFERENCES: UserPreferenceProfile = {
  preferredLanguage: 'auto',
  responseLength: 'balanced',
  technicalLevel: 'intermediate',
  explanationStyle: 'direct',
  frequentlyUsedTools: ['Live Web Search', 'Code Sandbox'],
  ongoingProjectContext: 'Full-stack Web & AI Application',
  updatedAt: new Date().toISOString()
};

export class UserPreferenceService {
  private static instance: UserPreferenceService;
  private currentPreferences: UserPreferenceProfile = { ...DEFAULT_USER_PREFERENCES };
  private subscribers: Set<(prefs: UserPreferenceProfile) => void> = new Set();

  private constructor() {}

  public static getInstance(): UserPreferenceService {
    if (!UserPreferenceService.instance) {
      UserPreferenceService.instance = new UserPreferenceService();
    }
    return UserPreferenceService.instance;
  }

  public async loadPreferences(): Promise<UserPreferenceProfile> {
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = {};
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

      const res = await fetch(getApiUrl('/api/user/preferences'), { headers });
      if (res.ok) {
        const data = await res.json();
        if (data.preferences) {
          this.currentPreferences = { ...DEFAULT_USER_PREFERENCES, ...data.preferences };
          this.notify();
          return this.currentPreferences;
        }
      }
    } catch (err) {
      console.warn("[UserPreferenceService] Error loading preferences:", err);
    }

    return this.currentPreferences;
  }

  public async savePreferences(prefs: Partial<UserPreferenceProfile>): Promise<boolean> {
    try {
      this.currentPreferences = {
        ...this.currentPreferences,
        ...prefs,
        updatedAt: new Date().toISOString()
      };
      this.notify();

      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

      const res = await fetch(getApiUrl('/api/user/preferences'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ preferences: this.currentPreferences })
      });

      return res.ok;
    } catch (err) {
      console.warn("[UserPreferenceService] Error saving preferences:", err);
      return false;
    }
  }

  public async resetPreferences(): Promise<boolean> {
    try {
      this.currentPreferences = { ...DEFAULT_USER_PREFERENCES, updatedAt: new Date().toISOString() };
      this.notify();

      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = {};
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

      const res = await fetch(getApiUrl('/api/user/preferences'), { method: 'DELETE', headers });
      return res.ok;
    } catch (err) {
      console.warn("[UserPreferenceService] Error resetting preferences:", err);
      return false;
    }
  }

  public getPreferences(): UserPreferenceProfile {
    return { ...this.currentPreferences };
  }

  public subscribe(cb: (prefs: UserPreferenceProfile) => void): () => void {
    this.subscribers.add(cb);
    cb(this.currentPreferences);
    return () => this.subscribers.delete(cb);
  }

  private notify() {
    this.subscribers.forEach(cb => {
      try {
        cb(this.currentPreferences);
      } catch (e) {
        console.warn("[UserPreferenceService] Subscriber error:", e);
      }
    });
  }
}

export const userPreferenceService = UserPreferenceService.getInstance();
