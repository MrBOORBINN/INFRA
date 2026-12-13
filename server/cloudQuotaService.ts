import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const BYTES_PER_MB = 1_000_000; // Decimal SI MB: 350 MB === 350,000,000 bytes
export const MALIK_CLOUD_QUOTA_BYTES = 350 * BYTES_PER_MB; // Strictly 350 MB per registered user
const RESERVATION_TTL_MS = 15 * 60 * 1000; // 15 minutes max active reservation

export function formatStorageMb(bytes: number): string {
  const safe = Math.max(0, Number(bytes) || 0);
  return (safe / BYTES_PER_MB).toFixed(2);
}

export interface CloudReservation {
  reservationId: string;
  fileId: string;
  uid: string;
  bytes: number;
  name?: string;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface CommittedCloudFileRecord {
  fileId: string;
  size: number;
  sha256?: string;
  storagePath?: string;
  name?: string;
  mimeType?: string;
  committedAtMs: number;
}

interface UserCloudQuotaLedger {
  uid: string;
  quotaBytes: number;
  files: Record<string, CommittedCloudFileRecord>;
  reservations: Record<string, CloudReservation>;
  updatedAtMs: number;
}

export interface CloudQuotaStatus {
  uid: string;
  quotaBytes: number;
  usedBytes: number;
  reservedBytes: number;
  availableBytes: number;
  fileCount: number;
  percentUsed: number;
  almostFull: boolean;
  isFull: boolean;
  updatedAtMs: number;
}

const DATA_DIR = path.join(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}
const QUOTA_STORE_FILE = path.join(DATA_DIR, 'cloud_quotas.json');

const ledgers = new Map<string, UserCloudQuotaLedger>();
const uidLocks = new Map<string, Promise<void>>();

async function withUidLock<T>(uid: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = uidLocks.get(uid) || Promise.resolve();
  let releaseNext!: () => void;
  const next = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  uidLocks.set(uid, prev.then(() => next));
  await prev;
  try {
    return await fn();
  } finally {
    releaseNext();
    if (uidLocks.get(uid) === next) {
      uidLocks.delete(uid);
    }
  }
}

function loadLedgers() {
  try {
    if (!fs.existsSync(QUOTA_STORE_FILE)) return;
    const raw = fs.readFileSync(QUOTA_STORE_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;
    for (const [uid, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Partial<UserCloudQuotaLedger>;
      ledgers.set(uid, {
        uid,
        quotaBytes: MALIK_CLOUD_QUOTA_BYTES,
        files: e.files && typeof e.files === 'object' ? { ...e.files } : {},
        reservations: e.reservations && typeof e.reservations === 'object' ? { ...e.reservations } : {},
        updatedAtMs: typeof e.updatedAtMs === 'number' ? e.updatedAtMs : Date.now(),
      });
    }
  } catch (err) {
    console.warn('[CloudQuotaService] Failed loading persisted quota store:', err);
  }
}
loadLedgers();

function persistLedgers() {
  try {
    const out: Record<string, UserCloudQuotaLedger> = {};
    for (const [uid, ledger] of ledgers.entries()) {
      out[uid] = ledger;
    }
    const tmpPath = `${QUOTA_STORE_FILE}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpPath, JSON.stringify(out, null, 2), 'utf-8');
    fs.renameSync(tmpPath, QUOTA_STORE_FILE);
  } catch (err) {
    console.warn('[CloudQuotaService] Failed persisting quota store:', err);
  }
}

function getOrCreateLedger(uid: string): UserCloudQuotaLedger {
  const cleanUid = (uid || '').trim();
  if (!cleanUid) {
    throw new Error('Valid user UID is required for cloud quota accounting.');
  }
  let ledger = ledgers.get(cleanUid);
  if (!ledger) {
    ledger = {
      uid: cleanUid,
      quotaBytes: MALIK_CLOUD_QUOTA_BYTES,
      files: {},
      reservations: {},
      updatedAtMs: Date.now(),
    };
    ledgers.set(cleanUid, ledger);
  }
  return ledger;
}

function pruneExpiredReservations(ledger: UserCloudQuotaLedger, now = Date.now()): boolean {
  let changed = false;
  for (const [resId, res] of Object.entries(ledger.reservations)) {
    if (!res || res.expiresAtMs <= now) {
      delete ledger.reservations[resId];
      changed = true;
    }
  }
  return changed;
}

function computeStatus(ledger: UserCloudQuotaLedger): CloudQuotaStatus {
  const fileValues = Object.values(ledger.files);
  const usedBytes = fileValues.reduce((sum, f) => sum + Math.max(0, Number(f.size) || 0), 0);
  const reservedBytes = Object.values(ledger.reservations).reduce(
    (sum, r) => sum + Math.max(0, Number(r.bytes) || 0),
    0
  );
  const availableBytes = Math.max(0, ledger.quotaBytes - usedBytes - reservedBytes);
  const percentUsed = Number(Math.min(100, ((usedBytes + reservedBytes) / ledger.quotaBytes) * 100).toFixed(2));
  return {
    uid: ledger.uid,
    quotaBytes: ledger.quotaBytes,
    usedBytes,
    reservedBytes,
    availableBytes,
    fileCount: fileValues.length,
    percentUsed,
    almostFull: percentUsed >= 85 && percentUsed < 100,
    isFull: availableBytes <= 0 || percentUsed >= 100,
    updatedAtMs: ledger.updatedAtMs,
  };
}

export async function getCloudQuotaStatus(uid: string): Promise<CloudQuotaStatus> {
  return withUidLock(uid, () => {
    const ledger = getOrCreateLedger(uid);
    if (pruneExpiredReservations(ledger)) {
      ledger.updatedAtMs = Date.now();
      persistLedgers();
    }
    return computeStatus(ledger);
  });
}

export async function reserveCloudStorage(
  uid: string,
  fileId: string,
  requestedBytes: number,
  name?: string
): Promise<
  | { ok: true; reservation: CloudReservation; quota: CloudQuotaStatus }
  | { ok: false; code: 'INVALID_BYTES' | 'QUOTA_EXCEEDED'; message: string; quota: CloudQuotaStatus }
> {
  return withUidLock(uid, () => {
    const cleanFileId = String(fileId || '').trim().slice(0, 128);
    const bytes = Math.floor(Number(requestedBytes));
    const ledger = getOrCreateLedger(uid);
    const now = Date.now();
    const pruned = pruneExpiredReservations(ledger, now);

    if (!cleanFileId || !Number.isFinite(bytes) || bytes < 0) {
      if (pruned) persistLedgers();
      return {
        ok: false,
        code: 'INVALID_BYTES',
        message: 'Invalid file ID or file size for cloud storage reservation.',
        quota: computeStatus(ledger),
      };
    }

    for (const [existingResId, existingRes] of Object.entries(ledger.reservations)) {
      if (existingRes.fileId === cleanFileId) {
        delete ledger.reservations[existingResId];
      }
    }

    const existingCommittedBytes = ledger.files[cleanFileId]?.size || 0;
    const statusBefore = computeStatus(ledger);
    const projectedUsed = statusBefore.usedBytes - existingCommittedBytes + statusBefore.reservedBytes + bytes;

    if (projectedUsed > ledger.quotaBytes) {
      if (pruned) persistLedgers();
      const availMb = formatStorageMb(statusBefore.availableBytes);
      const reqMb = formatStorageMb(bytes);
      return {
        ok: false,
        code: 'QUOTA_EXCEEDED',
        message: `Private Cloud 350 MB quota exceeded: need ${reqMb} MB, only ${availMb} MB available. Delete unused files to free space.`,
        quota: statusBefore,
      };
    }

    const reservationId = `res_${now.toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
    const reservation: CloudReservation = {
      reservationId,
      fileId: cleanFileId,
      uid: ledger.uid,
      bytes,
      name: name ? String(name).slice(0, 256) : undefined,
      createdAtMs: now,
      expiresAtMs: now + RESERVATION_TTL_MS,
    };

    ledger.reservations[reservationId] = reservation;
    ledger.updatedAtMs = now;
    persistLedgers();

    return {
      ok: true,
      reservation,
      quota: computeStatus(ledger),
    };
  });
}

export async function commitCloudStorage(
  uid: string,
  params: {
    reservationId?: string;
    fileId: string;
    size: number;
    sha256?: string;
    storagePath?: string;
    name?: string;
    mimeType?: string;
  }
): Promise<
  | { ok: true; record: CommittedCloudFileRecord; quota: CloudQuotaStatus }
  | { ok: false; code: 'INVALID_BYTES' | 'QUOTA_EXCEEDED'; message: string; quota: CloudQuotaStatus }
> {
  return withUidLock(uid, () => {
    const cleanFileId = String(params.fileId || '').trim().slice(0, 128);
    const actualSize = Math.floor(Number(params.size));
    const ledger = getOrCreateLedger(uid);
    const now = Date.now();
    pruneExpiredReservations(ledger, now);

    if (!cleanFileId || !Number.isFinite(actualSize) || actualSize < 0) {
      persistLedgers();
      return {
        ok: false,
        code: 'INVALID_BYTES',
        message: 'Invalid fileId or actual byte size during commit.',
        quota: computeStatus(ledger),
      };
    }

    if (params.reservationId && ledger.reservations[params.reservationId]) {
      delete ledger.reservations[params.reservationId];
    } else {
      for (const [resId, res] of Object.entries(ledger.reservations)) {
        if (res.fileId === cleanFileId) {
          delete ledger.reservations[resId];
        }
      }
    }

    const existingCommittedBytes = ledger.files[cleanFileId]?.size || 0;
    const statusWithoutFile = computeStatus(ledger);
    const projectedUsed = statusWithoutFile.usedBytes - existingCommittedBytes + statusWithoutFile.reservedBytes + actualSize;

    if (projectedUsed > ledger.quotaBytes) {
      ledger.updatedAtMs = now;
      persistLedgers();
      return {
        ok: false,
        code: 'QUOTA_EXCEEDED',
        message: 'Uploaded file exceeds your 350 MB Private Cloud storage limit.',
        quota: computeStatus(ledger),
      };
    }

    const record: CommittedCloudFileRecord = {
      fileId: cleanFileId,
      size: actualSize,
      sha256: params.sha256 ? String(params.sha256).slice(0, 128) : undefined,
      storagePath: params.storagePath ? String(params.storagePath).slice(0, 512) : undefined,
      name: params.name ? String(params.name).slice(0, 256) : undefined,
      mimeType: params.mimeType ? String(params.mimeType).slice(0, 128) : undefined,
      committedAtMs: now,
    };
    ledger.files[cleanFileId] = record;
    ledger.updatedAtMs = now;
    persistLedgers();

    return {
      ok: true,
      record,
      quota: computeStatus(ledger),
    };
  });
}

export async function releaseCloudStorage(
  uid: string,
  params: { reservationId?: string; fileId?: string }
): Promise<{ released: boolean; quota: CloudQuotaStatus }> {
  return withUidLock(uid, () => {
    const ledger = getOrCreateLedger(uid);
    const now = Date.now();
    pruneExpiredReservations(ledger, now);

    let released = false;
    if (params.reservationId && ledger.reservations[params.reservationId]) {
      delete ledger.reservations[params.reservationId];
      released = true;
    }

    const cleanFileId = typeof params.fileId === 'string' ? params.fileId.trim() : '';
    if (cleanFileId) {
      for (const [resId, res] of Object.entries(ledger.reservations)) {
        if (res.fileId === cleanFileId) {
          delete ledger.reservations[resId];
          released = true;
        }
      }
      if (ledger.files[cleanFileId]) {
        delete ledger.files[cleanFileId];
        released = true;
      }
    }

    ledger.updatedAtMs = now;
    persistLedgers();
    return {
      released,
      quota: computeStatus(ledger),
    };
  });
}

export async function reconcileCloudStorage(
  uid: string,
  activeFiles: Array<{ id: string; size: number; sha256?: string; storagePath?: string; name?: string; mimeType?: string }>
): Promise<CloudQuotaStatus> {
  return withUidLock(uid, () => {
    const ledger = getOrCreateLedger(uid);
    const now = Date.now();
    pruneExpiredReservations(ledger, now);

    const nextFiles: Record<string, CommittedCloudFileRecord> = {};
    for (const f of activeFiles.slice(0, 1000)) {
      const id = String(f?.id || '').trim().slice(0, 128);
      const size = Math.floor(Number(f?.size));
      if (!id || !Number.isFinite(size) || size < 0) continue;
      nextFiles[id] = {
        fileId: id,
        size,
        sha256: typeof f.sha256 === 'string' ? f.sha256.slice(0, 128) : undefined,
        storagePath: typeof f.storagePath === 'string' ? f.storagePath.slice(0, 512) : undefined,
        name: typeof f.name === 'string' ? f.name.slice(0, 256) : undefined,
        mimeType: typeof f.mimeType === 'string' ? f.mimeType.slice(0, 128) : undefined,
        committedAtMs: ledger.files[id]?.committedAtMs || now,
      };
    }

    ledger.files = nextFiles;
    ledger.updatedAtMs = now;
    persistLedgers();
    return computeStatus(ledger);
  });
}

export async function deleteUserCloudQuota(uid: string): Promise<void> {
  return withUidLock(uid, () => {
    const cleanUid = (uid || '').trim();
    if (!cleanUid) return;
    ledgers.delete(cleanUid);
    persistLedgers();
  });
}
