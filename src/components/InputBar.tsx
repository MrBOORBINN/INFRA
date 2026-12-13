import React, { useRef, useEffect, useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Plus,
  ArrowUp,
  X,
  FileText,
  Search,
  Mic,
  Image as ImageIcon,
  Check,
  RefreshCw,
  FileCode,
  Square,
  Camera,
  Puzzle,
  Sparkles,
  Bot,
  AtSign,
  Upload,
  HardDrive,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { Attachment, ComposerMode } from '../types';
import { processUploadedFile } from '../utils/fileProcessor';
import { infCloudService, CloudFileDoc, formatSiMb } from '../services/infCloudService';
import VoiceInputButton from './chat/VoiceInputButton';
import { InfraIcon, InfraIconName } from './icons/InfraIconSystem';

export interface AtCommandDefinition {
  id: 'thinking' | 'deep_research' | 'study' | 'github' | 'infra';
  tag: string;
  label: string;
  description: string;
  icon: InfraIconName;
  mode: ComposerMode;
}

export const AT_COMMAND_ITEMS: AtCommandDefinition[] = [
  {
    id: 'thinking',
    tag: '@thinking',
    label: 'Thinking',
    description: 'Deep step-by-step reasoning',
    icon: 'thinking',
    mode: 'reasoning',
  },
  {
    id: 'deep_research',
    tag: '@research',
    label: 'Deep Research',
    description: 'Live web search & multi-source synthesis',
    icon: 'deep_research',
    mode: 'deep_research',
  },
  {
    id: 'study',
    tag: '@study',
    label: 'Study',
    description: 'Guided tutoring, analogies & active recall',
    icon: 'study',
    mode: 'study',
  },
  {
    id: 'github',
    tag: '@github',
    label: 'GitHub',
    description: 'Inspect repositories, files & pull requests',
    icon: 'github',
    mode: 'github',
  },
  {
    id: 'infra',
    tag: '@infra',
    label: 'INFRA',
    description: 'Unified INFRA workspace assistant',
    icon: 'infra',
    mode: 'standard',
  },
];

interface InputBarProps {
  input: string;
  setInput: (value: string) => void;
  handleSend: (text?: string) => void;
  isLoading: boolean;
  attachments: Attachment[];
  setAttachments: React.Dispatch<React.SetStateAction<Attachment[]>>;
  isToolsMenuOpen: boolean;
  setIsToolsMenuOpen: (open: boolean) => void;
  isSearchEnabled?: boolean;
  setIsSearchEnabled?: (enabled: boolean) => void;
  thinkHarder: boolean;
  setThinkHarder: (val: boolean) => void;
  composerMode?: ComposerMode;
  setComposerMode?: (mode: ComposerMode) => void;
  onOpenCamera: () => void;
  onOpenPlugins: () => void;
  enterSendsMessage?: boolean;
  currentSessionId?: string | null;
  onOpenLiveVoice?: () => void;
  onStop?: () => void;
  onError?: (message: string) => void;
  activeBot?: { id: string; name: string; accentHex: string } | null;
  onResetBot?: () => void;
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
  isSearchEnabled = true,
  setIsSearchEnabled,
  thinkHarder,
  setThinkHarder,
  composerMode = 'standard',
  setComposerMode,
  onOpenCamera,
  onOpenPlugins,
  enterSendsMessage = true,
  currentSessionId,
  onOpenLiveVoice,
  onStop,
  onError,
  activeBot,
  onResetBot,
}) => {
  const photosInputRef = useRef<HTMLInputElement>(null);
  const filesInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const replaceIndexRef = useRef<number | null>(null);
  const [isAtMenuPinnedOpen, setIsAtMenuPinnedOpen] = useState(false);
  const [atSelectedIndex, setAtSelectedIndex] = useState(0);
  const [isAddFilesOpen, setIsAddFilesOpen] = useState(false);
  const [cloudFiles, setCloudFiles] = useState<CloudFileDoc[]>([]);
  const [cloudSearch, setCloudSearch] = useState('');
  const [cloudLoading, setCloudLoading] = useState(false);

  useEffect(() => {
    if (!isAddFilesOpen) return;
    let active = true;
    setCloudLoading(true);
    infCloudService
      .listUserFiles()
      .then((files) => {
        if (active) setCloudFiles(files);
      })
      .catch(() => {
        if (active) setCloudFiles([]);
      })
      .finally(() => {
        if (active) setCloudLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isAddFilesOpen]);

  const filteredCloudFiles = useMemo(() => {
    const q = cloudSearch.trim().toLowerCase();
    if (!q) return cloudFiles;
    return cloudFiles.filter(
      (f) =>
        f.name.toLowerCase().includes(q) ||
        (f.mimeType || '').toLowerCase().includes(q) ||
        (f.category || '').toLowerCase().includes(q)
    );
  }, [cloudFiles, cloudSearch]);

  const handleAttachCloudFile = (cf: CloudFileDoc) => {
    const alreadyAdded = attachments.some((a) => a.cloudFileId && a.cloudFileId === cf.id);
    if (!alreadyAdded) {
      const nextAtt: Attachment = {
        type: cf.category === 'image' ? 'image' : 'document',
        name: cf.name,
        mimeType: cf.mimeType || 'application/octet-stream',
        data: cf.downloadUrl || '',
        cloudFileId: cf.id,
        storagePath: cf.storagePath,
        downloadUrl: cf.downloadUrl,
        sizeBytes: cf.size,
      };
      setAttachments((prev) => [...prev, nextAtt]);
    }
    setIsAddFilesOpen(false);
  };

  const atTokenMatch = useMemo(() => /(?:^|\s)@([a-z0-9_-]*)$/i.exec(input), [input]);
  const isAtMenuOpen = isAtMenuPinnedOpen || Boolean(atTokenMatch);
  const filteredAtCommands = useMemo(() => {
    const q = (atTokenMatch?.[1] || '').toLowerCase();
    if (!q) return AT_COMMAND_ITEMS;
    const matches = AT_COMMAND_ITEMS.filter(
      (cmd) =>
        cmd.label.toLowerCase().includes(q) ||
        cmd.tag.toLowerCase().includes(q) ||
        cmd.id.toLowerCase().includes(q)
    );
    return matches.length > 0 ? matches : AT_COMMAND_ITEMS;
  }, [atTokenMatch]);

  useEffect(() => {
    setAtSelectedIndex(0);
  }, [atTokenMatch?.[1], isAtMenuOpen]);

  const activeAtCommand = useMemo(
    () => AT_COMMAND_ITEMS.find((cmd) => cmd.mode === composerMode && cmd.id !== 'infra') || null,
    [composerMode]
  );

  const handleSelectAtCommand = (cmd: AtCommandDefinition) => {
    if (atTokenMatch) {
      const stripped = input.replace(/(?:^|\s)@[a-z0-9_-]*$/i, (full) =>
        full.startsWith(' ') ? ' ' : ''
      );
      setInput(stripped.trimStart());
    }
    setIsAtMenuPinnedOpen(false);
    setIsToolsMenuOpen(false);
    setComposerMode?.(cmd.mode);

    if (cmd.id === 'thinking') {
      setThinkHarder(true);
    } else if (cmd.id === 'deep_research') {
      setThinkHarder(false);
      setIsSearchEnabled?.(true);
    } else if (cmd.id === 'infra') {
      setThinkHarder(false);
    } else {
      setThinkHarder(false);
    }
    setTimeout(() => inputRef.current?.focus(), 20);
  };

  useEffect(() => {
    const sessionIdKey = currentSessionId || 'general';
    const savedDraft =
      localStorage.getItem(`infra_draft_${sessionIdKey}`) ||
      localStorage.getItem(`infbott_draft_${sessionIdKey}`);
    if (savedDraft !== null && savedDraft !== undefined) {
      setInput(savedDraft);
    } else {
      setInput('');
    }
  }, [currentSessionId, setInput]);

  useEffect(() => {
    const sessionIdKey = currentSessionId || 'general';
    try {
      localStorage.setItem(`infra_draft_${sessionIdKey}`, input);
    } catch {}
  }, [input, currentSessionId]);

  const handleSelectedFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;

    if (replaceIndexRef.current !== null) {
      const file = fileList[0];
      const result = await processUploadedFile(file);
      if (result.error) {
        onError?.(result.error);
      } else if (result.attachment) {
        const replaceIdx = replaceIndexRef.current;
        try {
          const uploadRec = await infCloudService.enqueueUpload(file, {
            sessionId: currentSessionId || undefined,
          });
          const enriched: Attachment = {
            ...result.attachment,
            cloudFileId: uploadRec.id,
            storagePath: uploadRec.storagePath,
            downloadUrl: uploadRec.downloadUrl,
            sizeBytes: file.size,
          };
          setAttachments((prev) => prev.map((a, i) => (i === replaceIdx ? enriched : a)));
        } catch (uploadErr: any) {
          onError?.(uploadErr?.message || `Failed to queue "${file.name}" for Private Cloud.`);
        }
      }
      replaceIndexRef.current = null;
    } else {
      for (const file of Array.from(fileList)) {
        const result = await processUploadedFile(file);
        if (result.error) {
          onError?.(result.error);
        } else if (result.attachment) {
          try {
            const uploadRec = await infCloudService.enqueueUpload(file, {
              sessionId: currentSessionId || undefined,
            });
            const enriched: Attachment = {
              ...result.attachment,
              cloudFileId: uploadRec.id,
              storagePath: uploadRec.storagePath,
              downloadUrl: uploadRec.downloadUrl,
              sizeBytes: file.size,
            };
            setAttachments((prev) => [...prev, enriched]);
          } catch (uploadErr: any) {
            onError?.(uploadErr?.message || `Failed to queue "${file.name}" for Private Cloud.`);
          }
        }
      }
    }

    if (photosInputRef.current) photosInputRef.current.value = '';
    if (filesInputRef.current) filesInputRef.current.value = '';
  };

  const removeAttachment = (index: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== index));
  };

  const handleReplaceImage = (index: number) => {
    replaceIndexRef.current = index;
    photosInputRef.current?.click();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isAtMenuOpen && filteredAtCommands.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setAtSelectedIndex((prev) => (prev + 1) % filteredAtCommands.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setAtSelectedIndex((prev) => (prev - 1 + filteredAtCommands.length) % filteredAtCommands.length);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setIsAtMenuPinnedOpen(false);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && atTokenMatch)) {
        e.preventDefault();
        const chosen = filteredAtCommands[atSelectedIndex] || filteredAtCommands[0];
        if (chosen) handleSelectAtCommand(chosen);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && enterSendsMessage) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="p-3 sm:p-4 bg-gradient-to-t from-[#000000] via-[#000000]/95 to-transparent relative">
      {/* Hidden Pickers for Photos & Files */}
      <input
        type="file"
        ref={photosInputRef}
        onChange={(e) => handleSelectedFiles(e.target.files)}
        multiple
        accept="image/*"
        className="hidden"
      />
      <input
        type="file"
        ref={filesInputRef}
        onChange={(e) => handleSelectedFiles(e.target.files)}
        multiple
        accept="application/pdf,.doc,.docx,.zip,.rar,.txt,.csv,.json,.js,.ts,.tsx,.jsx,.py,.html,.css,.sql,.sh,.md,.yaml,.yml,video/*,audio/*"
        className="hidden"
      />

      <div className="max-w-3xl mx-auto">
        {/* Active Command / Think Harder / Specialist Bot Indicators */}
        <AnimatePresence>
          {(thinkHarder || activeAtCommand || (activeBot && activeBot.id !== 'infra-assistant')) && (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 6 }}
              className="flex flex-wrap items-center justify-start gap-2 mb-2 px-1"
            >
              {activeBot && activeBot.id !== 'infra-assistant' && (
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-xl bg-[#141418] border border-white/15 text-xs font-medium text-white">
                  <Bot size={13} style={{ color: activeBot.accentHex }} />
                  <span>{activeBot.name}</span>
                  {onResetBot && (
                    <button
                      type="button"
                      onClick={onResetBot}
                      className="p-0.5 rounded hover:bg-white/10 text-[#9a9aa2] hover:text-white cursor-pointer"
                      aria-label="Reset to default assistant"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              )}
              {activeAtCommand && (
                <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-xl bg-[#141418] border border-white/15 text-xs font-semibold text-white">
                  <InfraIcon name={activeAtCommand.icon} size="xs" />
                  <span>{activeAtCommand.label}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setComposerMode?.('standard');
                      if (activeAtCommand.id === 'thinking') setThinkHarder(false);
                    }}
                    className="p-0.5 rounded hover:bg-white/10 text-[#9a9aa2] hover:text-white cursor-pointer"
                    aria-label={`Disable ${activeAtCommand.label} mode`}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
              {thinkHarder && (!activeAtCommand || activeAtCommand.id !== 'thinking') && (
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-xl bg-[#8b5cf6]/15 border border-[#8b5cf6]/35 text-xs font-semibold text-purple-200">
                  <Sparkles size={13} className="text-[#8b5cf6]" />
                  <span>Think Harder Active</span>
                  <button
                    type="button"
                    onClick={() => setThinkHarder(false)}
                    className="p-0.5 rounded hover:bg-white/10 text-purple-300 hover:text-white cursor-pointer"
                    aria-label="Turn off Think Harder"
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Attachment preview cards */}
        <AnimatePresence>
          {attachments.length > 0 && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 10 }}
              className="flex flex-wrap gap-2.5 mb-2.5 p-2 bg-[#141416] rounded-2xl border border-white/10 backdrop-blur-md"
            >
              {attachments.map((att, idx) => (
                <div
                  key={`att-${idx}-${att.name}`}
                  className="relative group bg-[#1e1e22] rounded-xl overflow-hidden border border-white/10 flex items-center p-1.5 gap-2 shadow-md"
                >
                  {att.type === 'image' && att.data ? (
                    <div className="relative w-12 h-12 rounded-lg overflow-hidden bg-black/60 shrink-0 border border-white/10">
                      <img
                        src={att.data}
                        alt={att.name || 'Uploaded image'}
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

                  <div className="flex items-center gap-1 pl-1 border-l border-white/10">
                    {att.type === 'image' && (
                      <button
                        type="button"
                        onClick={() => handleReplaceImage(idx)}
                        className="p-1.5 rounded-md hover:bg-[#383838] text-[#A0A0A0] hover:text-white transition-colors cursor-pointer"
                        title="Replace image"
                      >
                        <RefreshCw size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => removeAttachment(idx)}
                      className="p-1.5 rounded-md hover:bg-red-500/20 text-[#A0A0A0] hover:text-red-400 transition-colors cursor-pointer"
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

        {/* Input Card + Animated 5-Tool Menu & @ Command Menu */}
        <div className="min-h-[64px] sm:min-h-[70px] bg-[#141416] rounded-[32px] px-3 sm:px-4 py-2 flex items-center gap-2 sm:gap-2.5 shadow-2xl border border-[#2c2c32] relative">
          {/* Interactive @ Command Popup */}
          <AnimatePresence>
            {isAtMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setIsAtMenuPinnedOpen(false)}
                />
                <motion.div
                  initial={{ opacity: 0, y: 10, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 10, scale: 0.97 }}
                  transition={{ duration: 0.14 }}
                  role="listbox"
                  aria-label="INFRA @ Command Menu"
                  className="absolute bottom-full left-0 sm:left-3 mb-3 w-[min(92vw,340px)] p-2 rounded-2xl bg-[#141416]/98 backdrop-blur-2xl border border-white/15 shadow-2xl z-50 space-y-1"
                >
                  <div className="px-2.5 py-1 flex items-center justify-between">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-[#8e918f]">
                      @ Commands
                    </span>
                    <span className="text-[10px] font-mono text-[#71717a]">Tap or Enter</span>
                  </div>
                  {filteredAtCommands.map((cmd, idx) => {
                    const isActiveMode =
                      (cmd.id === 'infra' && composerMode === 'standard' && !thinkHarder) ||
                      (cmd.id !== 'infra' && composerMode === cmd.mode);
                    const isHighlighted = idx === atSelectedIndex;
                    return (
                      <button
                        key={cmd.id}
                        type="button"
                        role="option"
                        aria-selected={isActiveMode}
                        onClick={() => handleSelectAtCommand(cmd)}
                        onMouseEnter={() => setAtSelectedIndex(idx)}
                        className={cn(
                          'w-full min-h-[46px] flex items-center justify-between gap-3 px-2.5 py-2 rounded-xl text-left transition-colors cursor-pointer',
                          isActiveMode
                            ? 'bg-[#4285f4]/15 border border-[#4285f4]/35'
                            : isHighlighted
                            ? 'bg-white/10'
                            : 'hover:bg-white/10'
                        )}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <InfraIcon name={cmd.icon} size="sm" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-semibold text-white">{cmd.label}</span>
                              <span className="text-[10px] font-mono text-[#8e918f]">{cmd.tag}</span>
                            </div>
                            <div className="text-[11px] text-[#8e918f] truncate">{cmd.description}</div>
                          </div>
                        </div>
                        {isActiveMode && <Check size={14} className="text-[#4285f4] shrink-0" />}
                      </button>
                    );
                  })}
                </motion.div>
              </>
            )}
          </AnimatePresence>

          {/* Interactive Tools Menu Trigger */}
          <div className="relative shrink-0">
            <button
              type="button"
              onClick={() => {
                setIsAtMenuPinnedOpen(false);
                setIsToolsMenuOpen(!isToolsMenuOpen);
              }}
              className={cn(
                'w-11 h-11 sm:w-12 sm:h-12 flex items-center justify-center rounded-full transition-all cursor-pointer active:scale-95',
                isToolsMenuOpen
                  ? 'bg-[#4285f4] text-white rotate-45'
                  : 'bg-[#1f1f24] hover:bg-[#2a2a30] text-[#c4c7c5] hover:text-white'
              )}
              title="Open INFRA Tools (Camera, Photos, Files, Plugins, Think Harder)"
              aria-label="Open INFRA Tools"
              aria-expanded={isToolsMenuOpen}
            >
              <Plus size={20} />
            </button>

            <AnimatePresence>
              {isToolsMenuOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setIsToolsMenuOpen(false)} />
                  <motion.div
                    initial={{ opacity: 0, y: 10, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 10, scale: 0.96 }}
                    transition={{ duration: 0.16 }}
                    className="absolute bottom-full left-0 mb-3 w-64 p-2 rounded-2xl bg-[#141416]/98 backdrop-blur-2xl border border-white/15 shadow-2xl z-50 space-y-1"
                  >
                    <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-[#8e918f]">
                      INFRA Tools
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setIsToolsMenuOpen(false);
                        onOpenCamera();
                      }}
                      className="w-full min-h-[44px] flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-white/10 text-left transition-colors cursor-pointer"
                    >
                      <div className="w-8 h-8 rounded-lg bg-[#4285f4]/15 text-[#4285f4] flex items-center justify-center shrink-0">
                        <Camera size={16} />
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-white">Camera</div>
                        <div className="text-[10px] text-[#8e918f]">Capture photo directly</div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setIsToolsMenuOpen(false);
                        replaceIndexRef.current = null;
                        photosInputRef.current?.click();
                      }}
                      className="w-full min-h-[44px] flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-white/10 text-left transition-colors cursor-pointer"
                    >
                      <div className="w-8 h-8 rounded-lg bg-pink-500/15 text-pink-400 flex items-center justify-center shrink-0">
                        <ImageIcon size={16} />
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-white">Photos</div>
                        <div className="text-[10px] text-[#8e918f]">Upload one or more images</div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setIsToolsMenuOpen(false);
                        setCloudSearch('');
                        setIsAddFilesOpen(true);
                      }}
                      className="w-full min-h-[44px] flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-white/10 text-left transition-colors cursor-pointer"
                    >
                      <div className="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
                        <FileText size={16} />
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-white">Add files</div>
                        <div className="text-[10px] text-[#8e918f]">Device upload, media &amp; cloud files</div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setIsToolsMenuOpen(false);
                        onOpenPlugins();
                      }}
                      className="w-full min-h-[44px] flex items-center gap-3 px-3 py-2 rounded-xl hover:bg-white/10 text-left transition-colors cursor-pointer"
                    >
                      <div className="w-8 h-8 rounded-lg bg-[#22d3ee]/15 text-[#22d3ee] flex items-center justify-center shrink-0">
                        <Puzzle size={16} />
                      </div>
                      <div>
                        <div className="text-xs font-semibold text-white">Plugins</div>
                        <div className="text-[10px] text-[#8e918f]">Toggle active capabilities</div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setThinkHarder(!thinkHarder);
                        setIsToolsMenuOpen(false);
                      }}
                      className={cn(
                        'w-full min-h-[44px] flex items-center justify-between gap-2 px-3 py-2 rounded-xl text-left transition-colors cursor-pointer',
                        thinkHarder ? 'bg-[#8b5cf6]/20 border border-[#8b5cf6]/35' : 'hover:bg-white/10'
                      )}
                    >
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-lg bg-[#8b5cf6]/20 text-[#8b5cf6] flex items-center justify-center shrink-0">
                          <Sparkles size={16} />
                        </div>
                        <div>
                          <div className="text-xs font-semibold text-white">Think Harder</div>
                          <div className="text-[10px] text-[#8e918f]">Deep step-by-step reasoning</div>
                        </div>
                      </div>
                      {thinkHarder && <Check size={14} className="text-[#8b5cf6]" />}
                    </button>
                  </motion.div>
                </>
              )}
            </AnimatePresence>
          </div>

          {/* @ Command Menu Trigger */}
          <button
            type="button"
            onClick={() => {
              setIsToolsMenuOpen(false);
              setIsAtMenuPinnedOpen((prev) => !prev);
            }}
            className={cn(
              'w-10 h-10 sm:w-10 sm:h-10 flex items-center justify-center rounded-full transition-all border shrink-0 cursor-pointer active:scale-95',
              isAtMenuOpen || activeAtCommand
                ? 'bg-[#4285f4]/20 border-[#4285f4]/40 text-white'
                : 'bg-[#1f1f24] hover:bg-[#2a2a30] border-transparent text-[#c4c7c5] hover:text-white'
            )}
            title="Open @ Command Menu (Thinking, Deep Research, Study, GitHub, INFRA)"
            aria-label="Open @ Command Menu"
            aria-expanded={isAtMenuOpen}
          >
            <AtSign size={17} />
          </button>

          {/* Web Research Toggle */}
          {setIsSearchEnabled && (
            <button
              type="button"
              onClick={() => setIsSearchEnabled(!isSearchEnabled)}
              className={cn(
                'hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold transition-all border shrink-0 min-h-[38px] cursor-pointer',
                isSearchEnabled
                  ? 'bg-white/10 text-white border-white/25'
                  : 'bg-[#1F1F22] text-[#A0A0A0] border-transparent hover:text-white'
              )}
              title={
                isSearchEnabled
                  ? 'Smart Web Search: ON (runs automatically when live facts are needed)'
                  : 'Smart Web Search: OFF'
              }
              aria-label={isSearchEnabled ? 'Disable smart web search' : 'Enable smart web search'}
            >
              <Search size={14} />
              <span>Web</span>
              {isSearchEnabled && <Check size={12} className="text-[#22d3ee]" />}
            </button>
          )}

          {/* Message Input */}
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={
              attachments.some((a) => a.type === 'image')
                ? 'Ask about this image...'
                : activeAtCommand?.id === 'study'
                ? 'Ask Study Tutor a question or topic...'
                : activeAtCommand?.id === 'github'
                ? 'Paste GitHub repo URL or ask about your repos...'
                : activeAtCommand?.id === 'deep_research'
                ? 'Enter a topic for Deep Research...'
                : thinkHarder
                ? 'Ask INFRA with deep reasoning...'
                : activeBot && activeBot.id !== 'infra-assistant'
                ? `Message ${activeBot.name}...`
                : 'Message INFRA or type @ for commands...'
            }
            className="flex-1 bg-transparent border-none focus:ring-0 text-[16px] sm:text-[17px] text-white placeholder:text-[#8e918f] py-2 px-1 outline-none min-w-0 font-normal leading-normal"
          />

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {onOpenLiveVoice && (
              <button
                type="button"
                onClick={onOpenLiveVoice}
                className="w-11 h-11 sm:w-12 sm:h-12 flex items-center justify-center rounded-full bg-[#1F1F24] hover:bg-[#2A2A30] text-[#c4c7c5] hover:text-white border border-white/15 transition-all cursor-pointer active:scale-95 shadow-sm"
                title="Open INFRA Live Voice Conversation"
                aria-label="Open Live Voice Mode"
              >
                <Mic size={20} />
              </button>
            )}

            {!onOpenLiveVoice && (
              <VoiceInputButton
                disabled={isLoading}
                onTranscript={(transcript) => {
                  setInput(input ? `${input.trim()} ${transcript}` : transcript);
                }}
              />
            )}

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
                className="w-11 h-11 sm:w-12 sm:h-12 bg-[#4285f4] text-white rounded-full shadow-lg hover:bg-[#3b78e7] flex items-center justify-center transition-all disabled:opacity-30 disabled:cursor-not-allowed hover:scale-105 active:scale-95 cursor-pointer"
                title="Send message"
                aria-label="Send message"
              >
                <ArrowUp size={21} />
              </button>
            )}
          </div>
        </div>

        <p className="text-[11px] sm:text-xs text-center text-[#8e918f] mt-2.5 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          INFRA can make mistakes. Verify important facts, code, and documents.
        </p>
      </div>

      {/* Add Files Modal Sheet */}
      <AnimatePresence>
        {isAddFilesOpen && (
          <div className="fixed inset-0 z-[130] flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 24 }}
              transition={{ duration: 0.18 }}
              className="w-full sm:max-w-md bg-[#141416] border border-[#26262a] rounded-t-3xl sm:rounded-3xl p-5 space-y-4 shadow-2xl max-h-[85vh] flex flex-col"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-white">Add files</h3>
                  <p className="text-[11px] text-zinc-400">Upload from device or attach from your Private Cloud</p>
                </div>
                <button
                  type="button"
                  onClick={() => setIsAddFilesOpen(false)}
                  className="min-h-[38px] min-w-[38px] rounded-xl hover:bg-[#1c1c20] text-zinc-400 hover:text-white flex items-center justify-center cursor-pointer"
                  aria-label="Close Add files"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setIsAddFilesOpen(false);
                    replaceIndexRef.current = null;
                    filesInputRef.current?.click();
                  }}
                  className="min-h-[52px] p-3 rounded-2xl bg-[#0c0c0e] hover:bg-[#1c1c20] border border-[#26262a] flex items-center gap-2.5 text-left transition-colors cursor-pointer"
                >
                  <div className="w-9 h-9 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
                    <Upload size={16} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white truncate">Device Files</div>
                    <div className="text-[10px] text-zinc-400 truncate">PDF, Docs, Code</div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setIsAddFilesOpen(false);
                    replaceIndexRef.current = null;
                    photosInputRef.current?.click();
                  }}
                  className="min-h-[52px] p-3 rounded-2xl bg-[#0c0c0e] hover:bg-[#1c1c20] border border-[#26262a] flex items-center gap-2.5 text-left transition-colors cursor-pointer"
                >
                  <div className="w-9 h-9 rounded-xl bg-pink-500/15 text-pink-400 flex items-center justify-center shrink-0">
                    <ImageIcon size={16} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-white truncate">Photos &amp; Media</div>
                    <div className="text-[10px] text-zinc-400 truncate">Images &amp; scans</div>
                  </div>
                </button>
              </div>

              <div className="space-y-2 flex-1 min-h-0 flex flex-col">
                <div className="relative">
                  <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="text"
                    value={cloudSearch}
                    onChange={(e) => setCloudSearch(e.target.value)}
                    placeholder="Search your uploaded cloud files..."
                    className="w-full h-10 pl-9 pr-8 rounded-xl bg-[#0c0c0e] border border-[#26262a] text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
                  />
                  {cloudSearch && (
                    <button
                      type="button"
                      onClick={() => setCloudSearch('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white cursor-pointer"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>

                <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-500 px-1 pt-1">
                  Recent Cloud Files ({filteredCloudFiles.length})
                </div>

                <div className="flex-1 overflow-y-auto custom-scrollbar bg-[#0c0c0e] border border-[#26262a] rounded-2xl divide-y divide-[#26262a] min-h-[140px] max-h-60">
                  {cloudLoading ? (
                    <div className="p-6 text-center text-xs text-zinc-500">Loading cloud files...</div>
                  ) : filteredCloudFiles.length === 0 ? (
                    <div className="p-6 text-center space-y-1.5">
                      <HardDrive size={18} className="mx-auto text-zinc-600" />
                      <p className="text-xs text-zinc-500">
                        {cloudFiles.length === 0 ? 'No cloud files uploaded yet.' : 'No matching cloud files.'}
                      </p>
                    </div>
                  ) : (
                    filteredCloudFiles.slice(0, 20).map((cf) => (
                      <button
                        key={cf.id}
                        type="button"
                        onClick={() => handleAttachCloudFile(cf)}
                        className="w-full min-h-[48px] px-3.5 py-2.5 flex items-center justify-between gap-3 hover:bg-[#1c1c20] text-left transition-colors cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-white truncate">{cf.name}</div>
                          <div className="text-[10px] font-mono text-zinc-400 truncate">
                            {formatSiMb(cf.size)} · {cf.mimeType || 'file'}
                          </div>
                        </div>
                        <span className="px-2.5 py-1 rounded-lg bg-[#4285f4]/15 border border-[#4285f4]/30 text-[11px] font-semibold text-[#60a5fa] shrink-0">
                          Attach
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default InputBar;
