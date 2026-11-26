import React, { useState, useMemo } from 'react';
import { Code, Copy, Check, Play, Maximize2, Minimize2, Eye, FileText, Download, Archive } from 'lucide-react';
import { cn } from '../lib/utils';
import { SyntaxHighlightedCode } from '../utils/syntaxHighlight';

interface CompactArtifactCardProps {
  code: string;
  language: string;
  isRunnable?: boolean;
  onRunSandbox?: (code: string, language: string) => void;
  onDownloadExport?: (code: string, fileType: string) => void;
  onPackageZip?: (code: string, language: string) => void;
}

export const CompactArtifactCard: React.FC<CompactArtifactCardProps> = ({
  code,
  language,
  isRunnable = false,
  onRunSandbox,
  onDownloadExport,
  onPackageZip
}) => {
  const [activeTab, setActiveTab] = useState<'code' | 'preview' | 'example'>('code');
  const [isExpanded, setIsExpanded] = useState<boolean>(false);
  const [isCopied, setIsCopied] = useState<boolean>(false);

  const lines = useMemo(() => code.split('\n'), [code]);
  const lineCount = lines.length;
  const isLarge = lineCount > 10;

  // Detect if code is an interactive HTML/JS or canvas game
  const isHtmlOrWeb = /^(html|htm|javascript|js|jsx|tsx|css)$/i.test(language) ||
    code.includes('<!DOCTYPE') ||
    code.includes('<canvas') ||
    code.includes('requestAnimationFrame');

  const canPreview = isRunnable || isHtmlOrWeb;

  const handleCopy = () => {
    navigator.clipboard.writeText(code);
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 2000);
  };

  // Safe iframe source for preview tab
  const iframeSrcDoc = useMemo(() => {
    if (!canPreview) return '';
    if (code.includes('<!DOCTYPE') || code.includes('<html')) {
      return code;
    }
    if (language === 'javascript' || language === 'js') {
      return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;background:#111;color:#fff;font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:16px;box-sizing:border-box;}</style></head><body><div id="app"></div><canvas id="canvas" style="max-width:100%;border-radius:8px;"></canvas><script>${code}<\/script></body></html>`;
    }
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{margin:0;padding:16px;background:#111;color:#fff;font-family:sans-serif;}</style></head><body>${code}</body></html>`;
  }, [code, language, canPreview]);

  // Handle special minecraft schematics
  const isMinecraft = /^(zip|schematic|nbt|schem)$/i.test(language);

  return (
    <div className="my-3.5 rounded-2xl overflow-hidden border border-white/10 bg-[#0d1117] shadow-xl text-white transition-all">
      {/* Top Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 bg-white/[0.04] border-b border-white/10 text-xs">
        {/* Left: Language badge & Tabs */}
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-500/15 border border-blue-500/25 text-blue-400 font-mono text-[11px] font-bold uppercase tracking-wider">
            <Code size={13} />
            <span>{language || 'code'}</span>
          </div>

          <span className="text-white/40 text-[11px] hidden sm:inline">
            {lineCount} lines ({Math.round(code.length / 1024 * 10) / 10} KB)
          </span>

          {/* Sizing & Tabs Switcher */}
          <div className="flex items-center bg-black/40 rounded-lg p-0.5 border border-white/5 ml-1">
            <button
              onClick={() => setActiveTab('code')}
              className={cn(
                "px-2.5 py-1 rounded-md text-[11px] font-semibold transition-all cursor-pointer flex items-center gap-1",
                activeTab === 'code' ? "bg-white/15 text-white shadow-sm" : "text-white/60 hover:text-white"
              )}
            >
              <Code size={11} />
              <span>Code</span>
            </button>

            {canPreview && (
              <button
                onClick={() => setActiveTab('preview')}
                className={cn(
                  "px-2.5 py-1 rounded-md text-[11px] font-semibold transition-all cursor-pointer flex items-center gap-1",
                  activeTab === 'preview' ? "bg-green-500/25 text-green-300 shadow-sm" : "text-white/60 hover:text-white"
                )}
              >
                <Eye size={11} />
                <span>Preview</span>
              </button>
            )}

            <button
              onClick={() => setActiveTab('example')}
              className={cn(
                "px-2.5 py-1 rounded-md text-[11px] font-semibold transition-all cursor-pointer flex items-center gap-1",
                activeTab === 'example' ? "bg-purple-500/25 text-purple-300 shadow-sm" : "text-white/60 hover:text-white"
              )}
            >
              <FileText size={11} />
              <span>Example</span>
            </button>
          </div>
        </div>

        {/* Right: Actions */}
        <div className="flex items-center gap-1.5 ml-auto">
          {canPreview && onRunSandbox && (
            <button
              onClick={() => onRunSandbox(code, language)}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-green-500/20 hover:bg-green-500/30 text-green-400 border border-green-500/30 text-xs font-semibold transition-colors cursor-pointer shadow-sm"
              title="Launch sandboxed execution"
            >
              <Play size={12} className="fill-green-400" />
              <span className="hidden xs:inline">Run Game / Sandbox</span>
              <span className="xs:hidden">Run</span>
            </button>
          )}

          {isMinecraft && onDownloadExport && (
            <button
              onClick={() => onDownloadExport(code, language)}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-500/20 hover:bg-blue-500/30 text-blue-400 border border-blue-500/30 text-xs font-semibold transition-colors cursor-pointer"
            >
              <Download size={12} />
              <span>Export .{language}</span>
            </button>
          )}

          {onPackageZip && !isMinecraft && (
            <button
              onClick={() => onPackageZip(code, language)}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#4285f4]/15 hover:bg-[#4285f4]/25 text-[#4285f4] border border-[#4285f4]/30 text-xs font-semibold transition-colors cursor-pointer"
              title="Package as verified ZIP archive"
            >
              <Archive size={12} />
              <span className="hidden sm:inline">Package ZIP</span>
            </button>
          )}

          <button
            onClick={handleCopy}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-white/80 hover:text-white text-xs font-semibold transition-colors cursor-pointer"
            title="Copy code"
            aria-label="Copy code"
          >
            {isCopied ? (
              <>
                <Check size={12} className="text-green-400" />
                <span className="text-green-400">Copied</span>
              </>
            ) : (
              <>
                <Copy size={12} />
                <span>Copy</span>
              </>
            )}
          </button>

          {isLarge && activeTab === 'code' && (
            <button
              onClick={() => setIsExpanded(prev => !prev)}
              className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-white/70 hover:text-white text-xs transition-colors cursor-pointer"
              title={isExpanded ? "Collapse code block" : "Expand full code"}
              aria-label={isExpanded ? "Collapse code block" : "Expand full code"}
            >
              {isExpanded ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
              <span className="hidden sm:inline">{isExpanded ? 'Collapse' : 'Expand'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Content Body */}
      {activeTab === 'code' && (
        <div className="relative">
          <div
            className={cn(
              "p-4 overflow-x-auto font-mono text-xs sm:text-[13px] leading-relaxed custom-scrollbar transition-all",
              !isExpanded && isLarge ? "max-h-48 overflow-hidden" : "max-h-[600px]"
            )}
          >
            <pre className="!m-0 !p-0 bg-transparent text-white/90">
              <SyntaxHighlightedCode code={code} language={language} />
            </pre>
          </div>

          {/* Fade-out overlay when collapsed */}
          {!isExpanded && isLarge && (
            <div className="absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-[#0d1117] via-[#0d1117]/80 to-transparent flex items-end justify-center pb-2.5">
              <button
                onClick={() => setIsExpanded(true)}
                className="px-4 py-1.5 rounded-full bg-white/10 hover:bg-white/20 border border-white/20 text-xs font-semibold text-white transition-all shadow-md flex items-center gap-1.5 cursor-pointer backdrop-blur-sm"
              >
                <Maximize2 size={12} />
                <span>Expand Full Code ({lineCount} lines)</span>
              </button>
            </div>
          )}
        </div>
      )}

      {activeTab === 'preview' && (
        <div className="p-3 bg-black/60 min-h-[260px] flex flex-col">
          <div className="text-[11px] text-white/40 mb-2 flex items-center justify-between">
            <span>Isolated Sandbox Preview (allow-scripts, secure frame)</span>
            <span className="text-green-400 font-medium">Sandboxed</span>
          </div>
          <iframe
            title="Safe Preview"
            srcDoc={iframeSrcDoc}
            sandbox="allow-scripts"
            className="w-full h-72 rounded-xl border border-white/10 bg-[#151515]"
          />
        </div>
      )}

      {activeTab === 'example' && (
        <div className="p-4 bg-white/[0.02] text-xs sm:text-sm text-white/80 space-y-2">
          <div className="font-semibold text-white flex items-center gap-1.5 text-xs">
            <span className="w-2 h-2 rounded-full bg-purple-400" />
            Artifact Usage & Overview
          </div>
          <p className="text-white/70 leading-relaxed">
            This artifact defines clean, structured logic written in <strong className="text-white uppercase">{language}</strong>.
            It is prepared for direct execution inside the sandboxed environment or integration into your project codebase.
          </p>
          <div className="p-2.5 rounded-lg bg-black/40 border border-white/5 font-mono text-[11px] text-white/60">
            • Lines: {lineCount}<br />
            • Estimated Execution Memory: &lt; 16MB<br />
            • Sandbox Isolation Policy: Restricted to iframe context
          </div>
        </div>
      )}
    </div>
  );
};
