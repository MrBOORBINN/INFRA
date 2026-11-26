/**
 * INFCLOUD Real Media, Document, & Archive Preview Engine
 * Handles image dimensions/zoom metadata, lazy video/audio metadata loading without eager
 * full large-file buffering, PDF header verification, DOCX inspection, and ZIP tree parsing.
 */

import JSZip from 'jszip';
import mammoth from 'mammoth';
import { CachedPreviewEntry, IDB_STORES, idbGet, idbPut } from './offlineDb';

export type SupportedMediaKind = 'image' | 'video' | 'audio' | 'pdf' | 'zip' | 'docx' | 'text' | 'binary';

export interface MediaPreviewResult {
  kind: SupportedMediaKind;
  name: string;
  mimeType: string;
  size: number;
  objectUrl?: string;
  width?: number;
  height?: number;
  durationSec?: number;
  zipEntries?: Array<{ path: string; size: number; compressedSize: number; isDir: boolean }>;
  textPreview?: string;
  warnings: string[];
}

const activeObjectUrls = new Set<string>();

export function createTrackedObjectUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  activeObjectUrls.add(url);
  return url;
}

export function revokeTrackedObjectUrl(url?: string): void {
  if (!url) return;
  try {
    URL.revokeObjectURL(url);
    activeObjectUrls.delete(url);
  } catch {
    // Ignore invalid object URLs
  }
}

export function revokeAllTrackedObjectUrls(): void {
  for (const url of activeObjectUrls) {
    try {
      URL.revokeObjectURL(url);
    } catch {}
  }
  activeObjectUrls.clear();
}

export function detectMediaKind(name: string, mimeType: string = ''): SupportedMediaKind {
  const lower = (name || '').toLowerCase();
  const mime = (mimeType || '').toLowerCase();

  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (/\.(png|jpe?g|webp|gif|svg|bmp|avif)$/.test(lower)) return 'image';
  if (/\.(mp4|webm|mov|mkv|ogv)$/.test(lower)) return 'video';
  if (/\.(mp3|wav|ogg|m4a|flac|aac)$/.test(lower)) return 'audio';
  if (mime === 'application/pdf' || lower.endsWith('.pdf')) return 'pdf';
  if (mime === 'application/zip' || mime === 'application/x-zip-compressed' || lower.endsWith('.zip')) return 'zip';
  if (lower.endsWith('.docx') || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return 'docx';
  }
  if (
    mime.startsWith('text/') ||
    /\.(txt|md|csv|tsv|json|js|ts|tsx|jsx|py|html|css|sql|yaml|yml|xml|log|sh)$/.test(lower)
  ) {
    return 'text';
  }
  return 'binary';
}

export async function inspectZipArchive(file: Blob): Promise<Array<{ path: string; size: number; compressedSize: number; isDir: boolean }>> {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const entries: Array<{ path: string; size: number; compressedSize: number; isDir: boolean }> = [];
  zip.forEach((relPath, entry) => {
    const internal = entry as any;
    entries.push({
      path: relPath,
      size: typeof internal._data?.uncompressedSize === 'number' ? internal._data.uncompressedSize : 0,
      compressedSize: typeof internal._data?.compressedSize === 'number' ? internal._data.compressedSize : 0,
      isDir: Boolean(entry.dir),
    });
  });
  return entries.slice(0, 250);
}

function readImageDimensions(url: string): Promise<{ width?: number; height?: number }> {
  if (typeof Image === 'undefined') return Promise.resolve({});
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve({});
    img.src = url;
  });
}

function readAudioVideoMetadata(url: string, kind: 'video' | 'audio'): Promise<{ durationSec?: number; width?: number; height?: number }> {
  if (typeof document === 'undefined') return Promise.resolve({});
  return new Promise((resolve) => {
    const el = document.createElement(kind);
    el.preload = 'metadata'; // Never buffers the entire large video/audio stream just to inspect duration
    const cleanup = () => {
      el.removeAttribute('src');
      el.load();
    };
    el.onloadedmetadata = () => {
      const info = {
        durationSec: Number.isFinite(el.duration) ? Number(el.duration.toFixed(2)) : undefined,
        width: kind === 'video' ? (el as HTMLVideoElement).videoWidth || undefined : undefined,
        height: kind === 'video' ? (el as HTMLVideoElement).videoHeight || undefined : undefined,
      };
      cleanup();
      resolve(info);
    };
    el.onerror = () => {
      cleanup();
      resolve({});
    };
    el.src = url;
  });
}

export async function buildMediaPreview(
  file: File | Blob,
  options: { name: string; mimeType?: string; uid?: string; cacheKey?: string }
): Promise<MediaPreviewResult> {
  const name = options.name || 'file';
  const mimeType = options.mimeType || (file instanceof File ? file.type : '') || 'application/octet-stream';
  const kind = detectMediaKind(name, mimeType);
  const warnings: string[] = [];

  if (options.cacheKey) {
    try {
      const cached = await idbGet<CachedPreviewEntry>(IDB_STORES.PREVIEW_CACHE, options.cacheKey);
      if (cached) {
        await idbPut(IDB_STORES.PREVIEW_CACHE, { ...cached, lastAccessedAt: Date.now() }).catch(() => {});
        const objectUrl = kind === 'image' || kind === 'video' || kind === 'audio' || kind === 'pdf' ? createTrackedObjectUrl(file) : undefined;
        return {
          kind,
          name,
          mimeType,
          size: file.size,
          objectUrl,
          width: cached.width,
          height: cached.height,
          durationSec: cached.durationSec,
          zipEntries: cached.zipEntries,
          textPreview: cached.textPreview,
          warnings,
        };
      }
    } catch {
      // Non-fatal IndexedDB read miss
    }
  }

  let objectUrl: string | undefined;
  let width: number | undefined;
  let height: number | undefined;
  let durationSec: number | undefined;
  let zipEntries: MediaPreviewResult['zipEntries'];
  let textPreview: string | undefined;

  if (kind === 'image') {
    objectUrl = createTrackedObjectUrl(file);
    const dims = await readImageDimensions(objectUrl);
    width = dims.width;
    height = dims.height;
  } else if (kind === 'video' || kind === 'audio') {
    objectUrl = createTrackedObjectUrl(file);
    const meta = await readAudioVideoMetadata(objectUrl, kind);
    durationSec = meta.durationSec;
    width = meta.width;
    height = meta.height;
  } else if (kind === 'pdf') {
    objectUrl = createTrackedObjectUrl(file);
    const header = await file.slice(0, 8).text().catch(() => '');
    if (!header.includes('%PDF')) {
      warnings.push('PDF header missing or file appears corrupted.');
    }
  } else if (kind === 'zip') {
    try {
      zipEntries = await inspectZipArchive(file);
      if (zipEntries.some((e) => /\.(exe|bat|cmd|scr|dll|msi)$/i.test(e.path))) {
        warnings.push('Archive contains executable binary entries.');
      }
    } catch (err: any) {
      warnings.push(`Could not read ZIP directory: ${err?.message || 'Corrupted archive'}`);
    }
  } else if (kind === 'docx') {
    try {
      const extracted = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
      textPreview = (extracted.value || '').slice(0, 12000);
    } catch (err: any) {
      warnings.push(`Could not preview DOCX: ${err?.message || 'Parse failed'}`);
    }
  } else if (kind === 'text') {
    textPreview = await file.slice(0, 64 * 1024).text().catch(() => '');
  }

  if (options.cacheKey && options.uid) {
    await idbPut<CachedPreviewEntry>(IDB_STORES.PREVIEW_CACHE, {
      key: options.cacheKey,
      uid: options.uid,
      mimeType,
      bytes: file.size,
      durationSec,
      width,
      height,
      zipEntries,
      textPreview: textPreview?.slice(0, 4000),
      createdAt: Date.now(),
      lastAccessedAt: Date.now(),
    }).catch(() => {});
  }

  return {
    kind,
    name,
    mimeType,
    size: file.size,
    objectUrl,
    width,
    height,
    durationSec,
    zipEntries,
    textPreview,
    warnings,
  };
}
