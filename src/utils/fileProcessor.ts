import mammoth from 'mammoth';
import { Attachment } from '../types';
import { inspectZipArchive } from './mediaPreview';
import { computeSha256Hex } from './offlineDb';

export const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024; // 20MB inline chat payload limit
export const MAX_CLOUD_FILE_SIZE_BYTES = 350_000_000; // 350MB private cloud storage limit

export interface ProcessedFileResult {
  attachment: Attachment;
  error?: string;
  sha256?: string;
  warning?: string;
}

function extractReadableTextFromBinaryDoc(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const segments: string[] = [];
  let current = '';
  for (let i = 0; i < Math.min(bytes.length, 2_000_000); i++) {
    const b = bytes[i];
    if ((b >= 32 && b <= 126) || b === 9 || b === 10 || b === 13) {
      current += String.fromCharCode(b);
    } else {
      if (current.trim().length >= 8) {
        segments.push(current.trim());
      }
      current = '';
    }
  }
  if (current.trim().length >= 8) {
    segments.push(current.trim());
  }
  return segments
    .filter((s) => /[a-zA-Z0-9]{3,}/.test(s) && !/^Root Entry|Word\.Document|Microsoft Word/i.test(s))
    .join('\n')
    .slice(0, 60_000);
}

export async function processUploadedFile(file: File): Promise<ProcessedFileResult> {
  const fileName = file.name;
  const lowerName = fileName.toLowerCase();
  const fileType = file.type;
  const sha256 = await computeSha256Hex(file).catch(() => undefined);

  // Video & Audio: allow up to MAX_CLOUD_FILE_SIZE_BYTES without eager full DataURL memory crash on mobile
  if (fileType.startsWith('video/') || fileType.startsWith('audio/')) {
    if (file.size > MAX_CLOUD_FILE_SIZE_BYTES) {
      return {
        attachment: { type: 'file', data: '', mimeType: fileType, name: fileName, sizeBytes: file.size },
        sha256,
        error: `Media file "${fileName}" exceeds the 350 MB Private Cloud limit.`,
      };
    }
    return {
      attachment: {
        type: 'document',
        data: `[Uploaded Media File: ${fileName} | MIME: ${fileType} | Size: ${(file.size / (1024 * 1024)).toFixed(2)} MB | SHA-256: ${sha256 || 'pending'}]`,
        mimeType: fileType,
        name: fileName,
        sizeBytes: file.size,
      },
      sha256,
    };
  }

  // RAR archives: clean metadata extraction up to MAX_CLOUD_FILE_SIZE_BYTES
  if (lowerName.endsWith('.rar') || fileType === 'application/vnd.rar' || fileType === 'application/x-rar-compressed') {
    if (file.size > MAX_CLOUD_FILE_SIZE_BYTES) {
      return {
        attachment: { type: 'file', data: '', mimeType: 'application/vnd.rar', name: fileName, sizeBytes: file.size },
        sha256,
        error: `Archive "${fileName}" exceeds the 350 MB Private Cloud limit.`,
      };
    }
    return {
      attachment: {
        type: 'document',
        data: `[RAR Archive: ${fileName} | Size: ${(file.size / (1024 * 1024)).toFixed(2)} MB | SHA-256: ${sha256 || 'pending'}]`,
        mimeType: 'application/vnd.rar',
        name: fileName,
        sizeBytes: file.size,
      },
      sha256,
    };
  }

  // ZIP archives: inspect real manifest via JSZip cleanly
  if (lowerName.endsWith('.zip') || fileType === 'application/zip' || fileType === 'application/x-zip-compressed') {
    if (file.size > MAX_FILE_SIZE_BYTES) {
      return {
        attachment: { type: 'file', data: '', mimeType: 'application/zip', name: fileName, sizeBytes: file.size },
        sha256,
        error: `Archive "${fileName}" exceeds the 20MB inline inspection limit.`,
      };
    }
    try {
      const entries = await inspectZipArchive(file);
      const summary = entries
        .map((e) => `${e.isDir ? '[DIR]' : '[FILE]'} ${e.path} (${e.size} bytes)`)
        .join('\n');
      return {
        attachment: {
          type: 'document',
          data: `[ZIP Archive: ${fileName} | ${entries.length} entries | SHA-256: ${sha256 || 'n/a'}]\n${summary}`,
          mimeType: 'application/zip',
          name: fileName,
          sizeBytes: file.size,
        },
        sha256,
      };
    } catch (err: any) {
      return {
        attachment: { type: 'document', data: '', mimeType: 'application/zip', name: fileName, sizeBytes: file.size },
        sha256,
        error: `Failed to read ZIP archive "${fileName}": ${err?.message || 'Corrupted archive'}`,
      };
    }
  }

  if (file.size > MAX_FILE_SIZE_BYTES) {
    return {
      attachment: { type: 'document', data: '', name: fileName, sizeBytes: file.size },
      sha256,
      error: `File "${fileName}" exceeds the maximum allowed inline size of 20MB.`
    };
  }

  // 1. Image Files (PNG, JPG, WEBP, GIF, SVG, etc.)
  if (fileType.startsWith('image/')) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const dataUrl = (e.target?.result as string) || '';
        resolve({
          attachment: {
            type: 'image',
            data: dataUrl,
            mimeType: fileType || 'image/png',
            name: fileName,
            sizeBytes: file.size,
          },
          sha256,
        });
      };
      reader.onerror = () => {
        resolve({
          attachment: { type: 'image', data: '', name: fileName, sizeBytes: file.size },
          sha256,
          error: `Failed to read image file: ${fileName}`
        });
      };
      reader.readAsDataURL(file);
    });
  }

  // 2. PDF Files
  if (fileType === 'application/pdf' || lowerName.endsWith('.pdf')) {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const dataUrl = (e.target?.result as string) || '';
        resolve({
          attachment: {
            type: 'document',
            data: dataUrl,
            mimeType: 'application/pdf',
            name: fileName,
            sizeBytes: file.size,
          },
          sha256,
        });
      };
      reader.onerror = () => {
        resolve({
          attachment: { type: 'document', data: '', name: fileName, sizeBytes: file.size },
          sha256,
          error: `Failed to read PDF file: ${fileName}`
        });
      };
      reader.readAsDataURL(file);
    });
  }

  // 3. Word DOCX Files
  if (lowerName.endsWith('.docx') || fileType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const result = await mammoth.extractRawText({ arrayBuffer });
      const extractedText = result.value || '';
      return {
        attachment: {
          type: 'document',
          data: extractedText,
          mimeType: 'text/plain',
          name: fileName,
          sizeBytes: file.size,
        },
        sha256,
      };
    } catch (err: any) {
      return {
        attachment: { type: 'document', data: '', name: fileName, sizeBytes: file.size },
        sha256,
        error: `Failed to parse DOCX file "${fileName}": ${err.message || 'Unknown error'}`
      };
    }
  }

  // 3b. Legacy Word DOC Files
  if (lowerName.endsWith('.doc') || fileType === 'application/msword') {
    try {
      const arrayBuffer = await file.arrayBuffer();
      const extractedText = extractReadableTextFromBinaryDoc(arrayBuffer);
      return {
        attachment: {
          type: 'document',
          data: extractedText || `[Word Document: ${fileName} | Size: ${(file.size / 1024).toFixed(1)} KB]`,
          mimeType: 'application/msword',
          name: fileName,
          sizeBytes: file.size,
        },
        sha256,
      };
    } catch (err: any) {
      return {
        attachment: { type: 'document', data: '', name: fileName, sizeBytes: file.size },
        sha256,
        error: `Failed to parse DOC file "${fileName}": ${err?.message || 'Unknown error'}`
      };
    }
  }

  // 4. Text, CSV, JSON, Markdown, and Code files (JS, TS, PY, HTML, CSS, SQL, BASH, YAML, etc.)
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const textContent = (e.target?.result as string) || '';
      let mime = 'text/plain';
      if (lowerName.endsWith('.json') || fileType.includes('json')) mime = 'application/json';
      else if (lowerName.endsWith('.csv') || fileType.includes('csv')) mime = 'text/csv';
      else if (lowerName.endsWith('.md')) mime = 'text/markdown';

      resolve({
        attachment: {
          type: 'document',
          data: textContent,
          mimeType: mime,
          name: fileName,
          sizeBytes: file.size,
        },
        sha256,
      });
    };
    reader.onerror = () => {
      resolve({
        attachment: { type: 'document', data: '', name: fileName, sizeBytes: file.size },
        sha256,
        error: `Failed to read text/code file: ${fileName}`
      });
    };
    reader.readAsText(file);
  });
}
