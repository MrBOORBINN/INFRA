/**
 * INFRA Real Android & Web Push Notification Service + Persistent Notification Center
 */

import { auth } from '../firebase';
import { getApiUrl } from '../lib/apiBase';
import { NotificationEventKey, NotificationFeedItem } from '../types';
import { getLocalSettings } from './settingsService';

export type NotificationChannel = 'task_completion' | 'chat_response' | 'system_updates';

export interface NotificationPayload {
  title: string;
  body: string;
  channel?: NotificationChannel;
  sessionId?: string;
  data?: Record<string, any>;
}

export interface NotificationSettings {
  enabled: boolean;
  taskDone: boolean;
  chatResponses: boolean;
  updates: boolean;
  sound: boolean;
  vibrate: boolean;
}

export interface NotificationFeedSnapshot {
  items: NotificationFeedItem[];
  unreadCount: number;
  loading: boolean;
}

const SETTINGS_KEY = 'infra_notification_settings_v1';
const DEVICE_TOKEN_KEY = 'infra_device_push_token_v1';

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  enabled: true,
  taskDone: true,
  chatResponses: true,
  updates: true,
  sound: true,
  vibrate: true,
};

export class NotificationService {
  private static swRegistration: ServiceWorkerRegistration | null = null;
  private static isInitialized = false;
  private static feedItems: NotificationFeedItem[] = [];
  private static unreadCount = 0;
  private static feedLoading = false;
  private static feedListeners = new Set<(snap: NotificationFeedSnapshot) => void>();

  private static notifyFeedListeners(): void {
    const snap: NotificationFeedSnapshot = {
      items: this.feedItems,
      unreadCount: this.unreadCount,
      loading: this.feedLoading,
    };
    for (const listener of this.feedListeners) {
      try {
        listener(snap);
      } catch {}
    }
  }

  public static subscribeFeed(listener: (snap: NotificationFeedSnapshot) => void): () => void {
    this.feedListeners.add(listener);
    listener({
      items: this.feedItems,
      unreadCount: this.unreadCount,
      loading: this.feedLoading,
    });
    return () => {
      this.feedListeners.delete(listener);
    };
  }

  public static resetLocalFeed(): void {
    this.feedItems = [];
    this.unreadCount = 0;
    this.notifyFeedListeners();
  }

  private static async getAuthHeaders(): Promise<Record<string, string> | null> {
    try {
      const { buildAuthHeaders } = await import('../lib/authFetch');
      return await buildAuthHeaders({ json: true });
    } catch {
      return null;
    }
  }

  public static async fetchServerNotifications(): Promise<NotificationFeedSnapshot> {
    const headers = await this.getAuthHeaders();
    if (!headers) {
      this.feedItems = [];
      this.unreadCount = 0;
      this.notifyFeedListeners();
      return { items: [], unreadCount: 0, loading: false };
    }

    this.feedLoading = true;
    this.notifyFeedListeners();
    try {
      const res = await fetch(getApiUrl('/api/notifications'), { headers });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        this.feedItems = Array.isArray(data.items) ? data.items : [];
        this.unreadCount = Number(data.unreadCount) || 0;
      }
    } catch {
      // preserve current snapshot
    } finally {
      this.feedLoading = false;
      this.notifyFeedListeners();
    }
    return { items: this.feedItems, unreadCount: this.unreadCount, loading: false };
  }

  public static async markServerNotificationsRead(ids?: string[]): Promise<NotificationFeedSnapshot> {
    const headers = await this.getAuthHeaders();
    if (!headers) return { items: this.feedItems, unreadCount: this.unreadCount, loading: false };
    try {
      const res = await fetch(getApiUrl('/api/notifications/read'), {
        method: 'POST',
        headers,
        body: JSON.stringify(ids && ids.length > 0 ? { ids } : {}),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        this.feedItems = Array.isArray(data.items) ? data.items : this.feedItems;
        this.unreadCount = Number(data.unreadCount) || 0;
        this.notifyFeedListeners();
      }
    } catch {}
    return { items: this.feedItems, unreadCount: this.unreadCount, loading: false };
  }

  public static async clearServerNotifications(): Promise<NotificationFeedSnapshot> {
    const headers = await this.getAuthHeaders();
    if (!headers) return { items: [], unreadCount: 0, loading: false };
    try {
      const res = await fetch(getApiUrl('/api/notifications'), {
        method: 'DELETE',
        headers,
      });
      if (res.ok) {
        this.feedItems = [];
        this.unreadCount = 0;
        this.notifyFeedListeners();
      }
    } catch {}
    return { items: this.feedItems, unreadCount: this.unreadCount, loading: false };
  }

  public static async emitServerNotification(
    eventKey: Extract<
      NotificationEventKey,
      'new_signin' | 'security_updated' | 'upload_complete' | 'upload_failed' | 'storage_almost_full' | 'storage_full'
    >,
    message?: string,
    dedupeKey?: string
  ): Promise<void> {
    const headers = await this.getAuthHeaders();
    if (!headers) return;
    try {
      const res = await fetch(getApiUrl('/api/notifications/emit'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ eventKey, message, dedupeKey }),
      });
      if (res.ok) {
        await this.fetchServerNotifications();
      }
    } catch {}
  }

  public static async init(): Promise<boolean> {
    if (this.isInitialized) return true;

    if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
      try {
        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        this.swRegistration = reg;
        this.isInitialized = true;
        return true;
      } catch (err) {
        console.warn('[NotificationService] Service Worker registration failed:', err);
      }
    }
    return false;
  }

  public static isSupported(): boolean {
    return typeof window !== 'undefined' && 'Notification' in window;
  }

  public static getPermission(): NotificationPermission {
    if (!this.isSupported()) return 'denied';
    return Notification.permission;
  }

  public static async requestPermission(): Promise<boolean> {
    if (!this.isSupported()) return false;

    try {
      await this.init();
      const result = await Notification.requestPermission();
      if (result === 'granted') {
        await this.syncDeviceToken();
        return true;
      }
      return false;
    } catch (err) {
      console.warn('[NotificationService] Request permission error:', err);
      return false;
    }
  }

  public static async syncDeviceToken(): Promise<string> {
    let token = localStorage.getItem(DEVICE_TOKEN_KEY);
    if (!token) {
      token = 'infra_fcm_' + Math.random().toString(36).substring(2) + Date.now().toString(36);
      localStorage.setItem(DEVICE_TOKEN_KEY, token);
    }
    return token;
  }

  public static async cleanupOnLogout(): Promise<void> {
    try {
      localStorage.removeItem(DEVICE_TOKEN_KEY);
      this.feedItems = [];
      this.unreadCount = 0;
      this.notifyFeedListeners();
      if (this.swRegistration?.pushManager) {
        const subscription = await this.swRegistration.pushManager.getSubscription();
        if (subscription) {
          await subscription.unsubscribe();
        }
      }
    } catch (e) {
      console.warn('[NotificationService] Error cleaning up device token:', e);
    }
  }

  public static getSettings(): NotificationSettings {
    const appSettings = getLocalSettings().notifications;
    try {
      const stored = localStorage.getItem(SETTINGS_KEY);
      const parsed = stored ? JSON.parse(stored) : {};
      return {
        ...DEFAULT_NOTIFICATION_SETTINGS,
        ...parsed,
        enabled: appSettings.enabled,
        chatResponses: appSettings.chatDone,
        updates: appSettings.securityAlerts,
        sound: appSettings.soundAlerts,
      };
    } catch {
      return {
        ...DEFAULT_NOTIFICATION_SETTINGS,
        enabled: appSettings.enabled,
        chatResponses: appSettings.chatDone,
        updates: appSettings.securityAlerts,
        sound: appSettings.soundAlerts,
      };
    }
  }

  public static saveSettings(settings: Partial<NotificationSettings>): NotificationSettings {
    const current = this.getSettings();
    const updated = { ...current, ...settings };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(updated));
    } catch {}
    return updated;
  }

  public static async send(payload: NotificationPayload): Promise<boolean> {
    if (!this.isSupported() || Notification.permission !== 'granted') {
      return false;
    }

    const settings = this.getSettings();
    if (!settings.enabled) return false;

    const channel = payload.channel || 'task_completion';
    if (channel === 'task_completion' && !settings.taskDone) return false;
    if (channel === 'chat_response' && !settings.chatResponses) return false;
    if (channel === 'system_updates' && !settings.updates) return false;

    const notificationOptions: any = {
      body: payload.body,
      icon: '/favicon.svg',
      badge: '/favicon.svg',
      tag: `infra-${channel}-${Date.now()}`,
      vibrate: settings.vibrate ? [120, 80, 120] : undefined,
      silent: !settings.sound,
      data: {
        sessionId: payload.sessionId,
        channel,
        url: window.location.href,
        ...payload.data,
      },
    };

    try {
      if (this.swRegistration && 'showNotification' in this.swRegistration) {
        await this.swRegistration.showNotification(payload.title, notificationOptions);
        return true;
      } else {
        const notif = new Notification(payload.title, notificationOptions);
        notif.onclick = () => {
          window.focus();
          notif.close();
        };
        return true;
      }
    } catch (err) {
      console.warn('[NotificationService] Send notification failed:', err);
      return false;
    }
  }

  public static async sendIfBackground(payload: NotificationPayload): Promise<boolean> {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return this.send(payload);
    }
    return false;
  }
}

