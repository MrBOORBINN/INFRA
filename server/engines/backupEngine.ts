import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { infraEventBus } from '../core/eventBus';
import { BackupRecordEntity, workspaceDb } from '../core/workspaceSchema';
import {
  extractWorkspaceZipArchive,
  listWorkspaceFiles,
  resolveSafeWorkspacePath,
} from '../executionEngine';

const BACKUPS_ROOT = path.join(process.cwd(), 'data', 'backups');
if (!fs.existsSync(BACKUPS_ROOT)) {
  fs.mkdirSync(BACKUPS_ROOT, { recursive: true });
}

function sanitizeSeg(raw: string): string {
  return (raw || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'default';
}

export async function createWorkspaceBackup(params: {
  uid: string;
  workspaceId?: string;
}): Promise<BackupRecordEntity> {
  const workspaceId = params.workspaceId || 'default';
  const files = listWorkspaceFiles(params.uid, workspaceId).filter((f) => !f.isDirectory);
  const zip = new JSZip();
  let fileCount = 0;

  for (const entry of files.slice(0, 400)) {
    if (entry.size > 4 * 1024 * 1024) continue;
    try {
      const full = resolveSafeWorkspacePath(params.uid, workspaceId, entry.path);
      zip.file(entry.path, fs.readFileSync(full));
      fileCount += 1;
    } catch {}
  }

  // Include persisted workspace metadata snapshot for disaster recovery
  const memories = workspaceDb.listByWorkspace(workspaceDb.memoryRecords, params.uid, workspaceId, 500);
  zip.file('__infra_backup_manifest.json', JSON.stringify({
    uid: params.uid,
    workspaceId,
    backedUpAt: new Date().toISOString(),
    fileCount,
    memoryCount: memories.length,
  }, null, 2));

  const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

  const backupId = `bkp_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const userDir = path.join(BACKUPS_ROOT, sanitizeSeg(params.uid));
  fs.mkdirSync(userDir, { recursive: true });
  const archivePath = path.join(userDir, `${backupId}.zip`);
  const tmpPath = `${archivePath}.tmp-${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmpPath, buf);
  fs.renameSync(tmpPath, archivePath);

  const record: BackupRecordEntity = {
    id: backupId,
    uid: params.uid,
    workspaceId,
    archivePath,
    sha256,
    sizeBytes: buf.length,
    fileCount,
    verified: true,
    createdAt: new Date().toISOString(),
  };

  workspaceDb.backups.set(backupId, record);
  await infraEventBus.publish({
    domain: 'backup.dr',
    eventType: 'backup.created',
    uid: params.uid,
    workspaceId,
    payload: { backupId, sha256, sizeBytes: buf.length, fileCount },
  });

  return record;
}

export function verifyWorkspaceBackup(uid: string, backupId: string): {
  valid: boolean;
  reason?: string;
  record?: BackupRecordEntity;
} {
  const rec = workspaceDb.backups.get(backupId);
  if (!rec || rec.uid !== uid) {
    return { valid: false, reason: 'Backup record not found.' };
  }
  if (!fs.existsSync(rec.archivePath)) {
    return { valid: false, reason: 'Backup archive file missing on disk.', record: rec };
  }
  const actualHash = crypto.createHash('sha256').update(fs.readFileSync(rec.archivePath)).digest('hex');
  if (actualHash !== rec.sha256) {
    return { valid: false, reason: 'SHA-256 integrity mismatch detected.', record: rec };
  }
  return { valid: true, record: rec };
}

export async function restoreWorkspaceBackup(params: {
  uid: string;
  backupId: string;
  targetWorkspaceId?: string;
}): Promise<{
  ok: boolean;
  restoredFiles: string[];
  error?: string;
}> {
  const verified = verifyWorkspaceBackup(params.uid, params.backupId);
  if (!verified.valid || !verified.record) {
    return { ok: false, restoredFiles: [], error: verified.reason || 'Backup verification failed.' };
  }

  const targetWs = params.targetWorkspaceId || verified.record.workspaceId;
  const base64Zip = fs.readFileSync(verified.record.archivePath).toString('base64');
  const extracted = await extractWorkspaceZipArchive(params.uid, targetWs, base64Zip);

  await infraEventBus.publish({
    domain: 'backup.dr',
    eventType: 'backup.restored',
    uid: params.uid,
    workspaceId: targetWs,
    payload: { backupId: params.backupId, restoredCount: extracted.importedFiles.length },
  });

  return {
    ok: true,
    restoredFiles: extracted.importedFiles.filter((f) => f !== '__infra_backup_manifest.json'),
  };
}

export function pruneBackupsForUser(uid: string, retainLatest = 10): { deletedCount: number } {
  const all = workspaceDb
    .listByUser(workspaceDb.backups, uid, 200)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  let deletedCount = 0;
  for (const old of all.slice(Math.max(1, retainLatest))) {
    try {
      if (fs.existsSync(old.archivePath)) fs.unlinkSync(old.archivePath);
    } catch {}
    workspaceDb.backups.delete(old.id);
    deletedCount += 1;
  }
  return { deletedCount };
}
