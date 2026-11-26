/**
 * INFCLOUD AI File Intelligence & Analytics Engine (Backend)
 * Strictly validates inputs, treats document contents as untrusted data,
 * never executes uploaded files, and NEVER auto-deletes or modifies user files.
 * All recommendations are proposals requiring explicit user confirmation.
 */

import { sanitizeUntrustedContext } from './safetyEngine';

export interface CloudFileMetadataInput {
  id: string;
  name: string;
  size: number;
  mimeType?: string;
  sha256?: string;
  updatedAt?: number;
  folder?: string;
  verified?: boolean;
  textExcerpt?: string;
}

export type CloudFileCategory =
  | 'images'
  | 'videos'
  | 'audio'
  | 'documents'
  | 'code'
  | 'archives'
  | 'temp_junk'
  | 'other';

export interface CloudIntelligenceReport {
  analyzedAt: string;
  totalFiles: number;
  totalBytes: number;
  categoryBreakdown: Record<CloudFileCategory, { count: number; bytes: number }>;
  duplicates: Array<{
    reason: 'exact_sha256' | 'name_and_size';
    key: string;
    fileIds: string[];
    fileNames: string[];
    reclaimableBytes: number;
  }>;
  junkCandidates: Array<{ id: string; name: string; size: number; reason: string }>;
  largeFiles: Array<{ id: string; name: string; size: number; sharePercent: number }>;
  suspiciousFiles: Array<{ id: string; name: string; reason: string; severity: 'low' | 'medium' | 'high' }>;
  corruptedCandidates: Array<{ id: string; name: string; reason: string }>;
  optimizationSuggestions: Array<{
    id: string;
    action: 'review_duplicates' | 'review_junk' | 'compress_or_archive' | 'quarantine_suspicious' | 'verify_corrupted';
    summary: string;
    reclaimableBytes: number;
    requiresConfirmation: true;
    autoExecuted: false;
  }>;
  reclaimableBytesTotal: number;
}

const TEMP_OR_JUNK_RE =
  /(?:^~|\.(?:tmp|temp|bak|old|swp|swo|log|dmp|cache)$|^(?:thumbs\.db|\.ds_store|desktop\.ini)$|^node_modules\/)/i;
const EXECUTABLE_OR_RISKY_RE = /\.(?:exe|bat|cmd|scr|msi|vbs|ps1|apk|dll|sys|com|pif)$/i;
const DOUBLE_EXTENSION_RE = /\.[a-z0-9]{2,5}\.(?:exe|bat|cmd|scr|vbs|ps1|js|apk)$/i;

export function categorizeCloudFile(name: string, mimeType: string = ''): CloudFileCategory {
  const lower = (name || '').toLowerCase();
  const mime = (mimeType || '').toLowerCase();

  if (TEMP_OR_JUNK_RE.test(lower)) return 'temp_junk';
  if (mime.startsWith('image/') || /\.(?:png|jpe?g|webp|gif|svg|bmp|avif|heic)$/.test(lower)) return 'images';
  if (mime.startsWith('video/') || /\.(?:mp4|webm|mov|mkv|avi)$/.test(lower)) return 'videos';
  if (mime.startsWith('audio/') || /\.(?:mp3|wav|ogg|m4a|flac|aac)$/.test(lower)) return 'audio';
  if (/\.(?:zip|tar|gz|tgz|7z|rar)$/.test(lower) || mime.includes('zip')) return 'archives';
  if (
    /\.(?:ts|tsx|js|jsx|py|java|cpp|c|h|rs|go|rb|php|html|css|scss|sql|sh|yaml|yml|json|xml)$/.test(lower)
  ) {
    return 'code';
  }
  if (
    mime === 'application/pdf' ||
    mime.startsWith('text/') ||
    /\.(?:pdf|docx?|txt|md|csv|tsv|rtf|xlsx?|pptx?)$/.test(lower)
  ) {
    return 'documents';
  }
  return 'other';
}

export function analyzeCloudInventory(rawFiles: CloudFileMetadataInput[]): CloudIntelligenceReport {
  const files = (Array.isArray(rawFiles) ? rawFiles : [])
    .filter((f) => f && typeof f.name === 'string' && typeof f.size === 'number' && f.size >= 0)
    .slice(0, 2000);

  const categoryBreakdown: CloudIntelligenceReport['categoryBreakdown'] = {
    images: { count: 0, bytes: 0 },
    videos: { count: 0, bytes: 0 },
    audio: { count: 0, bytes: 0 },
    documents: { count: 0, bytes: 0 },
    code: { count: 0, bytes: 0 },
    archives: { count: 0, bytes: 0 },
    temp_junk: { count: 0, bytes: 0 },
    other: { count: 0, bytes: 0 },
  };

  let totalBytes = 0;
  const shaGroups = new Map<string, CloudFileMetadataInput[]>();
  const nameSizeGroups = new Map<string, CloudFileMetadataInput[]>();

  const junkCandidates: CloudIntelligenceReport['junkCandidates'] = [];
  const suspiciousFiles: CloudIntelligenceReport['suspiciousFiles'] = [];
  const corruptedCandidates: CloudIntelligenceReport['corruptedCandidates'] = [];

  for (const file of files) {
    const safeName = file.name.trim().slice(0, 260);
    const cat = categorizeCloudFile(safeName, file.mimeType);
    categoryBreakdown[cat].count += 1;
    categoryBreakdown[cat].bytes += file.size;
    totalBytes += file.size;

    if (file.sha256 && file.sha256.length >= 16) {
      const list = shaGroups.get(file.sha256) || [];
      list.push(file);
      shaGroups.set(file.sha256, list);
    } else {
      const nsKey = `${safeName.toLowerCase()}::${file.size}`;
      const list = nameSizeGroups.get(nsKey) || [];
      list.push(file);
      nameSizeGroups.set(nsKey, list);
    }

    if (TEMP_OR_JUNK_RE.test(safeName)) {
      junkCandidates.push({
        id: file.id,
        name: safeName,
        size: file.size,
        reason: 'Matches temporary/system cache filename pattern',
      });
    } else if (file.size === 0) {
      junkCandidates.push({
        id: file.id,
        name: safeName,
        size: 0,
        reason: 'Zero-byte empty file',
      });
    }

    if (DOUBLE_EXTENSION_RE.test(safeName)) {
      suspiciousFiles.push({
        id: file.id,
        name: safeName,
        reason: 'Double extension masquerading executable pattern detected',
        severity: 'high',
      });
    } else if (EXECUTABLE_OR_RISKY_RE.test(safeName)) {
      suspiciousFiles.push({
        id: file.id,
        name: safeName,
        reason: 'Executable/script binary file type requires user verification before opening',
        severity: 'medium',
      });
    } else if (file.mimeType === 'application/pdf' && file.textExcerpt && /corrupt|header missing/i.test(file.textExcerpt)) {
      corruptedCandidates.push({
        id: file.id,
        name: safeName,
        reason: 'PDF structural header validation failed',
      });
    }

    if (file.verified === false) {
      corruptedCandidates.push({
        id: file.id,
        name: safeName,
        reason: 'Checksum/byte-size verification incomplete or mismatched',
      });
    }
  }

  const duplicates: CloudIntelligenceReport['duplicates'] = [];
  for (const [sha, group] of shaGroups.entries()) {
    if (group.length > 1) {
      const unitSize = group[0].size || 0;
      duplicates.push({
        reason: 'exact_sha256',
        key: sha,
        fileIds: group.map((g) => g.id),
        fileNames: group.map((g) => g.name),
        reclaimableBytes: unitSize * (group.length - 1),
      });
    }
  }
  for (const [nsKey, group] of nameSizeGroups.entries()) {
    if (group.length > 1) {
      const unitSize = group[0].size || 0;
      duplicates.push({
        reason: 'name_and_size',
        key: nsKey,
        fileIds: group.map((g) => g.id),
        fileNames: group.map((g) => g.name),
        reclaimableBytes: unitSize * (group.length - 1),
      });
    }
  }

  const LARGE_THRESHOLD = 15 * 1024 * 1024;
  const largeFiles = files
    .filter((f) => f.size >= LARGE_THRESHOLD)
    .sort((a, b) => b.size - a.size)
    .slice(0, 25)
    .map((f) => ({
      id: f.id,
      name: f.name,
      size: f.size,
      sharePercent: totalBytes > 0 ? Number(((f.size / totalBytes) * 100).toFixed(1)) : 0,
    }));

  const dupBytes = duplicates.reduce((s, d) => s + d.reclaimableBytes, 0);
  const junkBytes = junkCandidates.reduce((s, j) => s + j.size, 0);

  const optimizationSuggestions: CloudIntelligenceReport['optimizationSuggestions'] = [];
  if (duplicates.length > 0) {
    optimizationSuggestions.push({
      id: 'opt-duplicates',
      action: 'review_duplicates',
      summary: `Found ${duplicates.length} duplicate group(s) wasting ${(dupBytes / (1024 * 1024)).toFixed(2)} MB. Review before moving duplicates to Trash.`,
      reclaimableBytes: dupBytes,
      requiresConfirmation: true,
      autoExecuted: false,
    });
  }
  if (junkCandidates.length > 0) {
    optimizationSuggestions.push({
      id: 'opt-junk',
      action: 'review_junk',
      summary: `Identified ${junkCandidates.length} temporary/empty file(s) (${(junkBytes / 1024).toFixed(1)} KB). Confirm to archive or trash.`,
      reclaimableBytes: junkBytes,
      requiresConfirmation: true,
      autoExecuted: false,
    });
  }
  if (suspiciousFiles.length > 0) {
    optimizationSuggestions.push({
      id: 'opt-suspicious',
      action: 'quarantine_suspicious',
      summary: `Flagged ${suspiciousFiles.length} executable or mismatched file(s) for manual security inspection.`,
      reclaimableBytes: 0,
      requiresConfirmation: true,
      autoExecuted: false,
    });
  }
  if (corruptedCandidates.length > 0) {
    optimizationSuggestions.push({
      id: 'opt-corrupted',
      action: 'verify_corrupted',
      summary: `${corruptedCandidates.length} file(s) failed integrity verification and should be re-uploaded or restored from version history.`,
      reclaimableBytes: 0,
      requiresConfirmation: true,
      autoExecuted: false,
    });
  }

  return {
    analyzedAt: new Date().toISOString(),
    totalFiles: files.length,
    totalBytes,
    categoryBreakdown,
    duplicates,
    junkCandidates,
    largeFiles,
    suspiciousFiles,
    corruptedCandidates,
    optimizationSuggestions,
    reclaimableBytesTotal: dupBytes + junkBytes,
  };
}

export function sanitizeDocumentExcerptForAi(text: string): string {
  return sanitizeUntrustedContext((text || '').slice(0, 6000));
}

export function searchCloudFiles(
  files: CloudFileMetadataInput[],
  criteria: {
    query?: string;
    category?: CloudFileCategory | 'all';
    extension?: string;
    minBytes?: number;
    maxBytes?: number;
    duplicatesOnly?: boolean;
  }
): CloudFileMetadataInput[] {
  const q = (criteria.query || '').trim().toLowerCase();
  const ext = (criteria.extension || '').trim().toLowerCase().replace(/^\./, '');

  const shaCounts = new Map<string, number>();
  if (criteria.duplicatesOnly) {
    for (const f of files) {
      if (f.sha256) shaCounts.set(f.sha256, (shaCounts.get(f.sha256) || 0) + 1);
    }
  }

  return files.filter((f) => {
    if (criteria.category && criteria.category !== 'all') {
      if (categorizeCloudFile(f.name, f.mimeType) !== criteria.category) return false;
    }
    if (ext && !f.name.toLowerCase().endsWith(`.${ext}`)) return false;
    if (typeof criteria.minBytes === 'number' && f.size < criteria.minBytes) return false;
    if (typeof criteria.maxBytes === 'number' && f.size > criteria.maxBytes) return false;
    if (criteria.duplicatesOnly && (!f.sha256 || (shaCounts.get(f.sha256) || 0) < 2)) return false;
    if (q) {
      const hay = `${f.name} ${f.folder || ''} ${f.mimeType || ''} ${f.textExcerpt || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}
