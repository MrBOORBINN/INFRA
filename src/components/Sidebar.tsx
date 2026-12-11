import React from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Plus,
  Search,
  Bot,
  Trash2,
  Image as ImageIcon,
  HelpCircle,
  Settings,
  ChevronRight,
  Zap,
  X,
  Brain,
  Check,
  Code,
  Code2,
  Highlighter,
  FileSearch,
  Cpu,
  Eye,
  Globe,
  Flame,
  Sparkles,
} from 'lucide-react';
import { cn } from '../lib/utils';
import {
  INFRA_MODEL_CATALOG,
  InfraModelId,
  ModelType,
  normalizeClientModelType,
} from '../services/infBrainService';
import { sanitizeImageSrc } from '../utils/safeUrl';
import InfraLogo from './InfraLogo';

function getModelIcon(id: InfraModelId) {
  switch (id) {
    case 'atom':
      return <Brain size={17} className="text-white" />;
    case 'volt':
      return <Zap size={17} className="text-[#4285f4]" />;
    case 'turbo':
      return <Flame size={17} className="text-amber-400" />;
    case 'core':
      return <Cpu size={17} className="text-[#8b5cf6]" />;
    case 'apex':
      return <Sparkles size={17} className="text-purple-400" />;
    case 'code':
      return <Code2 size={17} className="text-emerald-400" />;
    case 'vision':
      return <Eye size={17} className="text-pink-400" />;
    case 'research':
      return <Globe size={17} className="text-[#22d3ee]" />;
  }
}

export const ModelSelector = ({
  currentModel,
  onSelect,
  isOpen,
  onToggle,
}: {
  currentModel: ModelType;
  onSelect: (m: ModelType) => void;
  isOpen: boolean;
  onToggle: () => void;
}) => {
  const activeTier = normalizeClientModelType(currentModel);
  const activeMeta =
    INFRA_MODEL_CATALOG.find((m) => m.id === activeTier) || INFRA_MODEL_CATALOG[0];

  return (
    <div className="relative">
      <button
        type="button"
        onClick={onToggle}
        className="flex items-center gap-2 px-2.5 py-1.5 rounded-xl hover:bg-white/5 transition-colors text-sm font-semibold cursor-pointer min-h-[40px]"
        title="Select INFRA AI Model"
        aria-label="Select INFRA AI Model"
        aria-expanded={isOpen}
      >
        <InfraLogo size="xs" />
        <span className="text-[#e3e3e3] tracking-wide font-bold">INFRA</span>
        <span
          className="text-xs font-semibold px-1.5 py-0.5 rounded-md bg-white/10"
          style={{ color: activeMeta.accentHex }}
        >
          {activeMeta.shortName}
        </span>
        <ChevronRight
          size={14}
          className={cn('text-[#8e918f] transition-transform duration-200', isOpen && 'rotate-90')}
        />
      </button>

      <AnimatePresence>
        {isOpen && (
          <>
            <div className="fixed inset-0 z-40" onClick={onToggle} />
            <motion.div
              initial={{ opacity: 0, y: 8, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 8, scale: 0.98 }}
              transition={{ duration: 0.16 }}
              className="absolute top-full left-0 mt-2 w-[310px] sm:w-[340px] max-w-[calc(100vw-24px)] p-2 rounded-2xl bg-[#141416]/98 backdrop-blur-2xl border border-white/15 z-50 shadow-2xl space-y-1 max-h-[75vh] overflow-y-auto custom-scrollbar"
            >
              <div className="px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-[#8e918f]">
                INFRA Models
              </div>
              {INFRA_MODEL_CATALOG.map((model) => {
                const isSelected = activeTier === model.id;
                return (
                  <button
                    key={model.id}
                    type="button"
                    onClick={() => {
                      onSelect(model.id);
                      onToggle();
                    }}
                    className={cn(
                      'w-full flex items-center justify-between gap-2.5 p-2.5 rounded-xl transition-all cursor-pointer text-left',
                      isSelected
                        ? 'bg-white/10 border border-white/15'
                        : 'hover:bg-white/5 border border-transparent'
                    )}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-xl bg-black/60 border border-white/10 flex items-center justify-center shrink-0 mt-0.5">
                        {getModelIcon(model.id)}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-xs font-bold text-white">{model.name}</span>
                          <span
                            className="text-[10px] font-medium"
                            style={{ color: model.accentHex }}
                          >
                            {model.tagline}
                          </span>
                          <span className="text-[10px] font-mono text-[#7a7a85] tabular-nums">
                            {model.speedLabel}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#8e918f] leading-snug mt-0.5 line-clamp-2">
                          {model.description}
                        </p>
                      </div>
                    </div>
                    {isSelected && (
                      <Check size={15} className="shrink-0" style={{ color: model.accentHex }} />
                    )}
                  </button>
                );
              })}
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </div>
  );
};

const Sidebar = ({
  isOpen,
  onClose,
  sessions,
  currentSessionId,
  onSwitchSession,
  onNewChat,
  onDeleteSession,
  onOpenProfile,
  onOpenBackground,
  onOpenHelp,
  onOpenNotebook,
  notebookCount,
  onOpenBots,
  activeBotName,
  onAction,
  user,
}: {
  isOpen: boolean;
  onClose: () => void;
  sessions: any[];
  currentSessionId: string | null;
  onSwitchSession: (id: string) => void;
  onNewChat: () => void;
  onDeleteSession: (id: string) => void;
  onOpenProfile: () => void;
  onOpenBackground: () => void;
  onOpenHelp: () => void;
  onOpenDrive?: () => void;
  onOpenCalendar?: () => void;
  onOpenVoiceSettings?: () => void;
  onOpenNotebook?: () => void;
  notebookCount?: number;
  onOpenBots?: () => void;
  activeBotName?: string;
  onAction: (action: string) => void;
  user: any;
}) => (
  <>
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={onClose}
          className="fixed inset-0 bg-black/40 backdrop-blur-sm z-40 lg:hidden cursor-pointer"
        />
      )}
    </AnimatePresence>

    <motion.div
      initial={false}
      animate={{ x: isOpen ? 0 : -270 }}
      className={cn(
        'fixed lg:relative inset-y-0 left-0 w-[270px] bg-[#000000] border-r border-[#414141] z-50 flex flex-col transition-all duration-300 ease-in-out shadow-2xl lg:shadow-none',
        !isOpen && 'lg:w-0 lg:opacity-0 lg:pointer-events-none'
      )}
    >
      <div className="p-3 flex flex-col h-full bg-[#000000]">
        <div className="flex items-center justify-between gap-2 px-1 pb-3 mb-2 border-b border-white/10">
          <InfraLogo size="sm" showWordmark />
          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl hover:bg-[#1A1A1A] text-[#A0A0A0] hover:text-white transition-colors lg:hidden cursor-pointer"
            title="Close sidebar"
            aria-label="Close sidebar"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex items-center gap-2 mb-2.5">
          <button
            type="button"
            onClick={onNewChat}
            className="flex-1 min-h-[44px] flex items-center justify-center gap-2 p-2.5 rounded-xl bg-[#141416] border border-[#323238] hover:bg-[#1c1c20] transition-all text-sm font-medium text-white shadow-sm cursor-pointer"
            title="Start new conversation"
            aria-label="Start new conversation"
          >
            <Plus size={16} className="text-white" />
            <span>New conversation</span>
          </button>
        </div>

        {onOpenNotebook && (
          <button
            type="button"
            onClick={onOpenNotebook}
            className="flex items-center justify-between w-full p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/20 hover:bg-amber-500/20 transition-all text-xs font-semibold text-amber-300 mb-3 group cursor-pointer"
          >
            <div className="flex items-center gap-2.5">
              <Highlighter size={15} className="text-amber-400 group-hover:scale-110 transition-transform" />
              <span>Personal Notebook</span>
            </div>
            {(notebookCount || 0) > 0 && (
              <span className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-amber-400/20 text-amber-300 border border-amber-400/30">
                {notebookCount}
              </span>
            )}
          </button>
        )}

        <div className="flex-1 overflow-y-auto space-y-1 custom-scrollbar pr-1">
          <div className="space-y-1 mb-4 pb-3 border-b border-white/5">
            <div className="text-[10px] font-bold text-[#8e918f] uppercase tracking-wider px-2 mb-1">
              Quick Actions
            </div>
            {onOpenBots && (
              <button
                type="button"
                onClick={onOpenBots}
                className="flex items-center justify-between gap-2 w-full p-2 rounded-lg hover:bg-white/5 transition-colors text-xs text-white cursor-pointer"
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Bot size={14} className="text-[#4285f4] shrink-0" />
                  <span className="truncate">INFRA Bots</span>
                </span>
                {activeBotName && (
                  <span className="text-[10px] text-[#8e918f] truncate max-w-[95px]">
                    {activeBotName}
                  </span>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => onAction('Deep Research')}
              className="flex items-center gap-3 w-full p-2 rounded-lg hover:bg-white/5 transition-colors text-xs text-[#c4c7c5] hover:text-white cursor-pointer"
            >
              <Search size={14} className="text-[#22d3ee]" />
              <span>Live Web Research</span>
            </button>
            <button
              type="button"
              onClick={() => onAction('Code & Game Dev')}
              className="flex items-center gap-3 w-full p-2 rounded-lg hover:bg-white/5 transition-colors text-xs text-[#c4c7c5] hover:text-white cursor-pointer"
            >
              <Code size={14} className="text-emerald-400" />
              <span>Coding &amp; Games</span>
            </button>
            <button
              type="button"
              onClick={() => onAction('Analyze Document')}
              className="flex items-center gap-3 w-full p-2 rounded-lg hover:bg-white/5 transition-colors text-xs text-[#c4c7c5] hover:text-white cursor-pointer"
            >
              <FileSearch size={14} className="text-pink-400" />
              <span>Vision &amp; Files</span>
            </button>
          </div>

          <div className="text-[10px] font-bold text-[#8e918f] uppercase tracking-wider px-2 mb-2">
            Recent Chats
          </div>
          {sessions.length === 0 ? (
            <div className="text-xs text-[#8e918f] px-2 py-3 text-center">No conversations yet</div>
          ) : (
            sessions
              .filter((session, index, self) => index === self.findIndex((s) => s.id === session.id))
              .map((session, sIdx) => (
                <div
                  key={`sidebar-session-${session.id || sIdx}-${sIdx}`}
                  className={cn(
                    'group flex items-center justify-between p-2 rounded-xl cursor-pointer transition-all text-xs min-h-[40px]',
                    currentSessionId === session.id
                      ? 'bg-white/10 text-white font-medium shadow-sm'
                      : 'text-[#c4c7c5] hover:bg-white/5'
                  )}
                  onClick={() => onSwitchSession(session.id)}
                >
                  <div className="flex items-center gap-2.5 truncate flex-1 min-w-0">
                    <Bot
                      size={13}
                      className={cn(
                        'shrink-0',
                        currentSessionId === session.id ? 'text-[#4285f4]' : 'text-[#8e918f]'
                      )}
                    />
                    <span className="truncate">{session.title || 'New Conversation'}</span>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteSession(session.id);
                    }}
                    className="opacity-0 group-hover:opacity-100 p-1.5 hover:bg-red-500/20 hover:text-red-400 rounded-md transition-all shrink-0 ml-1 cursor-pointer"
                    title="Delete chat"
                    aria-label="Delete conversation"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              ))
          )}
        </div>

        <div className="mt-auto pt-3 border-t border-[#414141] space-y-1">
          <button
            type="button"
            onClick={onOpenBackground}
            className="flex items-center gap-3 w-full p-2 rounded-lg hover:bg-[#1A1A1A] transition-colors text-xs text-[#A0A0A0] hover:text-white cursor-pointer"
          >
            <ImageIcon size={15} className="text-[#A0A0A0]" />
            <span>Appearance &amp; Canvas</span>
          </button>
          <button
            type="button"
            onClick={onOpenHelp}
            className="flex items-center gap-3 w-full p-2 rounded-lg hover:bg-[#1A1A1A] transition-colors text-xs text-[#A0A0A0] hover:text-white cursor-pointer"
          >
            <HelpCircle size={15} className="text-[#A0A0A0]" />
            <span>Help &amp; About INFRA</span>
          </button>
          <button
            type="button"
            onClick={onOpenProfile}
            className="flex items-center gap-2.5 w-full p-2.5 rounded-xl bg-[#111111] hover:bg-[#1A1A1A] transition-colors text-xs text-white mt-1 border border-[#414141] cursor-pointer"
            title="Open Settings"
          >
            <div className="w-6 h-6 rounded-full bg-[#2C2C2C] border border-[#414141] flex items-center justify-center text-[10px] font-bold overflow-hidden shrink-0">
              {(() => {
                const avatarSrc = sanitizeImageSrc(user?.avatarUrl || user?.photoURL || user?.avatar_url);
                return avatarSrc ? (
                  <img src={avatarSrc} alt="Avatar" className="w-full h-full object-cover" />
                ) : (
                  (user?.displayName || user?.full_name || user?.email || 'U')[0]?.toUpperCase()
                );
              })()}
            </div>
            <span className="truncate font-semibold flex-1 text-left">
              {user?.displayName || user?.full_name || user?.email || 'Settings & Profile'}
            </span>
            <Settings size={14} className="text-[#A0A0A0] shrink-0" />
          </button>
        </div>
      </div>
    </motion.div>
  </>
);

export default Sidebar;
