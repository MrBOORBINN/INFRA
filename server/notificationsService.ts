import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export type NotificationEventKey =
  | 'tokens_reset'
  | 'low_tokens'
  | 'response_ready'
  | 'upload_complete'
  | 'upload_failed'
  | 'storage_almost_full'
  | 'storage_full'
  | 'new_signin'
  | 'security_updated'
  | 'integration_attention';

export type NotificationCategory = 'tokens' | 'chat' | 'storage' | 'security' | 'integrations';
export type NotificationLevel = 'info' | 'success' | 'warning' | 'error';

export interface NotificationItem {
  id: string;
  uid: string;
  eventKey: NotificationEventKey;
  category: NotificationCategory;
  title: string;
  message: string;
  level: NotificationLevel;
  read: boolean;
  createdAt: string;
  dedupeKey?: string;
  metadata?: Record<string, any>;
}

interface NotificationTemplate {
  category: NotificationCategory;
  title: string;
  message: string;
  level: NotificationLevel;
  defaultCooldownMs: number;
}

export const NOTIFICATION_TEMPLATES: Record<NotificationEventKey, NotificationTemplate> = {
  tokens_reset: {
    category: 'tokens',
    title: 'Tokens Reset',
    message: 'Your tokens have been reset.',
    level: 'success',
    defaultCooldownMs: 60_000,
  },
  low_tokens: {
    category: 'tokens',
    title: 'Low Token Balance',
    message: 'Your token balance is running low.',
    level: 'warning',
    defaultCooldownMs: 30 * 60_000,
  },
  response_ready: {
    category: 'chat',
    title: 'Response Ready',
    message: 'Your response is ready.',
    level: 'info',
    defaultCooldownMs: 2_000,
  },
  upload_complete: {
    category: 'storage',
    title: 'Upload Complete',
    message: 'Your file upload is complete.',
    level: 'success',
    defaultCooldownMs: 1_500,
  },
  upload_failed: {
    category: 'storage',
    title: 'Upload Failed',
    message: 'Your file upload failed.',
    level: 'error',
    defaultCooldownMs: 3_000,
  },
  storage_almost_full: {
    category: 'storage',
    title: 'Storage Almost Full',
    message: 'Your storage is almost full.',
    level: 'warning',
    defaultCooldownMs: 30 * 60_000,
  },
  storage_full: {
    category: 'storage',
    title: 'Storage Full',
    message: 'Your storage is full.',
    level: 'error',
    defaultCooldownMs: 15 * 60_000,
  },
  new_signin: {
    category: 'security',
    title: 'New Sign-In Detected',
    message: 'A new sign-in was detected.',
    level: 'warning',
    defaultCooldownMs: 10 * 60_000,
  },
  security_updated: {
    category: 'security',
    title: 'Security Updated',
    message: 'Your account security settings were updated.',
    level: 'info',
    defaultCooldownMs: 10_000,
  },
  integration_attention: {
    category: 'integrations',
    title: 'Integration Attention Required',
    message: 'A connected integration needs attention.',
    level: 'warning',
    defaultCooldownMs: 15 * 60_000,
  },
};

const DATA_DIR = path.join(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
const NOTIFICATIONS_FILE = path.join(DATA_DIR, 'user_notifications.json');

const userNotifications = new Map<string, NotificationItem[]>();
const dedupeTimestamps = new Map<string, number>();

function loadNotifications() {
  try {
    if (!fs.existsSync(NOTIFICATIONS_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(NOTIFICATIONS_FILE, 'utf-8'));
    if (raw && typeof raw === 'object') {
      for (const [uid, list] of Object.entries(raw)) {
        if (Array.isArray(list)) {
          userNotifications.set(uid, list.slice(-100) as NotificationItem[]);
        }
      }
    }
  } catch (err) {
    console.warn('[NotificationsService] Failed loading persisted notifications:', err);
  }
}
loadNotifications();

function persistNotifications() {
  try {
    const out: Record<string, NotificationItem[]> = {};
    for (const [uid, items] of userNotifications.entries()) {
      out[uid] = items.slice(-100);
    }
    const tmp = `${NOTIFICATIONS_FILE}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf-8');
    fs.renameSync(tmp, NOTIFICATIONS_FILE);
  } catch (err) {
    console.warn('[NotificationsService] Failed persisting notifications:', err);
  }
}

export function emitNotification(
  uid: string,
  eventKey: NotificationEventKey,
  options?: {
    title?: string;
    message?: string;
    dedupeKey?: string;
    cooldownMs?: number;
    metadata?: Record<string, any>;
  }
): { emitted: boolean; item?: NotificationItem } {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return { emitted: false };

  const tpl = NOTIFICATION_TEMPLATES[eventKey];
  if (!tpl) return { emitted: false };

  const now = Date.now();
  const cooldownMs =
    typeof options?.cooldownMs === 'number' && options.cooldownMs >= 0
      ? options.cooldownMs
      : tpl.defaultCooldownMs;
  const dedupeKey = `${cleanUid}:${options?.dedupeKey || eventKey}`;

  if (cooldownMs > 0) {
    const lastAt = dedupeTimestamps.get(dedupeKey) || 0;
    if (now - lastAt < cooldownMs) {
      return { emitted: false };
    }
  }
  dedupeTimestamps.set(dedupeKey, now);

  const existing = userNotifications.get(cleanUid) || [];
  const item: NotificationItem = {
    id: `notif_${now.toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
    uid: cleanUid,
    eventKey,
    category: tpl.category,
    title: (options?.title || tpl.title).slice(0, 140),
    message: (options?.message || tpl.message).slice(0, 320),
    level: tpl.level,
    read: false,
    createdAt: new Date(now).toISOString(),
    dedupeKey: options?.dedupeKey || eventKey,
    metadata: options?.metadata,
  };

  const next = [item, ...existing].slice(0, 100);
  userNotifications.set(cleanUid, next);
  persistNotifications();
  return { emitted: true, item };
}

export function listNotifications(uid: string): {
  items: NotificationItem[];
  unreadCount: number;
} {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return { items: [], unreadCount: 0 };
  const items = userNotifications.get(cleanUid) || [];
  const unreadCount = items.reduce((sum, i) => sum + (i.read ? 0 : 1), 0);
  return { items, unreadCount };
}

export function markNotificationsRead(
  uid: string,
  ids?: string[]
): { items: NotificationItem[]; unreadCount: number } {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return { items: [], unreadCount: 0 };
  const items = userNotifications.get(cleanUid) || [];
  const idSet = Array.isArray(ids) && ids.length > 0 ? new Set(ids) : null;
  let changed = false;
  const updated = items.map((item) => {
    if ((!idSet || idSet.has(item.id)) && !item.read) {
      changed = true;
      return { ...item, read: true };
    }
    return item;
  });
  if (changed) {
    userNotifications.set(cleanUid, updated);
    persistNotifications();
  }
  const unreadCount = updated.reduce((sum, i) => sum + (i.read ? 0 : 1), 0);
  return { items: updated, unreadCount };
}

export function clearNotifications(uid: string): void {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return;
  if (userNotifications.has(cleanUid)) {
    userNotifications.set(cleanUid, []);
    persistNotifications();
  }
}

export function deleteUserNotifications(uid: string): void {
  const cleanUid = String(uid || '').trim();
  if (!cleanUid) return;
  userNotifications.delete(cleanUid);
  for (const key of dedupeTimestamps.keys()) {
    if (key.startsWith(`${cleanUid}:`)) {
      dedupeTimestamps.delete(key);
    }
  }
  persistNotifications();
}
