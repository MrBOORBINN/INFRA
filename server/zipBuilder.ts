import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import JSZip from 'jszip';
import { evaluateInputSafety } from './safetyEngine';
import { resolveDataDir, resolveDataFile } from './runtimePaths';

export interface ZipInputFile {
  path: string;
  content: string | Buffer;
}

export interface ZipExportMetadata {
  exportId: string;
  uid: string;
  projectName: string;
  fileName: string;
  sha256: string;
  fileCount: number;
  totalBytes: number;
  filesSummary: Array<{ path: string; bytes: number }>;
  createdAt: string;
}

const DATA_DIR = resolveDataDir();
const EXPORTS_DIR = resolveDataDir('exports');
const EXPORT_INDEX_FILE = resolveDataFile('zip_exports_index.json');

const exportIndex = new Map<string, ZipExportMetadata>();

function loadExportIndex() {
  try {
    if (fs.existsSync(EXPORT_INDEX_FILE)) {
      const raw = fs.readFileSync(EXPORT_INDEX_FILE, 'utf-8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [k, v] of Object.entries(parsed)) {
          exportIndex.set(k, v as ZipExportMetadata);
        }
      }
    }
  } catch (err) {
    console.warn('[ZipBuilder] Failed loading export index:', err);
  }
}
loadExportIndex();

function saveExportIndex() {
  try {
    const obj: Record<string, ZipExportMetadata> = {};
    for (const [k, v] of exportIndex.entries()) {
      obj[k] = v;
    }
    fs.writeFileSync(EXPORT_INDEX_FILE, JSON.stringify(obj, null, 2), 'utf-8');
  } catch (err) {
    console.warn('[ZipBuilder] Failed saving export index:', err);
  }
}

export function sanitizeZipEntryPath(rawPath: string): string {
  if (!rawPath || typeof rawPath !== 'string') {
    throw new Error('Archive entry path must be a non-empty string.');
  }
  if (rawPath.includes('\0')) {
    throw new Error('Invalid null byte detected in file path.');
  }
  const normalized = path.posix.normalize(rawPath.replace(/\\/g, '/')).replace(/^\/+/, '');
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.includes('/../')) {
    throw new Error(`Path traversal rejected for entry "${rawPath}".`);
  }
  return normalized;
}

export function isSecretArchivePath(relPath: string): boolean {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();
  const base = path.posix.basename(clean);
  if (
    clean.startsWith('.git/') ||
    clean === '.git' ||
    clean.startsWith('node_modules/') ||
    clean.startsWith('__macosx/')
  ) {
    return true;
  }
  if (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) {
    return true;
  }
  if (
    /\.(?:pem|key|p12|pfx|keystore|jks)$/i.test(base) ||
    /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?$/i.test(base) ||
    /(?:service-?account|firebase-?adminsdk|credentials?).*\.json$/i.test(base)
  ) {
    return true;
  }
  return false;
}

export async function buildValidatedZipArchive(params: {
  uid: string;
  projectName: string;
  files: ZipInputFile[];
  isTeen: boolean;
}): Promise<{ metadata: ZipExportMetadata; buffer: Buffer }> {
  const { uid, projectName, files, isTeen } = params;

  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('At least one file is required to build a ZIP archive.');
  }
  if (files.length > 400) {
    throw new Error('ZIP export supports up to 400 files per archive.');
  }

  const zip = new JSZip();
  const expectedEntries = new Map<string, number>();
  const filesSummary: Array<{ path: string; bytes: number }> = [];
  let totalBytes = 0;

  for (const file of files) {
    const cleanPath = sanitizeZipEntryPath(file.path);
    if (isSecretArchivePath(cleanPath)) {
      continue;
    }

    const isBuf = Buffer.isBuffer(file.content);
    const payloadData: string | Buffer = isBuf
      ? (file.content as Buffer)
      : typeof file.content === 'string'
      ? file.content
      : String(file.content ?? '');

    if (!isBuf) {
      const safety = evaluateInputSafety((payloadData as string).slice(0, 8000), {
        isTeen,
        uid,
        source: 'zip',
      });
      if (!safety.allowed) {
        throw new Error(safety.refusalMessage || `Safety check rejected archive entry "${cleanPath}".`);
      }
    }

    const byteLen = isBuf
      ? (payloadData as Buffer).byteLength
      : Buffer.byteLength(payloadData as string, 'utf-8');
    totalBytes += byteLen;
    if (totalBytes > 35 * 1024 * 1024) {
      throw new Error('Total archive source size exceeds 35 MB limit.');
    }

    zip.file(cleanPath, payloadData);
    expectedEntries.set(cleanPath, byteLen);
    filesSummary.push({ path: cleanPath, bytes: byteLen });
  }

  if (filesSummary.length === 0) {
    throw new Error('No eligible non-secret files remain to package in ZIP archive.');
  }

  const buffer = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  // Immediate round-trip integrity check
  const verifiedZip = await JSZip.loadAsync(buffer);
  for (const [entryPath, expectedByteLen] of expectedEntries.entries()) {
    const zipObj = verifiedZip.file(entryPath);
    if (!zipObj) {
      throw new Error(`ZIP integrity check failed: missing entry "${entryPath}".`);
    }
    const unpacked = await zipObj.async('nodebuffer');
    if (unpacked.byteLength !== expectedByteLen) {
      throw new Error(`ZIP integrity check failed: byte mismatch on "${entryPath}".`);
    }
  }

  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  const exportId = `zip_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const safeBaseName =
    (projectName || 'infra-project')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'infra-project';

  const fileName = `${safeBaseName}.zip`;
  const zipDiskPath = path.join(EXPORTS_DIR, `${exportId}.zip`);
  fs.writeFileSync(zipDiskPath, buffer);

  const metadata: ZipExportMetadata = {
    exportId,
    uid,
    projectName: projectName || 'INFRA Project',
    fileName,
    sha256,
    fileCount: filesSummary.length,
    totalBytes,
    filesSummary,
    createdAt: new Date().toISOString(),
  };

  exportIndex.set(exportId, metadata);
  saveExportIndex();

  return { metadata, buffer };
}

export function getZipExportForUser(exportId: string, uid: string): { metadata: ZipExportMetadata; filePath: string } | null {
  const safeId = (exportId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const meta = exportIndex.get(safeId);
  if (!meta || meta.uid !== uid) {
    return null;
  }
  const filePath = path.join(EXPORTS_DIR, `${safeId}.zip`);
  if (!fs.existsSync(filePath)) {
    return null;
  }
  return { metadata: meta, filePath };
}

export function deleteUserZipExports(uid: string): void {
  let changed = false;
  for (const [id, meta] of exportIndex.entries()) {
    if (meta.uid === uid) {
      const filePath = path.join(EXPORTS_DIR, `${id}.zip`);
      try {
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch {}
      exportIndex.delete(id);
      changed = true;
    }
  }
  if (changed) saveExportIndex();
}
