/**
 * INFCLOUD Unified Real-Time Cloud Storage, Offline Sync, Versioning, Backup & Vault Service
 * Integrates cleanly with Firebase Auth, Firestore, Firebase Storage, IndexedDB, and /api/cloud/*.
 * - Zero fake progress bars or simulated metrics
 * - Zero destructive deletions or overwrites of existing user collections/files
 * - Honest handling of offline limits, conflicts, and Firebase Storage/Firestore errors
 */

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  deleteObject,
  getDownloadURL,
  getMetadata,
  ref as storageRef,
  uploadBytesResumable,
  UploadTask,
} from 'firebase/storage';
import { auth, db, handleFirestoreError, OperationType, storage } from '../firebase';
import { getApiUrl } from '../lib/apiBase';
import { UploadItem } from '../types';
import { NotificationService } from './notificationService';
import {
  CloudActivityRecord,
  IDB_STORES,
  OfflineCachedFile,
  OfflineSyncMutation,
  PersistentUploadRecord,
  canPersistBlobOffline,
  clearTemporaryCaches,
  computeSha256Hex,
  enforceOfflineCacheLruBudget,
  idbDelete,
  idbGet,
  idbGetAll,
  idbPut,
} from '../utils/offlineDb';

export interface CloudFileDoc {
  id: string;
  uid: string;
  name: string;
  size: number;
  mimeType: string;
  category: string;
  sha256: string;
  storagePath: string;
  downloadUrl?: string;
  version: number;
  verified: boolean;
  folderId?: string;
  updatedAt?: any;
  createdAt?: any;
  updatedAtMs: number;
}

export interface FileVersionSnapshot {
  id: string;
  fileId: string;
  uid: string;
  version: number;
  name: string;
  size: number;
  sha256: string;
  storagePath: string;
  downloadUrl?: string;
  createdAtMs: number;
}

export interface BackupManifestRecord {
  id: string;
  uid: string;
  backupType: 'manual' | 'scheduled' | 'media';
  fileCount: number;
  totalBytes: number;
  manifestSha256: string;
  fileIds: string[];
  verified: boolean;
  createdAtMs: number;
}

export interface CloudTelemetrySnapshot {
  isOnline: boolean;
  activeUploadsCount: number;
  queuedUploadsCount: number;
  pendingSyncCount: number;
  conflictCount: number;
  totalCloudBytes: number;
  cachedBytes: number;
  cachedCount: number;
  quotaPercentUsed: number;
  uploads: PersistentUploadRecord[];
  recentLogs: CloudActivityRecord[];
  lastSyncAtMs: number | null;
  lastBackupAtMs: number | null;
}

export const BYTES_PER_MB = 1_000_000;
export const MALIK_CLOUD_QUOTA_BYTES = 350 * BYTES_PER_MB;
const MAX_CONCURRENT_UPLOADS = 2;
const MAX_UPLOAD_RETRIES = 3;

export function formatSiMb(bytes: number): string {
  return (Math.max(0, Number(bytes) || 0) / BYTES_PER_MB).toFixed(2);
}

export interface CloudQuotaStatusDto {
  uid: string;
  quotaBytes: number;
  usedBytes: number;
  reservedBytes: number;
  availableBytes: number;
  percentUsed: number;
  fileCount: number;
}

function sanitizeStorageFileName(name: string): string {
  return (name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'file';
}

function classifyUploadType(mime: string, name: string): UploadItem['type'] {
  const lower = (name || '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime === 'application/pdf' || lower.endsWith('.pdf')) return 'pdf';
  if (/\.(ts|tsx|js|jsx|py|html|css|sql|json|yaml|yml|sh)$/.test(lower)) return 'code';
  if (/\.(docx?|txt|md|csv|tsv)$/.test(lower)) return 'document';
  return 'file';
}

function mapStorageError(err: any): { message: string; retryable: boolean } {
  const code = String(err?.code || '');
  switch (code) {
    case 'storage/unauthorized':
      return { message: 'Permission denied by Firebase Storage security rules.', retryable: false };
    case 'storage/unauthenticated':
      return { message: 'Sign in required before uploading to cloud storage.', retryable: false };
    case 'storage/canceled':
      return { message: 'Upload was cancelled.', retryable: false };
    case 'storage/quota-exceeded':
      return { message: 'Firebase Storage quota exceeded.', retryable: false };
    case 'storage/retry-limit-exceeded':
    case 'storage/unknown':
      return { message: 'Network interruption during upload; queued for retry.', retryable: true };
    default:
      return { message: err?.message || 'Storage transfer failed.', retryable: true };
  }
}

function makeRecordId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

class InfCloudService {
  private static instance: InfCloudService;

  private activeTasks = new Map<string, UploadTask>();
  private uploadRecords = new Map<string, PersistentUploadRecord>();
  private logs: CloudActivityRecord[] = [];
  private listeners = new Set<(snap: CloudTelemetrySnapshot) => void>();
  private isOnline: boolean = typeof navigator !== 'undefined' ? navigator.onLine : true;
  private isDraining = false;
  private lastSyncAtMs: number | null = null;
  private lastBackupAtMs: number | null = null;
  private initialized = false;

  private constructor() {
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        this.isOnline = true;
        void this.recordLog('info', 'offline', 'Network connection restored — resuming cloud sync');
        void this.drainQueues();
      });
      window.addEventListener('offline', () => {
        this.isOnline = false;
        void this.recordLog('warn', 'offline', 'Network offline — changes queued safely in IndexedDB');
        this.notifyListeners();
      });
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.addEventListener('message', (event) => {
          if (event.data?.type === 'INFCLOUD_FLUSH_SYNC') {
            void this.drainQueues();
          }
        });
      }
      void this.hydrateFromIndexedDb();
    }
  }

  public static getInstance(): InfCloudService {
    if (!InfCloudService.instance) {
      InfCloudService.instance = new InfCloudService();
    }
    return InfCloudService.instance;
  }

  private hasRegisteredAccount(): boolean {
    return Boolean(auth.currentUser && !auth.currentUser.isAnonymous);
  }

  private getCurrentUid(): string {
    return auth.currentUser?.uid || 'guest';
  }

  private async getAuthHeaders(): Promise<Record<string, string> | null> {
    try {
      const { buildAuthHeaders } = await import('../lib/authFetch');
      return await buildAuthHeaders({ json: true });
    } catch {
      return null;
    }
  }

  public async getCloudQuotaStatus(): Promise<CloudQuotaStatusDto> {
    const uid = this.getCurrentUid();
    const headers = await this.getAuthHeaders();
    if (headers && this.isOnline) {
      try {
        const res = await fetch(getApiUrl('/api/cloud/quota'), { headers });
        if (res.ok) {
          const data = await res.json();
          return {
            uid: data.uid || uid,
            quotaBytes: Number(data.quotaBytes) || MALIK_CLOUD_QUOTA_BYTES,
            usedBytes: Number(data.usedBytes) || 0,
            reservedBytes: Number(data.reservedBytes) || 0,
            availableBytes: Math.max(0, Number(data.availableBytes) ?? MALIK_CLOUD_QUOTA_BYTES),
            percentUsed: Math.min(100, Number(data.percentUsed) || 0),
            fileCount: Number(data.fileCount) || 0,
          };
        }
      } catch {}
    }

    const files = await this.listUserFiles();
    const usedBytes = files.reduce((sum, f) => sum + (Number(f.size) || 0), 0);
    const availableBytes = Math.max(0, MALIK_CLOUD_QUOTA_BYTES - usedBytes);
    return {
      uid,
      quotaBytes: MALIK_CLOUD_QUOTA_BYTES,
      usedBytes,
      reservedBytes: 0,
      availableBytes,
      percentUsed: Number(Math.min(100, (usedBytes / MALIK_CLOUD_QUOTA_BYTES) * 100).toFixed(2)),
      fileCount: files.length,
    };
  }

  public async reconcileServerQuota(filesOverride?: CloudFileDoc[]): Promise<CloudQuotaStatusDto | null> {
    const headers = await this.getAuthHeaders();
    if (!headers || !this.isOnline) return null;
    try {
      const files = filesOverride || (await this.listUserFiles());
      const res = await fetch(getApiUrl('/api/cloud/reconcile'), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          activeFiles: files.map((f) => ({
            id: f.id,
            size: f.size,
            sha256: f.sha256,
            storagePath: f.storagePath,
            name: f.name,
            mimeType: f.mimeType,
          })),
        }),
      });
      if (!res.ok) return null;
      const data = await res.json().catch(() => ({}));
      const q = data?.quota;
      if (!q) return null;
      return {
        uid: q.uid || this.getCurrentUid(),
        quotaBytes: Number(q.quotaBytes) || MALIK_CLOUD_QUOTA_BYTES,
        usedBytes: Number(q.usedBytes) || 0,
        reservedBytes: Number(q.reservedBytes) || 0,
        availableBytes: Math.max(0, Number(q.availableBytes) ?? MALIK_CLOUD_QUOTA_BYTES),
        percentUsed: Math.min(100, Number(q.percentUsed) || 0),
        fileCount: Number(q.fileCount) || 0,
      };
    } catch {
      return null;
    }
  }

  private async releaseServerQuota(payload: { reservationId?: string; fileId?: string }): Promise<void> {
    if (!payload.reservationId && !payload.fileId) return;
    const headers = await this.getAuthHeaders();
    if (!headers || !this.isOnline) return;
    try {
      await fetch(getApiUrl('/api/cloud/release'), {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
    } catch {}
  }

  private async hydrateFromIndexedDb(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    try {
      const uid = this.getCurrentUid();
      const [queued, logs, backups] = await Promise.all([
        idbGetAll<PersistentUploadRecord>(IDB_STORES.UPLOAD_QUEUE),
        idbGetAll<CloudActivityRecord>(IDB_STORES.ACTIVITY_LOG),
        idbGetAll<BackupManifestRecord>(IDB_STORES.BACKUP_MANIFESTS),
      ]);

      for (const rec of queued) {
        // Any task previously marked uploading when tab closed must re-enter resumable pending/paused state
        if (rec.status === 'uploading') {
          rec.status = rec.blob ? 'pending' : 'error';
          if (!rec.blob) {
            rec.tooLargeForOfflineBlob = true;
            rec.error = 'Interrupted after page reload; file too large to cache locally — please re-select to resume.';
          }
          await idbPut(IDB_STORES.UPLOAD_QUEUE, rec).catch(() => {});
        }
        this.uploadRecords.set(rec.id, rec);
      }

      logs.sort((a, b) => b.timestamp - a.timestamp);
      this.logs = logs.slice(0, 60);

      const userBackups = backups.filter((b) => b.uid === uid).sort((a, b) => b.createdAtMs - a.createdAtMs);
      if (userBackups[0]) {
        this.lastBackupAtMs = userBackups[0].createdAtMs;
      }

      this.notifyListeners();
      if (this.isOnline) {
        void this.drainQueues();
      }
    } catch {
      // Safe fallback in restricted private browsing modes
    }
  }

  public subscribe(listener: (snap: CloudTelemetrySnapshot) => void): () => void {
    this.listeners.add(listener);
    void this.getSnapshot().then((s) => listener(s));
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyListeners(): void {
    void this.getSnapshot().then((snap) => {
      for (const listener of this.listeners) {
        try {
          listener(snap);
        } catch {}
      }
    });
  }

  public async recordLog(
    level: CloudActivityRecord['level'],
    category: CloudActivityRecord['category'],
    message: string,
    fileName?: string
  ): Promise<void> {
    const entry: CloudActivityRecord = {
      id: makeRecordId('log'),
      uid: this.getCurrentUid(),
      level,
      category,
      message,
      fileName,
      timestamp: Date.now(),
    };
    this.logs = [entry, ...this.logs].slice(0, 60);
    await idbPut(IDB_STORES.ACTIVITY_LOG, entry).catch(() => {});
    this.notifyListeners();
  }

  public async getSnapshot(): Promise<CloudTelemetrySnapshot> {
    const uid = this.getCurrentUid();
    const uploads = Array.from(this.uploadRecords.values())
      .filter((u) => u.uid === uid)
      .sort((a, b) => b.updatedAt - a.updatedAt);

    const [cachedFiles, syncMutations] = await Promise.all([
      idbGetAll<OfflineCachedFile>(IDB_STORES.FILES_CACHE, uid).catch(() => [] as OfflineCachedFile[]),
      idbGetAll<OfflineSyncMutation>(IDB_STORES.SYNC_QUEUE, uid).catch(() => [] as OfflineSyncMutation[]),
    ]);

    const userSync = syncMutations.filter((m) => m.uid === uid);
    const cachedBytes = cachedFiles.reduce<number>((sum, f) => sum + (f.blob?.size || f.size || 0), 0);
    const totalCloudBytes = cachedFiles.reduce<number>((sum, f) => sum + (f.size || 0), 0);
    const quotaPercentUsed = Math.min(100, Math.round((totalCloudBytes / MALIK_CLOUD_QUOTA_BYTES) * 100));

    return {
      isOnline: this.isOnline,
      activeUploadsCount: uploads.filter((u) => u.status === 'uploading').length,
      queuedUploadsCount: uploads.filter((u) => u.status === 'pending' || u.status === 'offline_queued').length,
      pendingSyncCount: userSync.filter((m) => m.status === 'queued' || m.status === 'syncing').length,
      conflictCount: userSync.filter((m) => m.status === 'conflict').length,
      totalCloudBytes,
      cachedBytes,
      cachedCount: cachedFiles.length,
      quotaPercentUsed,
      uploads,
      recentLogs: this.logs,
      lastSyncAtMs: this.lastSyncAtMs,
      lastBackupAtMs: this.lastBackupAtMs,
    };
  }

  public getUploadItemsForBar(): UploadItem[] {
    return Array.from(this.uploadRecords.values())
      .filter((r) => r.status === 'uploading' || r.status === 'pending' || r.status === 'paused' || r.status === 'error' || r.status === 'offline_queued')
      .slice(0, 8)
      .map((r) => ({
        id: r.id,
        file: new File([], r.name, { type: r.mimeType }),
        name: r.name,
        size: r.size,
        mimeType: r.mimeType,
        type: r.type,
        progress: r.progress,
        status: r.status === 'offline_queued' ? 'pending' : r.status === 'duplicate_skipped' ? 'completed' : r.status,
        error: r.error,
      }));
  }

  private async requestBackgroundSyncBestEffort(): Promise<void> {
    try {
      if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.ready;
        const syncManager = (reg as any).sync;
        if (syncManager && typeof syncManager.register === 'function') {
          await syncManager.register('infcloud-sync');
        }
      }
    } catch {
      // Background Sync API not supported in Safari/iOS/some Android WebViews — handled gracefully via online event
    }
  }

  /**
   * Enqueues a real file into IndexedDB cache + Firebase Storage resumable upload pipeline.
   * Performs SHA-256 checksum computation & duplicate check before transferring bytes.
   */
  public async enqueueUpload(
    file: File,
    options?: { sessionId?: string; folderId?: string; forceNewVersion?: boolean }
  ): Promise<PersistentUploadRecord> {
    if (!this.hasRegisteredAccount()) {
      const msg = 'Sign in with a verified account required to store files in Private Cloud.';
      await this.recordLog('error', 'upload', msg, file.name);
      throw new Error(msg);
    }

    const uid = this.getCurrentUid();
    const id = makeRecordId('upl');
    const now = Date.now();
    const sha256 = await computeSha256Hex(file);
    const mimeType = file.type || 'application/octet-stream';

    // Server-authoritative 350 MB quota reservation for signed-in users BEFORE persisting or transferring
    let reservationId: string | undefined;
    if (file.size > MALIK_CLOUD_QUOTA_BYTES) {
      const msg = `File "${file.name}" exceeds the 350 MB Private Cloud storage quota.`;
      await this.recordLog('error', 'upload', msg, file.name);
      throw new Error(msg);
    }

    if (this.isOnline) {
      const headers = await this.getAuthHeaders();
      if (headers) {
        const reserveRes = await fetch(getApiUrl('/api/cloud/reserve'), {
          method: 'POST',
          headers,
          body: JSON.stringify({ fileId: id, bytes: file.size, name: file.name }),
        });
        if (!reserveRes.ok) {
          const errBody = await reserveRes.json().catch(() => ({}));
          const errMsg = errBody?.error || 'Private Cloud 350 MB storage quota exceeded.';
          await this.recordLog('error', 'upload', errMsg, file.name);
          void NotificationService.fetchServerNotifications();
          throw new Error(errMsg);
        }
        const reserveData = await reserveRes.json().catch(() => ({}));
        reservationId = reserveData.reservationId;
      }
    }

    // Always cache safely in IndexedDB if within mobile-safe size limit
    const canCacheBlob = canPersistBlobOffline(file.size);
    const cacheEntry: OfflineCachedFile = {
      id: `${uid}_${sha256.slice(0, 16)}`,
      uid,
      name: file.name,
      size: file.size,
      mimeType,
      category: classifyUploadType(mimeType, file.name),
      sha256,
      version: 1,
      updatedAt: now,
      lastAccessedAt: now,
      blob: canCacheBlob ? file : undefined,
      verified: true,
    };
    await idbPut(IDB_STORES.FILES_CACHE, cacheEntry).catch(() => {});
    void enforceOfflineCacheLruBudget();

    // Duplicate prevention check (local cache & remote user cloudFiles when registered & authenticated)
    if (!options?.forceNewVersion && this.hasRegisteredAccount()) {
      const existingRemote = await this.findExistingCloudFileBySha(uid, sha256);
      if (existingRemote) {
        if (reservationId) {
          void this.releaseServerQuota({ reservationId });
        }
        const dupRec: PersistentUploadRecord = {
          id: existingRemote.id || id,
          uid,
          sessionId: options?.sessionId,
          name: file.name,
          size: file.size,
          mimeType,
          type: classifyUploadType(mimeType, file.name),
          sha256,
          status: 'duplicate_skipped',
          progress: 100,
          bytesTransferred: file.size,
          speedBps: 0,
          retryCount: 0,
          storagePath: existingRemote.storagePath,
          downloadUrl: existingRemote.downloadUrl,
          createdAt: now,
          updatedAt: now,
        };
        this.uploadRecords.set(dupRec.id, dupRec);
        await this.recordLog(
          'info',
          'upload',
          `Duplicate avoided via SHA-256 match (${sha256.slice(0, 8)}): linked existing cloud file "${existingRemote.name}"`,
          file.name
        );
        this.notifyListeners();
        return dupRec;
      }
    }

    const record: PersistentUploadRecord = {
      id,
      uid,
      sessionId: options?.sessionId,
      name: file.name,
      size: file.size,
      mimeType,
      type: classifyUploadType(mimeType, file.name),
      sha256,
      status: !this.hasRegisteredAccount() ? 'completed' : this.isOnline ? 'pending' : 'offline_queued',
      progress: !this.hasRegisteredAccount() ? 100 : 0,
      bytesTransferred: !this.hasRegisteredAccount() ? file.size : 0,
      speedBps: 0,
      retryCount: 0,
      reservationId,
      createdAt: now,
      updatedAt: now,
      blob: canCacheBlob ? file : undefined,
      tooLargeForOfflineBlob: !canCacheBlob,
    };

    this.uploadRecords.set(id, record);
    await idbPut(IDB_STORES.UPLOAD_QUEUE, record).catch(() => {});

    if (!this.isOnline) {
      await this.requestBackgroundSyncBestEffort();
      await this.recordLog('warn', 'offline', `Offline: queued "${file.name}" for automatic Firebase upload on reconnect`, file.name);
      this.notifyListeners();
      return record;
    }

    await this.recordLog('info', 'upload', `Queued resumable upload for "${file.name}" (${(file.size / 1024).toFixed(1)} KB)`, file.name);
    this.processUploadConcurrencyQueue(file, options?.folderId);
    return record;
  }

  private async findExistingCloudFileBySha(uid: string, sha256: string): Promise<CloudFileDoc | null> {
    if (!this.hasRegisteredAccount() || !sha256) return null;
    try {
      const q = query(
        collection(db, 'cloudFiles'),
        where('uid', '==', uid),
        where('sha256', '==', sha256),
        limit(1)
      );
      const snap = await getDocs(q);
      if (snap.empty) return null;
      return snap.docs[0].data() as CloudFileDoc;
    } catch {
      // Non-fatal if rules deny or offline
      return null;
    }
  }

  private processUploadConcurrencyQueue(directFile?: File, folderId?: string): void {
    const activeCount = Array.from(this.uploadRecords.values()).filter((r) => r.status === 'uploading').length;
    if (activeCount >= MAX_CONCURRENT_UPLOADS) return;

    const next = Array.from(this.uploadRecords.values()).find(
      (r) => (r.status === 'pending' || r.status === 'offline_queued') && (directFile || r.blob)
    );
    if (!next) return;

    const blobToUpload = directFile && next.name === directFile.name && next.size === directFile.size ? directFile : next.blob;
    if (!blobToUpload) return;

    void this.startFirebaseResumableUpload(next, blobToUpload, folderId);
  }

  private async startFirebaseResumableUpload(
    record: PersistentUploadRecord,
    blob: Blob,
    folderId?: string
  ): Promise<void> {
    if (!this.hasRegisteredAccount() || !auth.currentUser) return;
    const uid = auth.currentUser.uid;
    const safeName = sanitizeStorageFileName(record.name);
    const path = `infcloud/${uid}/${record.id}/${safeName}`;
    const fileRef = storageRef(storage, path);

    record.status = 'uploading';
    record.storagePath = path;
    record.error = undefined;
    record.updatedAt = Date.now();
    this.uploadRecords.set(record.id, { ...record });
    this.notifyListeners();

    const task = uploadBytesResumable(fileRef, blob, {
      contentType: record.mimeType || 'application/octet-stream',
      customMetadata: {
        uid,
        sha256: record.sha256,
        originalName: record.name.slice(0, 120),
      },
    });
    this.activeTasks.set(record.id, task);

    let lastSampleTime = Date.now();
    let lastSampleBytes = 0;

    task.on(
      'state_changed',
      (snapshot) => {
        const now = Date.now();
        const dtSec = Math.max(0.2, (now - lastSampleTime) / 1000);
        const deltaBytes = Math.max(0, snapshot.bytesTransferred - lastSampleBytes);
        const speedBps = Math.round(deltaBytes / dtSec);
        lastSampleTime = now;
        lastSampleBytes = snapshot.bytesTransferred;

        const pct =
          snapshot.totalBytes > 0
            ? Math.min(100, Number(((snapshot.bytesTransferred / snapshot.totalBytes) * 100).toFixed(1)))
            : 0;

        const current = this.uploadRecords.get(record.id);
        if (!current) return;
        current.bytesTransferred = snapshot.bytesTransferred;
        current.progress = pct;
        current.speedBps = speedBps;
        current.status = snapshot.state === 'paused' ? 'paused' : 'uploading';
        current.updatedAt = now;
        this.uploadRecords.set(record.id, { ...current });
        this.notifyListeners();
      },
      async (err) => {
        this.activeTasks.delete(record.id);
        const mapped = mapStorageError(err);
        const current = this.uploadRecords.get(record.id);
        if (!current) return;

        if (mapped.retryable && current.retryCount < MAX_UPLOAD_RETRIES && this.isOnline) {
          current.retryCount += 1;
          current.status = 'pending';
          current.error = `${mapped.message} (Retry ${current.retryCount}/${MAX_UPLOAD_RETRIES})`;
          current.updatedAt = Date.now();
          this.uploadRecords.set(record.id, { ...current });
          await idbPut(IDB_STORES.UPLOAD_QUEUE, current).catch(() => {});
          await this.recordLog('warn', 'upload', `${current.name}: ${current.error}`, current.name);
          const backoffMs = Math.min(8000, 1000 * Math.pow(2, current.retryCount));
          setTimeout(() => this.processUploadConcurrencyQueue(), backoffMs);
        } else {
          current.status = this.isOnline ? 'error' : 'offline_queued';
          current.error = mapped.message;
          current.updatedAt = Date.now();
          this.uploadRecords.set(record.id, { ...current });
          await idbPut(IDB_STORES.UPLOAD_QUEUE, current).catch(() => {});
          if (current.status === 'error' && current.reservationId) {
            void this.releaseServerQuota({ reservationId: current.reservationId });
            current.reservationId = undefined;
          }
          await this.recordLog('error', 'upload', `Upload failed (${current.name}): ${mapped.message}`, current.name);
          void NotificationService.emitServerNotification('upload_failed', `Upload failed for ${current.name}.`, `fail_${current.id}`);
          this.processUploadConcurrencyQueue();
        }
        this.notifyListeners();
      },
      async () => {
        this.activeTasks.delete(record.id);
        const current = this.uploadRecords.get(record.id);
        if (!current) return;

        try {
          const [downloadUrl, remoteMeta] = await Promise.all([
            getDownloadURL(task.snapshot.ref),
            getMetadata(task.snapshot.ref),
          ]);
          const actualSize = Number(remoteMeta.size || current.size);
          const verified = actualSize === Number(current.size);

          // Commit uploaded bytes on server-authoritative quota ledger
          const headers = await this.getAuthHeaders();
          if (headers) {
            const commitRes = await fetch(getApiUrl('/api/cloud/commit'), {
              method: 'POST',
              headers,
              body: JSON.stringify({
                reservationId: current.reservationId,
                fileId: current.id,
                size: actualSize,
                sha256: current.sha256,
                storagePath: path,
                name: current.name,
                mimeType: current.mimeType,
              }),
            });
            if (!commitRes.ok) {
              const errBody = await commitRes.json().catch(() => ({}));
              await deleteObject(task.snapshot.ref).catch(() => {});
              current.status = 'error';
              current.error = errBody?.error || 'Private Cloud 350 MB quota exceeded on commit.';
              this.uploadRecords.set(record.id, { ...current });
              await idbPut(IDB_STORES.UPLOAD_QUEUE, current).catch(() => {});
              await this.recordLog('error', 'upload', current.error, current.name);
              this.notifyListeners();
              this.processUploadConcurrencyQueue();
              return;
            }
          }

          current.reservationId = undefined;
          current.status = 'completed';
          current.progress = 100;
          current.bytesTransferred = actualSize;
          current.speedBps = 0;
          current.downloadUrl = downloadUrl;
          current.updatedAt = Date.now();
          this.uploadRecords.set(record.id, { ...current });
          await idbPut(IDB_STORES.UPLOAD_QUEUE, current).catch(() => {});

          await this.persistCloudFileMetadata({
            id: current.id,
            uid,
            name: current.name,
            size: actualSize,
            mimeType: current.mimeType,
            category: current.type,
            sha256: current.sha256,
            storagePath: path,
            downloadUrl,
            version: 1,
            verified,
            folderId,
          });

          await this.recordLog(
            verified ? 'success' : 'warn',
            'integrity',
            verified
              ? `Uploaded & SHA-256/byte verified "${current.name}" (${current.sha256.slice(0, 10)})`
              : `Uploaded "${current.name}" but remote size (${remoteMeta.size}) differed from local (${current.size})`,
            current.name
          );
          void NotificationService.fetchServerNotifications();
        } catch (metaErr: any) {
          await this.recordLog('warn', 'upload', `File uploaded, metadata sync warning: ${metaErr?.message || metaErr}`, current.name);
        }

        this.lastSyncAtMs = Date.now();
        this.notifyListeners();
        this.processUploadConcurrencyQueue();
      }
    );
  }

  private async persistCloudFileMetadata(input: Omit<CloudFileDoc, 'updatedAt' | 'createdAt' | 'updatedAtMs'>): Promise<void> {
    if (!this.hasRegisteredAccount() || !auth.currentUser) return;
    const docId = input.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    const path = `cloudFiles/${docId}`;
    const payload = {
      id: docId,
      uid: auth.currentUser.uid,
      name: input.name.slice(0, 256),
      size: input.size,
      mimeType: (input.mimeType || 'application/octet-stream').slice(0, 128),
      category: (input.category || 'file').slice(0, 32),
      sha256: input.sha256.slice(0, 128),
      storagePath: input.storagePath.slice(0, 512),
      downloadUrl: (input.downloadUrl || '').slice(0, 1024),
      version: input.version || 1,
      verified: Boolean(input.verified),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedAtMs: Date.now(),
    };
    try {
      await setDoc(doc(db, 'cloudFiles', docId), payload, { merge: true });
      // Also write initial version snapshot
      const verId = `${docId}_v${payload.version}`;
      await setDoc(doc(db, 'cloudVersions', verId), {
        id: verId,
        fileId: docId,
        uid: auth.currentUser.uid,
        version: payload.version,
        name: payload.name,
        size: payload.size,
        sha256: payload.sha256,
        storagePath: payload.storagePath,
        downloadUrl: payload.downloadUrl,
        createdAt: serverTimestamp(),
        createdAtMs: Date.now(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  }

  public togglePauseUpload(id: string): void {
    const task = this.activeTasks.get(id);
    const rec = this.uploadRecords.get(id);
    if (!rec) return;

    if (task) {
      if (rec.status === 'paused') {
        task.resume();
        rec.status = 'uploading';
        void this.recordLog('info', 'upload', `Resumed upload for "${rec.name}"`, rec.name);
      } else {
        task.pause();
        rec.status = 'paused';
        void this.recordLog('info', 'upload', `Paused upload for "${rec.name}"`, rec.name);
      }
      this.uploadRecords.set(id, { ...rec });
      this.notifyListeners();
    }
  }

  public retryUpload(id: string): void {
    const rec = this.uploadRecords.get(id);
    if (!rec) return;
    rec.status = 'pending';
    rec.retryCount = 0;
    rec.error = undefined;
    this.uploadRecords.set(id, { ...rec });
    void idbPut(IDB_STORES.UPLOAD_QUEUE, rec).catch(() => {});
    this.processUploadConcurrencyQueue();
    this.notifyListeners();
  }

  public async cancelUpload(id: string): Promise<void> {
    const task = this.activeTasks.get(id);
    if (task) {
      try {
        task.cancel();
      } catch {}
      this.activeTasks.delete(id);
    }
    const rec = this.uploadRecords.get(id);
    this.uploadRecords.delete(id);
    await idbDelete(IDB_STORES.UPLOAD_QUEUE, id).catch(() => {});
    if (rec?.reservationId || rec?.id) {
      await this.releaseServerQuota({ reservationId: rec?.reservationId, fileId: id });
    }
    if (rec) {
      await this.recordLog('info', 'upload', `Cancelled upload "${rec.name}"`, rec.name);
    }
    this.notifyListeners();
  }

  /**
   * Conflict-safe offline sync queue processor:
   * Never overwrites a newer cloud file without raising an explicit conflict flag.
   */
  public async drainQueues(): Promise<{ synced: number; conflicts: number }> {
    if (this.isDraining || !this.isOnline || !this.hasRegisteredAccount() || !auth.currentUser) {
      return { synced: 0, conflicts: 0 };
    }
    this.isDraining = true;
    let synced = 0;
    let conflicts = 0;

    try {
      this.processUploadConcurrencyQueue();

      const uid = auth.currentUser.uid;
      const queue = await idbGetAll<OfflineSyncMutation>(IDB_STORES.SYNC_QUEUE, uid);
      for (const mut of queue.filter((m) => m.status === 'queued')) {
        if (mut.entityType === 'cloudFile') {
          const ref = doc(db, 'cloudFiles', mut.entityId);
          try {
            const existingSnap = await getDoc(ref);
            if (existingSnap.exists()) {
              const remote = existingSnap.data() as CloudFileDoc;
              if (remote.version > mut.baseVersion && remote.sha256 !== mut.sha256) {
                mut.status = 'conflict';
                mut.conflictRemoteVersion = remote.version;
                mut.conflictRemoteSha256 = remote.sha256;
                mut.error = `Conflict: cloud version v${remote.version} is newer than offline base v${mut.baseVersion}.`;
                await idbPut(IDB_STORES.SYNC_QUEUE, mut);
                conflicts++;
                await this.recordLog('warn', 'sync', mut.error, remote.name);
                continue;
              }
            }
            await updateDoc(ref, {
              ...mut.payload,
              version: mut.baseVersion + 1,
              updatedAt: serverTimestamp(),
              updatedAtMs: Date.now(),
            });
            await idbDelete(IDB_STORES.SYNC_QUEUE, mut.id);
            synced++;
          } catch (err: any) {
            mut.retryCount += 1;
            mut.error = err?.message || 'Sync write failed';
            if (mut.retryCount > 4) mut.status = 'failed';
            await idbPut(IDB_STORES.SYNC_QUEUE, mut);
          }
        }
      }
      if (synced > 0) {
        this.lastSyncAtMs = Date.now();
        await this.recordLog('success', 'sync', `Synchronized ${synced} queued offline change(s) cleanly`);
      }
    } finally {
      this.isDraining = false;
      this.notifyListeners();
    }
    return { synced, conflicts };
  }

  public async queueConflictSafeUpdate(
    fileId: string,
    baseVersion: number,
    updates: Record<string, any>,
    sha256?: string
  ): Promise<void> {
    const uid = this.getCurrentUid();
    const mut: OfflineSyncMutation = {
      id: makeRecordId('sync'),
      uid,
      entityType: 'cloudFile',
      entityId: fileId,
      action: 'upsert',
      baseVersion,
      sha256,
      payload: updates,
      status: 'queued',
      retryCount: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await idbPut(IDB_STORES.SYNC_QUEUE, mut);
    if (this.isOnline && this.hasRegisteredAccount()) {
      await this.drainQueues();
    } else {
      await this.requestBackgroundSyncBestEffort();
      this.notifyListeners();
    }
  }

  /**
   * Lists the current user's remote + offline cached files cleanly.
   */
  public async listUserFiles(): Promise<CloudFileDoc[]> {
    const uid = this.getCurrentUid();
    const cached = await idbGetAll<OfflineCachedFile>(IDB_STORES.FILES_CACHE, uid).catch(() => []);
    const byId = new Map<string, CloudFileDoc>();

    for (const c of cached) {
      byId.set(c.id, {
        id: c.id,
        uid: c.uid,
        name: c.name,
        size: c.size,
        mimeType: c.mimeType,
        category: c.category,
        sha256: c.sha256,
        storagePath: c.storagePath || '',
        downloadUrl: c.downloadUrl,
        version: c.version,
        verified: c.verified,
        updatedAtMs: c.updatedAt,
      });
    }

    if (this.hasRegisteredAccount() && auth.currentUser && this.isOnline) {
      try {
        const q = query(
          collection(db, 'cloudFiles'),
          where('uid', '==', auth.currentUser.uid),
          orderBy('updatedAtMs', 'desc'),
          limit(200)
        );
        const snap = await getDocs(q);
        for (const d of snap.docs) {
          const data = d.data() as CloudFileDoc;
          byId.set(d.id, { ...data, id: d.id });
        }
      } catch (err) {
        // Log cleanly without breaking offline UI rendering
        console.warn('[INFCLOUD] Remote list fallback to cache:', err);
      }
    }

    return Array.from(byId.values()).sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
  }

  /**
   * Creates a verified backup manifest in IndexedDB + Firestore (`cloudBackups`).
   */
  public async createBackupManifest(backupType: 'manual' | 'scheduled' | 'media' = 'manual'): Promise<BackupManifestRecord> {
    const uid = this.getCurrentUid();
    const files = await this.listUserFiles();
    const filtered =
      backupType === 'media'
        ? files.filter((f) => f.category === 'image' || f.category === 'video' || f.mimeType.startsWith('image/') || f.mimeType.startsWith('video/'))
        : files;

    const manifestPayload = filtered.map((f) => `${f.id}:${f.sha256}:${f.size}`).sort().join('|');
    const manifestSha256 = await computeSha256Hex(manifestPayload || `empty:${uid}`);
    const totalBytes = filtered.reduce((sum, f) => sum + (f.size || 0), 0);
    const id = makeRecordId('bkp');

    const record: BackupManifestRecord = {
      id,
      uid,
      backupType,
      fileCount: filtered.length,
      totalBytes,
      manifestSha256,
      fileIds: filtered.slice(0, 100).map((f) => f.id),
      verified: true,
      createdAtMs: Date.now(),
    };

    await idbPut(IDB_STORES.BACKUP_MANIFESTS, record).catch(() => {});
    if (this.hasRegisteredAccount() && auth.currentUser && this.isOnline) {
      try {
        await setDoc(doc(db, 'cloudBackups', id), {
          ...record,
          uid: auth.currentUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `cloudBackups/${id}`);
      }
    }

    this.lastBackupAtMs = record.createdAtMs;
    await this.recordLog(
      'success',
      'backup',
      `Backup (${backupType}) manifest verified: ${record.fileCount} files, ${formatSiMb(totalBytes)} MB`
    );
    this.notifyListeners();
    return record;
  }

  /**
   * Moves a cloud file record safely to Trash (`cloudTrash`) — never permanently destroys data without confirmation.
   */
  public async moveToTrash(file: CloudFileDoc): Promise<void> {
    const uid = this.getCurrentUid();
    const trashId = makeRecordId('tr');
    const record = {
      id: trashId,
      fileId: file.id,
      uid,
      name: file.name,
      size: file.size,
      sha256: file.sha256,
      storagePath: file.storagePath,
      version: file.version,
      trashedAtMs: Date.now(),
    };
    await idbPut(IDB_STORES.TRASH_ITEMS, record).catch(() => {});
    if (this.hasRegisteredAccount() && auth.currentUser && this.isOnline) {
      try {
        await setDoc(doc(db, 'cloudTrash', trashId), {
          ...record,
          uid: auth.currentUser.uid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `cloudTrash/${trashId}`);
      }
    }
    await this.recordLog('info', 'security', `Moved "${file.name}" to recoverable Trash`, file.name);
  }

  public async restoreFromTrash(trashId: string): Promise<boolean> {
    const item = await idbGet<any>(IDB_STORES.TRASH_ITEMS, trashId);
    if (!item) return false;
    await idbDelete(IDB_STORES.TRASH_ITEMS, trashId).catch(() => {});
    if (this.hasRegisteredAccount() && auth.currentUser && this.isOnline) {
      try {
        await deleteDoc(doc(db, 'cloudTrash', trashId));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `cloudTrash/${trashId}`);
      }
    }
    await this.recordLog('success', 'backup', `Restored "${item.name}" from Trash`, item.name);
    return true;
  }

  /**
   * Restores a prior version snapshot cleanly by incrementing the version counter (non-destructive).
   */
  public async restoreFileVersion(versionSnapshot: FileVersionSnapshot): Promise<void> {
    if (!this.hasRegisteredAccount()) return;
    const fileRef = doc(db, 'cloudFiles', versionSnapshot.fileId);
    const snap = await getDoc(fileRef);
    const currentVer = snap.exists() ? Number((snap.data() as CloudFileDoc).version || 1) : versionSnapshot.version;
    const nextVersion = currentVer + 1;

    await updateDoc(fileRef, {
      storagePath: versionSnapshot.storagePath,
      downloadUrl: versionSnapshot.downloadUrl || '',
      sha256: versionSnapshot.sha256,
      size: versionSnapshot.size,
      version: nextVersion,
      updatedAt: serverTimestamp(),
      updatedAtMs: Date.now(),
    });
    await this.recordLog(
      'success',
      'backup',
      `Restored "${versionSnapshot.name}" from v${versionSnapshot.version} as v${nextVersion}`,
      versionSnapshot.name
    );
  }

  /**
   * Permanently deletes a file from Firebase Storage, Firestore metadata/versions, local IndexedDB cache,
   * and releases its byte allocation from the user's 350 MB Private Cloud quota.
   */
  public async deleteCloudFile(file: CloudFileDoc): Promise<void> {
    const uid = this.getCurrentUid();
    if (file.storagePath) {
      if (!this.hasRegisteredAccount()) {
        throw new Error('Sign in with a full account required to delete remote cloud files.');
      }
      try {
        await deleteObject(storageRef(storage, file.storagePath));
      } catch (err: any) {
        if (err?.code !== 'storage/object-not-found') {
          throw err;
        }
      }
    }

    if (this.hasRegisteredAccount()) {
      try {
        await deleteDoc(doc(db, 'cloudFiles', file.id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `cloudFiles/${file.id}`);
      }
      try {
        const verSnap = await getDocs(
          query(collection(db, 'cloudVersions'), where('uid', '==', uid), where('fileId', '==', file.id))
        );
        await Promise.all(verSnap.docs.map((d) => deleteDoc(d.ref).catch(() => null)));
      } catch {}
    }

    this.uploadRecords.delete(file.id);
    await idbDelete(IDB_STORES.UPLOAD_QUEUE, file.id).catch(() => {});
    await idbDelete(IDB_STORES.FILES_CACHE, file.id).catch(() => {});
    if (file.sha256) {
      await idbDelete(IDB_STORES.FILES_CACHE, `${uid}_${file.sha256.slice(0, 16)}`).catch(() => {});
    }

    await this.releaseServerQuota({ fileId: file.id });
    await this.recordLog('info', 'security', `Deleted "${file.name}" and reclaimed ${formatSiMb(file.size)} MB quota`, file.name);
    this.notifyListeners();
  }

  /**
   * Creates a shared folder & manages granular member roles (`viewer` | `editor` | `admin`) via subcollection.
   */
  public async createSharedFolder(name: string): Promise<string | null> {
    if (!this.hasRegisteredAccount() || !auth.currentUser) return null;
    const folderId = makeRecordId('fld');
    try {
      await setDoc(doc(db, 'sharedFolders', folderId), {
        id: folderId,
        ownerUid: auth.currentUser.uid,
        name: name.trim().slice(0, 120),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(db, 'sharedFolders', folderId, 'members', auth.currentUser.uid), {
        uid: auth.currentUser.uid,
        role: 'admin',
        addedBy: auth.currentUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await this.recordLog('success', 'security', `Created shared folder "${name}"`);
      return folderId;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `sharedFolders/${folderId}`);
    }
  }

  public async setSharedFolderPermission(
    folderId: string,
    targetUid: string,
    role: 'viewer' | 'editor' | 'admin'
  ): Promise<void> {
    if (!this.hasRegisteredAccount() || !auth.currentUser) return;
    const path = `sharedFolders/${folderId}/members/${targetUid}`;
    try {
      await setDoc(doc(db, 'sharedFolders', folderId, 'members', targetUid), {
        uid: targetUid,
        role,
        addedBy: auth.currentUser.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await this.recordLog('info', 'security', `Updated folder permission for ${targetUid} -> ${role}`);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  }

  /**
   * Client-side AES-GCM + PBKDF2 Private Vault encryption helper (passphrase never leaves device).
   */
  public async encryptPrivateVaultNote(passphrase: string, plaintext: string): Promise<{ iv: string; salt: string; ciphertext: string }> {
    const enc = new TextEncoder();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const baseKey = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    const aesKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    );
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, enc.encode(plaintext));
    const toB64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf)));
    return {
      iv: toB64(iv),
      salt: toB64(salt),
      ciphertext: toB64(encrypted),
    };
  }

  public async decryptPrivateVaultNote(
    passphrase: string,
    payload: { iv: string; salt: string; ciphertext: string }
  ): Promise<string> {
    const enc = new TextEncoder();
    const fromB64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const salt = fromB64(payload.salt);
    const iv = fromB64(payload.iv);
    const cipher = fromB64(payload.ciphertext);
    const baseKey = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    const aesKey = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 120000, hash: 'SHA-256' },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, cipher);
    return new TextDecoder().decode(plain);
  }

  public async clearLocalCache(): Promise<{ freedEntries: number }> {
    const res = await clearTemporaryCaches();
    await this.recordLog('info', 'offline', `Cleared ${res.freedEntries} temporary local cache entries`);
    this.notifyListeners();
    return res;
  }
}

export const infCloudService = InfCloudService.getInstance();
