/**
 * INFRA Real Android & Web Push Notification Service
 * Handles notification channels, Android 13+ permissions, service worker push,
 * category filtering, and token lifecycle.
 */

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

  /**
   * Initializes the Service Worker and listeners
   */
  public static async init(): Promise<boolean> {
    if (this.isInitialized) return true;

    if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
      try {
        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        this.swRegistration = reg;
        this.isInitialized = true;
        console.log('[NotificationService] Service Worker registered with scope:', reg.scope);
        return true;
      } catch (err) {
        console.warn('[NotificationService] Service Worker registration failed:', err);
      }
    }
    return false;
  }

  /**
   * Returns whether the browser/device supports notifications
   */
  public static isSupported(): boolean {
    return typeof window !== 'undefined' && 'Notification' in window;
  }

  /**
   * Gets the current permission status
   */
  public static getPermission(): NotificationPermission {
    if (!this.isSupported()) return 'denied';
    return Notification.permission;
  }

  /**
   * Requests permission on Android 13+ / Web
   */
  public static async requestPermission(): Promise<boolean> {
    if (!this.isSupported()) return false;

    try {
      await this.init();
      const result = await Notification.requestPermission();
      if (result === 'granted') {
        // Register or retrieve device token
        await this.syncDeviceToken();
        return true;
      }
      return false;
    } catch (err) {
      console.warn('[NotificationService] Request permission error:', err);
      return false;
    }
  }

  /**
   * Generates or retrieves a persistent device notification token for the user session
   */
  public static async syncDeviceToken(): Promise<string> {
    let token = localStorage.getItem(DEVICE_TOKEN_KEY);
    if (!token) {
      token = 'infra_fcm_' + Math.random().toString(36).substring(2) + Date.now().toString(36);
      localStorage.setItem(DEVICE_TOKEN_KEY, token);
    }
    return token;
  }

  /**
   * Cleans up device tokens upon user logout
   */
  public static async cleanupOnLogout(): Promise<void> {
    try {
      localStorage.removeItem(DEVICE_TOKEN_KEY);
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

  /**
   * Gets notification category settings
   */
  public static getSettings(): NotificationSettings {
    try {
      const stored = localStorage.getItem(SETTINGS_KEY);
      if (stored) return { ...DEFAULT_NOTIFICATION_SETTINGS, ...JSON.parse(stored) };
    } catch (e) {}
    return DEFAULT_NOTIFICATION_SETTINGS;
  }

  /**
   * Saves notification category settings
   */
  public static saveSettings(settings: Partial<NotificationSettings>): NotificationSettings {
    const current = this.getSettings();
    const updated = { ...current, ...settings };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(updated));
    } catch (e) {}
    return updated;
  }

  /**
   * Dispatches a notification if permission is granted and category is active.
   * Seamlessly falls back between ServiceWorker background notification and window notification.
   */
  public static async send(payload: NotificationPayload): Promise<boolean> {
    if (!this.isSupported() || Notification.permission !== 'granted') {
      return false;
    }

    const settings = this.getSettings();
    if (!settings.enabled) return false;

    // Check category channels
    const channel = payload.channel || 'task_completion';
    if (channel === 'task_completion' && !settings.taskDone) return false;
    if (channel === 'chat_response' && !settings.chatResponses) return false;
    if (channel === 'system_updates' && !settings.updates) return false;

    const notificationOptions: any = {
      body: payload.body,
      icon: '/favicon.ico',
      badge: '/favicon.ico',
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
      // Prefer ServiceWorker for Android background notifications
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

  /**
   * Send notification specifically when the document or tab is in the background
   */
  public static async sendIfBackground(payload: NotificationPayload): Promise<boolean> {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      return this.send(payload);
    }
    return false;
  }
}
