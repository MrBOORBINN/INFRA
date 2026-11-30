import React, { useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { motion } from 'motion/react';
import {
  Sparkles,
  FileCode,
  AlertCircle,
  RotateCw,
  RotateCcw,
  Code,
  Globe,
  ExternalLink,
  Zap,
  BookOpen,
  ThumbsUp,
  ThumbsDown,
  Heart,
  Clock,
  Copy,
  Check,
  X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { Message, Attachment } from '../../types';
import { calculateReadingTime } from '../../utils/readingTime';
import { parseWidgetBlock } from '../../utils/widgetParser';
import { CompactArtifactCard } from '../CompactArtifactCard';
import { DynamicWidget } from './DynamicWidget';
import { ChatStatusIndicator } from './ChatStatusIndicator';
import { ZipExportCard } from './ZipExportCard';
import { sanitizeExternalHref, sanitizeImageSrc } from '../../utils/safeUrl';

interface ChatMessageItemProps {
  msg: Message;
  isStreaming: boolean;
  isBusy: boolean;
  currentSessionId: string | null;
  userAvatar: string;
  onRetry: (assistantMsgId: string) => void;
  onRegenerate: (assistantMsgId: string) => void;
  onEditUserMessage: (userMsgId: string, newContent: string) => void;
  onReaction: (messageId: string, type: 'thumbs_up' | 'thumbs_down' | 'heart') => void;
  onSaveSnippet: (text: string, color: 'amber', tag?: string) => void;
  onOpenNotebook: () => void;
  onPlayVoice: (text: string) => void;
  onSummarizeMessage: (content: string) => void;
  onSendAction: (text: string) => void;
  onRunCode: (code: string, lang: string) => void;
  onDownloadMinecraftExport: (code: string, fileType: string) => void;
  onPackageCodeAsZip: (code: string, lang: string) => void;
  isCodeRunnable: (lang?: string, code?: string) => boolean;
}

const ChatMessageItemBase: React.FC<ChatMessageItemProps> = ({
  msg,
  isStreaming,
  isBusy,
  currentSessionId,
  userAvatar,
  onRetry,
  onRegenerate,
  onEditUserMessage,
  onReaction,
  onSaveSnippet,
  onOpenNotebook,
  onPlayVoice,
  onSummarizeMessage,
  onSendAction,
  onRunCode,
  onDownloadMinecraftExport,
  onPackageCodeAsZip,
  isCodeRunnable,
}) => {
  const [isCopied, setIsCopied] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(msg.content || '');

  const handleCopy = () => {
    navigator.clipboard.writeText(msg.content || '');
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 1800);
  };

  const handleStartEdit = () => {
    setEditDraft(msg.content || '');
    setIsEditing(true);
  };

  const handleConfirmEdit = () => {
    const trimmed = editDraft.trim();
    if (!trimmed) return;
    setIsEditing(false);
    if (trimmed !== (msg.content || '').trim()) {
      onEditUserMessage(msg.id, trimmed);
    }
  };

  const showTypingDots =
    msg.role === 'assistant' &&
    isStreaming &&
    !msg.content &&
    !msg.status &&
    !msg.statusLabel &&
    !msg.isError;

  return (
    <motion.div
      initial={{ opacity: 0, y: 5 }}
      animate={{ opacity: 1, y: 0 }}
      className={cn(
        'flex gap-3 sm:gap-4',
        msg.role === 'user' ? 'justify-end' : 'justify-start'
      )}
    >
      {msg.role === 'assistant' && (
        <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-[#1A1A1A] border border-[#414141] flex items-center justify-center shrink-0 mt-0.5 shadow-md">
          <Sparkles size={16} className="text-[#4285f4]" />
        </div>
      )}

      <div
        className={cn(
          'max-w-[88%] sm:max-w-[84%] rounded-[24px] p-4 sm:p-5 text-[16px] sm:text-[17px] leading-relaxed group relative shadow-md',
          msg.role === 'user'
            ? 'bg-[#252528] text-white border border-[#414141]'
            : 'bg-[#121214] text-white border border-[#383838]'
        )}
      >
        {/* Attachments preview inside message */}
        {msg.attachments && msg.attachments.length > 0 && (
          <div className="flex flex-wrap gap-2 mb-3">
            {msg.attachments.map((att: Attachment, idx: number) => {
              const safeAttSrc = att.type === 'image' ? sanitizeImageSrc(att.downloadUrl || att.data) : undefined;
              return (
              <div
                key={`msg-att-${idx}`}
                className="flex items-center gap-2 bg-black/40 px-2.5 py-1.5 rounded-lg border border-white/10 text-xs"
              >
                {att.type === 'image' && safeAttSrc ? (
                  <img src={safeAttSrc} alt="uploaded" className="w-8 h-8 object-cover rounded" />
                ) : (
                  <FileCode size={14} className="text-[#4285f4]" />
                )}
                <span className="truncate max-w-[140px] text-[11px] font-medium text-white/90">
                  {att.name || 'File'}
                </span>
              </div>
              );
            })}
          </div>
        )}

        {/* Active Status Indicator inside active assistant turn (clears automatically when finished) */}
        {msg.role === 'assistant' && (msg.status || msg.statusLabel) && !msg.isError && (
          <div className="mb-2.5">
            <ChatStatusIndicator status={msg.status} statusLabel={msg.statusLabel} />
          </div>
        )}

        {/* Subtle typing indicator while waiting for first token */}
        {showTypingDots && (
          <div className="flex items-center gap-1.5 py-1.5" aria-label="INFRA is generating response">
            <span className="w-2 h-2 rounded-full bg-[#4285f4]/80 animate-bounce [animation-delay:-0.24s]" />
            <span className="w-2 h-2 rounded-full bg-[#4285f4]/80 animate-bounce [animation-delay:-0.12s]" />
            <span className="w-2 h-2 rounded-full bg-[#4285f4]/80 animate-bounce" />
          </div>
        )}

        {/* Inline User Message Editing Mode */}
        {msg.role === 'user' && isEditing ? (
          <div className="space-y-2.5 min-w-[220px] sm:min-w-[320px]">
            <textarea
              value={editDraft}
              onChange={(e) => setEditDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  handleConfirmEdit();
                } else if (e.key === 'Escape') {
                  setIsEditing(false);
                }
              }}
              rows={Math.min(6, Math.max(2, editDraft.split('\n').length))}
              className="w-full bg-[#141416] border border-[#414141] focus:border-[#9b72cb] rounded-xl p-2.5 text-sm sm:text-base text-white outline-none resize-y"
              autoFocus
              aria-label="Edit message text"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsEditing(false)}
                className="px-3 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-xs text-[#c4c7c5] hover:text-white flex items-center gap-1 cursor-pointer"
                title="Cancel edit"
                aria-label="Cancel edit"
              >
                <X size={13} />
                <span>Cancel</span>
              </button>
              <button
                type="button"
                onClick={handleConfirmEdit}
                disabled={!editDraft.trim() || isBusy}
                className="px-3 py-1 rounded-lg bg-[#9b72cb] hover:bg-[#8a5bbd] text-xs font-semibold text-white flex items-center gap-1 disabled:opacity-40 cursor-pointer"
                title="Save and resend message"
                aria-label="Save and resend message"
              >
                <Check size={13} />
                <span>Save & Send</span>
              </button>
            </div>
          </div>
        ) : msg.isError ? (
          <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/20 text-red-200 text-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <AlertCircle size={16} className="text-red-400 shrink-0" />
              <span className="leading-relaxed">{msg.content}</span>
            </div>
            {msg.canRetry && (
              <button
                type="button"
                onClick={() => onRetry(msg.id)}
                disabled={isBusy}
                className="px-3 py-1.5 rounded-lg bg-red-500/20 hover:bg-red-500/30 text-white font-semibold text-xs transition-colors flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-40"
                title="Retry generating response"
                aria-label="Retry generating response"
              >
                <RotateCw size={12} />
                <span>Retry</span>
              </button>
            )}
          </div>
        ) : (
          msg.content && (
            <div className="prose prose-invert prose-sm max-w-none leading-relaxed break-words">
              <Markdown
                remarkPlugins={[remarkGfm]}
                urlTransform={(url) => sanitizeExternalHref(url) || sanitizeImageSrc(url) || ''}
                components={{
                  p({ children }: any) {
                    return <div className="mb-3 leading-relaxed last:mb-0">{children}</div>;
                  },
                  a({ href, children }: any) {
                    const safeHref = sanitizeExternalHref(href);
                    if (!safeHref) return <span className="text-[#c4c7c5]">{children}</span>;
                    return (
                      <a
                        href={safeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-[#4285f4] underline hover:opacity-80"
                      >
                        {children}
                      </a>
                    );
                  },
                  img({ src, alt }: any) {
                    const safeSrc = sanitizeImageSrc(src);
                    if (!safeSrc) return null;
                    return <img src={safeSrc} alt={alt || 'Image'} className="max-w-full rounded-xl my-2 border border-white/10" />;
                  },
                  table({ children }: any) {
                    return (
                      <div className="my-3 overflow-x-auto rounded-xl border border-white/10">
                        <table className="w-full text-left text-xs sm:text-sm border-collapse">
                          {children}
                        </table>
                      </div>
                    );
                  },
                  th({ children }: any) {
                    return (
                      <th className="px-3 py-2 bg-white/5 border-b border-white/10 font-semibold text-white">
                        {children}
                      </th>
                    );
                  },
                  td({ children }: any) {
                    return <td className="px-3 py-2 border-b border-white/5 text-white/85">{children}</td>;
                  },
                  code({ node, inline, className, children, ...props }: any) {
                    const match = /language-([^\s]+)/.exec(className || '');
                    const codeString = String(children).replace(/\n$/, '');
                    const lang = match ? match[1] : '';
                    const isRunnable = isCodeRunnable(lang, codeString);

                    const widgetResult = parseWidgetBlock(codeString, lang);
                    if (widgetResult.status === 'valid') {
                      return (
                        <DynamicWidget
                          data={widgetResult.data}
                          chatId={currentSessionId || 'default'}
                          widgetId={`${msg.id}-${lang}`}
                          onAction={(act) => onSendAction(act)}
                          onOpenGameFullscreen={(html, title) => onRunCode(html, 'html')}
                        />
                      );
                    }
                    if (widgetResult.status === 'loading') {
                      return (
                        <div className="my-3 p-4 rounded-2xl bg-[#141416] border border-[#2e2e32] text-xs text-[#A0A0A0] flex items-center gap-2">
                          <div className="w-3.5 h-3.5 rounded-full border-2 border-[#4285f4] border-t-transparent animate-spin" />
                          <span>Rendering interactive widget...</span>
                        </div>
                      );
                    }

                    if (lang === 'zip' || lang === 'schematic' || lang === 'nbt' || lang === 'schem') {
                      const fileType = lang === 'nbt' || lang === 'schem' ? 'schem' : lang;
                      return (
                        <div className="my-3 rounded-lg border-[#4285f4]/30 border bg-black/40 overflow-hidden">
                          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-white/5 border-b border-white/10">
                            <div className="flex items-center gap-2 text-xs font-semibold text-[#4285f4]">
                              <Code size={14} />
                              Minecraft {fileType.toUpperCase()} Export
                            </div>
                            <button
                              type="button"
                              onClick={() => onDownloadMinecraftExport(codeString, fileType)}
                              className="flex items-center justify-center gap-1.5 px-3 py-1.5 rounded bg-[#4285f4] hover:bg-[#3b78e7] text-white text-xs font-bold transition-colors ml-auto cursor-pointer"
                              title={`Download .${fileType}`}
                              aria-label={`Download .${fileType}`}
                            >
                              <span className="text-sm font-black leading-none">↓</span>
                              <span>Download .{fileType}</span>
                            </button>
                          </div>
                          <div className="p-3 text-xs font-mono text-[#d4d4d8] overflow-x-auto max-h-40 whitespace-pre-wrap">
                            {codeString.length > 500
                              ? `${codeString.substring(0, 500)}... (truncated for preview)`
                              : codeString}
                          </div>
                        </div>
                      );
                    }

                    if (!inline && (match || codeString.includes('\n'))) {
                      return (
                        <CompactArtifactCard
                          code={codeString}
                          language={lang || 'code'}
                          isRunnable={isRunnable}
                          onRunSandbox={(c, l) => onRunCode(c, l)}
                          onDownloadExport={(c, l) => onDownloadMinecraftExport(c, l)}
                          onPackageZip={(c, l) => onPackageCodeAsZip(c, l)}
                        />
                      );
                    }

                    return (
                      <code className="bg-white/10 px-1.5 py-0.5 rounded text-amber-300 font-mono text-xs" {...props}>
                        {children}
                      </code>
                    );
                  },
                }}
              >
                {msg.content || ''}
              </Markdown>
            </div>
          )
        )}

        {/* Validated ZIP Export Card */}
        {msg.zipExport && (
          <ZipExportCard metadata={msg.zipExport.metadata} downloadUrl={msg.zipExport.downloadUrl} />
        )}

        {/* Grounding Web Citations & Sources */}
        {msg.sources && msg.sources.length > 0 && (
          <div className="mt-3 pt-3 border-t border-white/5 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] font-bold text-[#8e918f] uppercase tracking-wider">
              <Globe size={11} className="text-[#4285f4]" />
              <span>Web Sources & Grounding</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {msg.sources.map((src, sIdx) => {
                const safeUrl = sanitizeExternalHref(src.url);
                if (!safeUrl) return null;
                return (
                <a
                  key={`src-${sIdx}`}
                  href={safeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#4285f4]/10 border-[#4285f4]/30 text-[#4285f4] hover:bg-[#4285f4]/20 border text-[11px] transition-colors"
                >
                  <span className="truncate max-w-[200px]">{src.title || src.url}</span>
                  <ExternalLink size={10} className="shrink-0 opacity-70" />
                </a>
                );
              })}
            </div>
          </div>
        )}

        {/* Assistant Response Footer: Metadata + Regenerate, Copy & Reactions */}
        {msg.role === 'assistant' && msg.content && !isStreaming && (
          <div className="mt-3 pt-2.5 border-t border-white/5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#8e918f] select-none">
            <div className="flex flex-wrap items-center gap-2.5">
              {msg.provider && (
                <span className="font-mono text-zinc-400 capitalize" title={msg.model || msg.provider}>
                  {msg.provider}
                  {msg.model ? ` · ${msg.model}` : ''}
                  {msg.fallbackUsed && msg.fallbackFrom ? ` (fallback from ${msg.fallbackFrom})` : ''}
                </span>
              )}

              {msg.generationTimeMs !== undefined && (
                <span className="flex items-center gap-1 font-mono text-[#4285f4] font-medium tabular-nums" title="Response latency">
                  <Zap size={11} />
                  <span>
                    {msg.generationTimeMs >= 1000
                      ? `${(msg.generationTimeMs / 1000).toFixed(2)}s`
                      : `${Math.round(msg.generationTimeMs)}ms`}
                  </span>
                </span>
              )}

              <span className="flex items-center gap-1 text-[#8e918f]" title="Estimated reading time">
                <BookOpen size={11} className="text-emerald-400" />
                <span>{calculateReadingTime(msg.content || '').formatted}</span>
              </span>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={handleCopy}
                className="p-1.5 rounded-lg hover:bg-white/10 text-[#8e918f] hover:text-white transition-colors cursor-pointer"
                title={isCopied ? 'Copied!' : 'Copy response'}
                aria-label="Copy response"
              >
                {isCopied ? <Check size={12} className="text-green-400" /> : <Copy size={12} />}
              </button>

              <button
                type="button"
                onClick={() => onRegenerate(msg.id)}
                disabled={isBusy}
                className="p-1.5 rounded-lg hover:bg-white/10 text-[#8e918f] hover:text-white transition-colors cursor-pointer disabled:opacity-40"
                title="Regenerate response"
                aria-label="Regenerate response"
              >
                <RotateCcw size={12} />
              </button>

              <button
                type="button"
                onClick={() => onReaction(msg.id, 'thumbs_up')}
                className={cn(
                  'p-1.5 rounded-lg transition-colors flex items-center gap-1 cursor-pointer',
                  msg.reaction === 'thumbs_up'
                    ? 'bg-[#4285f4]/20 text-[#4285f4]'
                    : 'hover:bg-white/10 text-[#8e918f] hover:text-white'
                )}
                title="Helpful (Like)"
                aria-label="Mark response helpful"
              >
                <ThumbsUp size={12} />
              </button>

              <button
                type="button"
                onClick={() => onReaction(msg.id, 'heart')}
                className={cn(
                  'p-1.5 rounded-lg transition-colors flex items-center gap-1 cursor-pointer',
                  msg.reaction === 'heart'
                    ? 'bg-rose-500/20 text-rose-400'
                    : 'hover:bg-white/10 text-[#8e918f] hover:text-white'
                )}
                title="Loved this response"
                aria-label="Love this response"
              >
                <Heart size={12} className={msg.reaction === 'heart' ? 'fill-rose-400' : ''} />
              </button>

              <button
                type="button"
                onClick={() => onReaction(msg.id, 'thumbs_down')}
                className={cn(
                  'p-1.5 rounded-lg transition-colors flex items-center gap-1 cursor-pointer',
                  msg.reaction === 'thumbs_down'
                    ? 'bg-amber-500/20 text-amber-400'
                    : 'hover:bg-white/10 text-[#8e918f] hover:text-white'
                )}
                title="Needs improvement"
                aria-label="Mark response needs improvement"
              >
                <ThumbsDown size={12} className={msg.reaction === 'thumbs_down' ? 'fill-amber-400' : ''} />
              </button>

              {msg.timestamp && (
                <span className="ml-1 flex items-center gap-1 text-[10px] text-white/40">
                  <Clock size={10} className="text-white/30" />
                  <span>{new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                </span>
              )}
            </div>
          </div>
        )}

        {/* User Message Footer: Timestamp */}
        {msg.role === 'user' && !isEditing && msg.timestamp && (
          <div className="mt-2 text-right text-[10px] text-white/40 select-none">
            {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </div>
        )}
      </div>

      {msg.role === 'user' && (
        <div className="w-8 h-8 rounded-full bg-[#4285f4] text-white flex items-center justify-center shrink-0 mt-0.5 text-xs font-bold shadow-md">
          {userAvatar}
        </div>
      )}
    </motion.div>
  );
};

export const ChatMessageItem = React.memo(ChatMessageItemBase, (prev, next) => {
  return (
    prev.msg === next.msg &&
    prev.isStreaming === next.isStreaming &&
    prev.isBusy === next.isBusy &&
    prev.currentSessionId === next.currentSessionId &&
    prev.userAvatar === next.userAvatar
  );
});

ChatMessageItem.displayName = 'ChatMessageItem';
