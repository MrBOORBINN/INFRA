import React, { useRef, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Upload, 
  ArrowUp, 
  X, 
  FileText, 
  Search, 
  Mic,
  Image as ImageIcon,
  Check,
  RefreshCw,
  FileCode,
  Square
} from 'lucide-react';
import { cn } from '../lib/utils';
import { Attachment, ComposerMode, ProviderId, ProviderPreference } from '../types';
import { processUploadedFile } from '../utils/fileProcessor';
import { infCloudService } from '../services/infCloudService';
import VoiceInputButton from './chat/VoiceInputButton';

interface InputBarProps {
  input: string;
  setInput: (value: string) => void;
  handleSend: (text?: string) => void;
  isLoading: boolean;
  attachments: Attachment[];
  setAttachments: React.Dispatch<React.SetStateAction<Attachment[]>>;
  isToolsMenuOpen: boolean;
  setIsToolsMenuOpen: (open: boolean) => void;
  isPlusMenuOpen: boolean;
  setIsPlusMenuOpen: (open: boolean) => void;
  isSearchEnabled?: boolean;
  setIsSearchEnabled?: (enabled: boolean) => void;
  isLibrarySearchEnabled?: boolean;
  setIsLibrarySearchEnabled?: (enabled: boolean) => void;
  composerMode?: ComposerMode;
  setComposerMode?: (mode: ComposerMode) => void;
  enterSendsMessage?: boolean;
  isVoiceEnabled: boolean;
  setIsVoiceEnabled: (enabled: boolean) => void;
  setIsNotebookOpen: (open: boolean) => void;
  handleAction: (action: string) => void;
  handleSummarizeChat: () => void;
  setIsFeedbackModalOpen: (open: boolean) => void;
  currentSessionId?: string | null;
  onOpenLiveVoice?: () => void;
  onStop?: () => void;
  onError?: (message: string) => void;
  providerPreference?: ProviderPreference;
  setProviderPreference?: (p: ProviderPreference) => void;
  suggestedProvider?: ProviderId | null;
}

const InputBar: React.FC<InputBarProps> = ({
  input,
  setInput,
  handleSend,
  isLoading,
  attachments,
  setAttachments,
  isToolsMenuOpen,
  setIsToolsMenuOpen,
  isPlusMenuOpen,
  setIsPlusMenuOpen,
  isSearchEnabled = true,
  setIsSearchEnabled,
  isLibrarySearchEnabled,
  setIsLibrarySearchEnabled,
  composerMode,
  setComposerMode,
  enterSendsMessage = true,
  isVoiceEnabled,
  setIsVoiceEnabled,
  setIsNotebookOpen,
  handleAction,
  handleSummarizeChat,
  setIsFeedbackModalOpen,
  currentSessionId,
  onOpenLiveVoice,
  onStop,
  onError,
  providerPreference = 'auto',
  setProviderPreference,
  suggestedProvider = null,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const replaceIndexRef = useRef<number | null>(null);

  // Restore draft when session changes
  useEffect(() => {
    const sessionIdKey = currentSessionId || 'general';
    const savedDraft = localStorage.getItem(`infra_draft_${sessionIdKey}`) || localStorage.getItem(`infbott_draft_${sessionIdKey}`);
    if (savedDraft !== null && savedDraft !== undefined) {
      setInput(savedDraft);
    } else {
      setInput('');
    }
  }, [currentSessionId, setInput]);

  // Save draft when input changes
  useEffect(() => {
    const sessionIdKey = currentSessionId || 'general';
    try {
      localStorage.setItem(`infra_draft_${sessionIdKey}`, input);
    } catch (e) {}
  }, [input, currentSessionId]);

  const onFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    if (replaceIndexRef.current !== null) {
      const file = files[0];
      const result = await processUploadedFile(file);
      if (result.error) {
        onError?.(result.error);
      } else if (result.attachment) {
        const replaceIdx = replaceIndexRef.current;
        try {
          const uploadRec = await infCloudService.enqueueUpload(file, { sessionId: currentSessionId || undefined });
          const enriched: Attachment = {
            ...result.attachment,
            cloudFileId: uploadRec.id,
            storagePath: uploadRec.storagePath,
            downloadUrl: uploadRec.downloadUrl,
            sizeBytes: file.size,
          };
          setAttachments(prev => prev.map((a, i) => i === replaceIdx ? enriched : a));
        } catch (uploadErr: any) {
          onError?.(uploadErr?.message || `Failed to queue "${file.name}" for Private Cloud.`);
        }
      }
      replaceIndexRef.current = null;
    } else {
      for (const file of Array.from(files)) {
        const result = await processUploadedFile(file);
        if (result.error) {
          onError?.(result.error);
        } else if (result.attachment) {
          try {
            const uploadRec = await infCloudService.enqueueUpload(file, { sessionId: currentSessionId || undefined });
            const enriched: Attachment = {
              ...result.attachment,
              cloudFileId: uploadRec.id,
              storagePath: uploadRec.storagePath,
              downloadUrl: uploadRec.downloadUrl,
              sizeBytes: file.size,
            };
            setAttachments(prev => [...prev, enriched]);
          } catch (uploadErr: any) {
            onError?.(uploadErr?.message || `Failed to queue "${file.name}" for Private Cloud.`);
          }
        }
      }
    }

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const removeAttachment = (index: number) => {
    setAttachments(prev => prev.filter((_, i) => i !== index));
  };

  const handleReplaceImage = (index: number) => {
    replaceIndexRef.current = index;
    fileInputRef.current?.click();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && enterSendsMessage) {
      e.preventDefault();
      handleSend();
    }
  };

  const codingHintActive =
    providerPreference !== 'codex' &&
    (suggestedProvider === 'codex' ||
      /\b(code|debug|refactor|typescript|javascript|python|react|api|build|compile|fix error|function|class|sql|test)\b/i.test(
        input
      ));

  const providerOptions: Array<{ id: ProviderPreference; label: string }> = [
    { id: 'auto', label: 'Auto' },
    { id: 'claude', label: 'Claude' },
    { id: 'chatgpt', label: 'ChatGPT' },
    { id: 'gemini', label: 'Gemini' },
    { id: 'codex', label: 'Codex' },
  ];

  return (
    <div className="p-3 sm:p-4 bg-gradient-to-t from-[#000000] via-[#000000]/95 to-transparent">
      <div className="max-w-3xl mx-auto">
        {setProviderPreference && (
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2 px-1">
            <div className="inline-flex items-center gap-1 rounded-xl bg-[#141416] border border-[#26262a] p-1">
              {providerOptions.map((opt) => {
                const active = providerPreference === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={isLoading}
                    onClick={() => setProviderPreference(opt.id)}
                    className={cn(
                      'min-h-[30px] px-2.5 rounded-lg text-[11px] font-medium transition-colors cursor-pointer disabled:opacity-50',
                      active
                        ? 'bg-white text-black'
                        : 'text-zinc-400 hover:text-white'
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {codingHintActive && (
              <button
                type="button"
                onClick={() => setProviderPreference('codex')}
                className="min-h-[30px] px-2.5 rounded-lg bg-[#141416] border border-emerald-500/30 text-[11px] text-emerald-300 hover:bg-emerald-500/10 transition-colors cursor-pointer"
              >
                Coding detected · Switch to Codex
              </button>
            )}
          </div>
        )}
        {/* Attachment preview cards */}
        <AnimatePresence>
          {attachments.length > 0 && (
            <motion.div 
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 10 }}
              className="flex flex-wrap gap-2.5 mb-2.5 p-2 bg-[#1A1A1A] rounded-2xl border border-[#414141] backdrop-blur-md"
            >
              {attachments.map((att, idx) => (
                <div 
                  key={`att-${idx}-${att.name}`}
                  className="relative group bg-[#2C2C2C] rounded-xl overflow-hidden border border-[#414141] flex items-center p-1.5 gap-2 shadow-md"
                >
                  {/* Rich Image Thumbnail */}
                  {att.type === 'image' && att.data ? (
                    <div className="relative w-12 h-12 rounded-lg overflow-hidden bg-black/60 shrink-0 border border-[#414141]">
                      <img 
                        src={att.data} 
                        alt={att.name || "Uploaded image"} 
                        className="w-full h-full object-cover" 
                      />
                    </div>
                  ) : att.name.endsWith('.pdf') ? (
                    <div className="w-10 h-10 rounded-lg bg-rose-500/10 flex items-center justify-center shrink-0 text-rose-400">
                      <FileText size={18} />
                    </div>
                  ) : (
                    <div className="w-10 h-10 rounded-lg bg-white/10 flex items-center justify-center shrink-0 text-[#c4c7c5]">
                      <FileCode size={18} />
                    </div>
                  )}

                  <div className="pr-1 text-left min-w-0 max-w-[130px] sm:max-w-[170px]">
                    <div className="text-[11px] font-semibold text-white truncate">{att.name}</div>
                    <div className="text-[9px] text-[#A0A0A0] uppercase font-mono">
                      {att.type === 'image' ? 'Image Ready' : 'Document'}
                    </div>
                  </div>

                  {/* Actions: Replace & Remove */}
                  <div className="flex items-center gap-1 pl-1 border-l border-[#414141]">
                    {att.type === 'image' && (
                      <button 
                        onClick={() => handleReplaceImage(idx)}
                        className="p-1 rounded-md hover:bg-[#383838] text-[#A0A0A0] hover:text-white transition-colors"
                        title="Replace image"
                      >
                        <RefreshCw size={11} />
                      </button>
                    )}
                    <button 
                      onClick={() => removeAttachment(idx)}
                      className="p-1 rounded-md hover:bg-red-500/20 text-[#A0A0A0] hover:text-red-400 transition-colors"
                      title="Remove attachment"
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
              ))}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Input Card — Comfortable Android dp & ChatGPT-like sizing */}
        <div className="min-h-[64px] sm:min-h-[72px] bg-[#141416] rounded-[32px] px-3 sm:px-4 py-2 flex items-center gap-2 sm:gap-2.5 shadow-2xl border border-[#383838] relative">
          {/* Add / Attachment Button (48dp Touch Target) */}
          <div className="relative shrink-0">
            <input 
              type="file" 
              ref={fileInputRef} 
              onChange={onFileInputChange} 
              multiple 
              accept="image/*,video/*,audio/*,application/pdf,.doc,.docx,.zip,.rar,.txt,.csv,.json,.js,.ts,.tsx,.jsx,.py,.html,.css,.sql,.sh,.md,.yaml,.yml"
              className="hidden" 
            />
            <button 
              onClick={() => {
                replaceIndexRef.current = null;
                fileInputRef.current?.click();
              }}
              className="w-11 h-11 sm:w-12 sm:h-12 flex items-center justify-center hover:bg-[#242428] rounded-full transition-colors text-[#c4c7c5] hover:text-white cursor-pointer active:scale-95"
              title="Attach Images, Video, Audio, or Documents"
              aria-label="Upload file or photo"
            >
              <Upload size={22} />
            </button>
          </div>

          {/* Web Research Toggle */}
          {setIsSearchEnabled && (
            <button
              type="button"
              onClick={() => setIsSearchEnabled(!isSearchEnabled)}
              className={cn(
                "hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-all border shrink-0 min-h-[36px] cursor-pointer",
                isSearchEnabled 
                  ? "bg-white/10 text-white border-white/25" 
                  : "bg-[#1F1F22] text-[#A0A0A0] border-transparent hover:text-white"
              )}
              title={isSearchEnabled ? "Smart Web Search: ON (runs only when live web info is needed)" : "Smart Web Search: OFF"}
              aria-label={isSearchEnabled ? "Disable smart web search" : "Enable smart web search"}
            >
              <Search size={14} />
              <span>Web</span>
              {isSearchEnabled && <Check size={12} className="text-white" />}
            </button>
          )}

          {/* Text Input (16-18sp/px to prevent Android auto-zoom and ensure comfortable reading) */}
          <input 
            type="text" 
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={attachments.some(a => a.type === 'image') ? "Ask about this image..." : "Message INFRA..."}
            className="flex-1 bg-transparent border-none focus:ring-0 text-[16px] sm:text-[17px] text-white placeholder:text-[#8e918f] py-2 px-1 outline-none min-w-0 font-normal leading-normal"
          />

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Live AI Voice Mode Button */}
            {onOpenLiveVoice && (
              <button
                type="button"
                onClick={onOpenLiveVoice}
                className="w-11 h-11 sm:w-12 sm:h-12 flex items-center justify-center rounded-full bg-[#1F1F24] hover:bg-[#2A2A30] text-[#c4c7c5] hover:text-white border border-white/15 transition-all cursor-pointer active:scale-95 shadow-sm"
                title="Open INFRA Live Voice Conversation"
                aria-label="Open Live Voice Mode"
              >
                <Mic size={22} />
              </button>
            )}

            {/* Live Voice Intelligence — Microphone Speech-to-Text Button (if live modal not directly used) */}
            {!onOpenLiveVoice && (
              <VoiceInputButton
                disabled={isLoading}
                onTranscript={(transcript, isFinal) => {
                  setInput(input ? `${input.trim()} ${transcript}` : transcript);
                }}
              />
            )}

            {/* Send or Stop Generating Button (48-52dp Circular Target) */}
            {isLoading && onStop ? (
              <button
                type="button"
                onClick={onStop}
                className="w-11 h-11 sm:w-12 sm:h-12 bg-white/15 hover:bg-white/25 text-white border border-white/25 rounded-full shadow-lg flex items-center justify-center transition-all hover:scale-105 active:scale-95 cursor-pointer"
                title="Stop generating"
                aria-label="Stop generating"
              >
                <Square size={16} className="fill-white" />
              </button>
            ) : (
              <button 
                type="button"
                onClick={() => handleSend()}
                disabled={isLoading || (!input.trim() && attachments.length === 0)}
                className="w-11 h-11 sm:w-12 sm:h-12 bg-[#9b72cb] text-white rounded-full shadow-lg hover:bg-[#8a5bbd] flex items-center justify-center transition-all disabled:opacity-30 disabled:cursor-not-allowed hover:scale-105 active:scale-95 cursor-pointer shadow-[#9b72cb]/25"
                title="Send message"
                aria-label="Send message"
              >
                <ArrowUp size={22} />
              </button>
            )}
          </div>
        </div>

        {/* Disclaimer footer */}
        <p className="text-[11px] sm:text-xs text-center text-[#8e918f] mt-2.5 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          INFRA can make mistakes. Verify important facts, code, and documents.
        </p>
      </div>
    </div>
  );
};

export default InputBar;
