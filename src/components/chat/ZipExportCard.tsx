import React, { useState } from 'react';
import { Archive, Download, ShieldCheck, FileCode2 } from 'lucide-react';
import { ZipExportMetadata } from '../../types';
import { auth } from '../../firebase';

interface ZipExportCardProps {
  metadata: ZipExportMetadata;
  downloadUrl: string;
}

export const ZipExportCard: React.FC<ZipExportCardProps> = ({ metadata, downloadUrl }) => {
  const [downloading, setDownloading] = useState(false);

  const formatBytes = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const handleAuthenticatedDownload = async () => {
    if (downloading || !downloadUrl) return;
    setDownloading(true);
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = {};
      if (idToken) {
        headers['Authorization'] = `Bearer ${idToken}`;
      }
      const res = await fetch(downloadUrl, { headers });
      if (!res.ok) {
        throw new Error(`Export download failed (${res.status})`);
      }
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = metadata.fileName || 'infra-export.zip';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(blobUrl);
    } catch (err) {
      console.warn('[ZipExportCard] Download failed:', err);
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="my-3 bg-[#141416] border border-white/12 rounded-2xl p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#4285f4]/15 border border-[#4285f4]/30 text-[#4285f4] flex items-center justify-center shrink-0">
            <Archive size={18} />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-white truncate">{metadata.fileName}</div>
            <div className="text-xs text-[#9ca3af] font-mono tabular-nums">
              {metadata.fileCount} {metadata.fileCount === 1 ? 'file' : 'files'} · {formatBytes(metadata.totalBytes)}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={handleAuthenticatedDownload}
          disabled={downloading}
          className="px-3.5 py-2 rounded-xl bg-[#4285f4] hover:bg-[#3367d6] text-white text-xs font-semibold flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer disabled:opacity-50"
        >
          <Download size={14} />
          <span>{downloading ? 'Downloading...' : 'Download ZIP'}</span>
        </button>
      </div>

      <div className="flex items-center gap-2 text-[11px] text-emerald-400 font-mono">
        <ShieldCheck size={13} className="shrink-0" />
        <span className="truncate">Verified round-trip · SHA-256: {metadata.sha256.slice(0, 16)}…</span>
      </div>

      {metadata.filesSummary.length > 0 && (
        <div className="bg-black/50 border border-white/8 rounded-xl p-2.5 max-h-32 overflow-y-auto custom-scrollbar space-y-1">
          {metadata.filesSummary.map((file) => (
            <div key={file.path} className="flex items-center justify-between text-[11px] font-mono text-[#d4d4d8]">
              <span className="flex items-center gap-1.5 truncate">
                <FileCode2 size={12} className="text-[#9ca3af] shrink-0" />
                <span className="truncate">{file.path}</span>
              </span>
              <span className="text-[#71717a] shrink-0 ml-2 tabular-nums">{formatBytes(file.bytes)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default ZipExportCard;
