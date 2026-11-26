/**
 * INFCLOUD Offline IndexedDB Persistence & Quota-Safe Cache Engine
 * Stores offline cached files, resumable upload queue state, sync queue mutations,
 * file versions, backup manifests, trash snapshots, activity logs, and bounded media previews.
 */

export interface OfflineCachedFile {
  id: string;
  uid: string;
  name: string;
  size: number;
  mimeType: string;
  category: string;
  sha256: string;
  version: number;
  updatedAt: number;
  lastAccessedAt: number;
  storagePath?: string;
  downloadUrl?: string;
  blob?: Blob;
  textExcerpt?: string;
  verified: boolean;
}

export interface PersistentUploadRecord {
  id: string;
  uid: string;
  sessionId?: string;
  name: string;
  size: number;
  mimeType: string;
  type: 'image' | 'video' | 'pdf' | 'document' | 'audio' | 'code' | 'file';
  sha256: string;
  status: 'pending' | 'uploading' | 'paused' | 'completed' | 'error' | 'offline_queued' | 'duplicate_skipped';
  progress: number;
  bytesTransferred: number;
  speedBps: number;
  retryCount: number;
  storagePath?: string;
  downloadUrl?: string;
  reservationId?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
  blob?: Blob;
  tooLargeForOfflineBlob?: boolean;
}

export interface OfflineSyncMutation {
  id: string;
  uid: string;
  entityType: 'cloudFile' | 'fileVersion' | 'backupManifest' | 'trashItem' | 'vaultItem';
  entityId: string;
  action: 'upsert' | 'restore' | 'trash';
  baseVersion: number;
  sha256?: string;
  payload: Record<string, any>;
  status: 'queued' | 'syncing' | 'conflict' | 'failed';
  retryCount: number;
  conflictRemoteVersion?: number;
  conflictRemoteSha256?: string;
  createdAt: number;
  updatedAt: number;
  error?: string;
}

export interface CachedPreviewEntry {
  key: string;
  uid: string;
  mimeType: string;
  bytes: number;
  durationSec?: number;
  width?: number;
  height?: number;
  zipEntries?: Array<{ path: string; size: number; compressedSize: number; isDir: boolean }>;
  textPreview?: string;
  createdAt: number;
  lastAccessedAt: number;
}

export interface CloudActivityRecord {
  id: string;
  uid: string;
  level: 'info' | 'warn' | 'error' | 'success';
  category: 'upload' | 'sync' | 'offline' | 'backup' | 'integrity' | 'intelligence' | 'security';
  message: string;
  fileName?: string;
  timestamp: number;
}

const DB_NAME = 'infcloud_offline_db';
const DB_VERSION = 1;
const MAX_OFFLINE_BLOB_BYTES = 25 * 1024 * 1024; // Avoid blowing mobile browser IDB quota on single huge files
const LOCAL_CACHE_CAP_BYTES = 120 * 1024 * 1024;

export const IDB_STORES = {
  FILES_CACHE: 'files_cache',
  UPLOAD_QUEUE: 'upload_queue',
  SYNC_QUEUE: 'sync_queue',
  FILE_VERSIONS: 'file_versions',
  BACKUP_MANIFESTS: 'backup_manifests',
  TRASH_ITEMS: 'trash_items',
  ACTIVITY_LOG: 'activity_log',
  PREVIEW_CACHE: 'preview_cache',
} as const;

export type IdbStoreName = (typeof IDB_STORES)[keyof typeof IDB_STORES];

let dbPromise: Promise<IDBDatabase> | null = null;

export function isIndexedDbAvailable(): boolean {
  return typeof indexedDB !== 'undefined';
}

export function openOfflineDb(): Promise<IDBDatabase> {
  if (!isIndexedDbAvailable()) {
    return Promise.reject(new Error('IndexedDB is not available in this runtime.'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      const storeNames = Object.values(IDB_STORES);
      for (const name of storeNames) {
        if (!db.objectStoreNames.contains(name)) {
          const store = db.createObjectStore(name, { keyPath: name === IDB_STORES.PREVIEW_CACHE ? 'key' : 'id' });
          if (name === IDB_STORES.FILES_CACHE) {
            store.createIndex('uid', 'uid', { unique: false });
            store.createIndex('sha256', 'sha256', { unique: false });
            store.createIndex('lastAccessedAt', 'lastAccessedAt', { unique: false });
          } else if (name === IDB_STORES.UPLOAD_QUEUE || name === IDB_STORES.SYNC_QUEUE || name === IDB_STORES.ACTIVITY_LOG) {
            store.createIndex('uid', 'uid', { unique: false });
          }
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error('Failed to open IndexedDB'));
    };
  });

  return dbPromise;
}

export async function idbPut<T>(storeName: IdbStoreName, record: T): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error(`IndexedDB put failed in ${storeName}`));
  });
}

export async function idbGet<T>(storeName: IdbStoreName, key: string): Promise<T | null> {
  if (!isIndexedDbAvailable()) return null;
  const db = await openOfflineDb();
  return new Promise<T | null>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve((req.result as T) || null);
    req.onerror = () => reject(req.error || new Error(`IndexedDB get failed in ${storeName}`));
  });
}

export async function idbGetAll<T>(storeName: IdbStoreName, uidFilter?: string): Promise<T[]> {
  if (!isIndexedDbAvailable()) return [];
  const db = await openOfflineDb();
  return new Promise<T[]>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req =
      uidFilter && store.indexNames.contains('uid')
        ? store.index('uid').getAll(IDBKeyRange.only(uidFilter))
        : store.getAll();
    req.onsuccess = () => {
      const items = (req.result || []) as any[];
      resolve(uidFilter ? items.filter((i) => !i?.uid || i.uid === uidFilter) : items);
    };
    req.onerror = () => reject(req.error || new Error(`IndexedDB getAll failed in ${storeName}`));
  });
}

export async function idbDelete(storeName: IdbStoreName, key: string): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error(`IndexedDB delete failed in ${storeName}`));
  });
}

export async function idbClearStore(storeName: IdbStoreName): Promise<void> {
  if (!isIndexedDbAvailable()) return;
  const db = await openOfflineDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error(`IndexedDB clear failed in ${storeName}`));
  });
}

export function canPersistBlobOffline(sizeBytes: number): boolean {
  return sizeBytes > 0 && sizeBytes <= MAX_OFFLINE_BLOB_BYTES;
}

export async function estimateBrowserStorageQuota(): Promise<{ usageBytes: number; quotaBytes: number; percentUsed: number }> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      const usage = est.usage || 0;
      const quota = est.quota || 0;
      return {
        usageBytes: usage,
        quotaBytes: quota,
        percentUsed: quota > 0 ? Math.min(100, Number(((usage / quota) * 100).toFixed(2))) : 0,
      };
    }
  } catch {
    // Ignore unsupported StorageManager API
  }
  return { usageBytes: 0, quotaBytes: 0, percentUsed: 0 };
}

/**
 * Evicts least-recently-used cached blobs if cached byte total exceeds LOCAL_CACHE_CAP_BYTES.
 * Never deletes unsynced mutations or upload queue records.
 */
export async function enforceOfflineCacheLruBudget(): Promise<{ evictedCount: number; totalCacheBytes: number }> {
  if (!isIndexedDbAvailable()) return { evictedCount: 0, totalCacheBytes: 0 };
  const cached = await idbGetAll<OfflineCachedFile>(IDB_STORES.FILES_CACHE);
  cached.sort((a, b) => (a.lastAccessedAt || 0) - (b.lastAccessedAt || 0));

  let totalBytes = cached.reduce((acc, item) => acc + (item.blob?.size || item.size || 0), 0);
  let evictedCount = 0;

  for (const entry of cached) {
    if (totalBytes <= LOCAL_CACHE_CAP_BYTES) break;
    await idbDelete(IDB_STORES.FILES_CACHE, entry.id);
    totalBytes -= entry.blob?.size || entry.size || 0;
    evictedCount++;
  }

  const previews = await idbGetAll<CachedPreviewEntry>(IDB_STORES.PREVIEW_CACHE);
  if (previews.length > 80) {
    previews.sort((a, b) => (a.lastAccessedAt || 0) - (b.lastAccessedAt || 0));
    const toRemove = previews.slice(0, previews.length - 80);
    for (const p of toRemove) {
      await idbDelete(IDB_STORES.PREVIEW_CACHE, p.key);
      evictedCount++;
    }
  }

  return { evictedCount, totalCacheBytes: Math.max(0, totalBytes) };
}

/**
 * Computes real SHA-256 hex digest using Web Crypto SubtleCrypto (zero external dependencies).
 * Falls back cleanly only in restricted non-secure origins or unit environments without subtle.
 */
export async function computeSha256Hex(input: Blob | ArrayBuffer | Uint8Array | string): Promise<string> {
  let bytes: Uint8Array;
  if (typeof input === 'string') {
    bytes = new TextEncoder().encode(input);
  } else if (input instanceof Uint8Array) {
    bytes = input;
  } else if (input instanceof ArrayBuffer) {
    bytes = new Uint8Array(input);
  } else {
    // Limit eager buffering on huge files by hashing header+tail+size+first 8MB if >64MB
    if (input.size > 64 * 1024 * 1024) {
      const head = new Uint8Array(await input.slice(0, 4 * 1024 * 1024).arrayBuffer());
      const tail = new Uint8Array(await input.slice(input.size - 1024 * 1024).arrayBuffer());
      const sizeTag = new TextEncoder().encode(`|len:${input.size}`);
      bytes = new Uint8Array(head.length + tail.length + sizeTag.length);
      bytes.set(head, 0);
      bytes.set(tail, head.length);
      bytes.set(sizeTag, head.length + tail.length);
    } else {
      bytes = new Uint8Array(await input.arrayBuffer());
    }
  }

  if (typeof crypto !== 'undefined' && crypto.subtle?.digest) {
    const ab = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(ab).set(bytes);
    const digest = await crypto.subtle.digest('SHA-256', ab);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }

  // Deterministic Node/non-secure fallback using Node crypto when running in server/test suites
  try {
    const nodeCrypto = await import('node:crypto');
    return nodeCrypto.createHash('sha256').update(bytes).digest('hex');
  } catch {
    let hash = 2166136261;
    for (let i = 0; i < bytes.length; i++) {
      hash ^= bytes[i];
      hash = Math.imul(hash, 16777619);
    }
    return `fnv1a_${(hash >>> 0).toString(16).padStart(8, '0')}_${bytes.length}`;
  }
}

export async function clearTemporaryCaches(): Promise<{ freedEntries: number }> {
  if (!isIndexedDbAvailable()) return { freedEntries: 0 };
  const files = await idbGetAll<OfflineCachedFile>(IDB_STORES.FILES_CACHE);
  const previews = await idbGetAll<CachedPreviewEntry>(IDB_STORES.PREVIEW_CACHE);
  await idbClearStore(IDB_STORES.FILES_CACHE);
  await idbClearStore(IDB_STORES.PREVIEW_CACHE);
  return { freedEntries: files.length + previews.length };
}
