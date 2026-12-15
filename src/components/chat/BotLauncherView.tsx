import React, { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Bot,
  Sparkles,
  Zap,
  Code2,
  Cpu,
  Globe,
  Eye,
  PenLine,
  Gamepad2,
  Plus,
  Check,
  Trash2,
  X,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import {
  INFRA_MODEL_CATALOG,
  InfraModelId,
  ModelType,
} from '../../services/infBrainService';
import { InfraBotMeta } from '../../services/infraBots';
import InfraLogo from '../InfraLogo';

export function BotGlyph({
  icon,
  accentHex,
  size = 16,
}: {
  icon: InfraBotMeta['icon'];
  accentHex?: string;
  size?: number;
}) {
  const style = accentHex ? { color: accentHex } : undefined;
  switch (icon) {
    case 'zap':
      return <Zap size={size} style={style} />;
    case 'code':
      return <Code2 size={size} style={style} />;
    case 'cpu':
      return <Cpu size={size} style={style} />;
    case 'globe':
      return <Globe size={size} style={style} />;
    case 'eye':
      return <Eye size={size} style={style} />;
    case 'pen':
      return <PenLine size={size} style={style} />;
    case 'gamepad':
      return <Gamepad2 size={size} style={style} />;
    case 'sparkles':
    default:
      return <Sparkles size={size} style={style} />;
  }
}

export function getTimeOfDayGreeting(hour: number = new Date().getHours()): string {
  if (hour >= 5 && hour < 12) return 'Good Morning';
  if (hour >= 12 && hour < 14) return 'Good Noon';
  if (hour >= 14 && hour < 17) return 'Good Afternoon';
  if (hour >= 17 && hour < 21) return 'Good Evening';
  return 'Good Night';
}

interface BotLauncherViewProps {
  userName?: string;
  bots?: InfraBotMeta[];
  activeBot?: InfraBotMeta;
  modelType?: ModelType;
  onSelectModel?: (m: InfraModelId) => void;
  onSelectBot?: (bot: InfraBotMeta) => void;
  onPickPrompt?: (prompt: string) => void;
  onCreateCustomBot?: (draft: {
    name: string;
    tagline: string;
    defaultModel: InfraModelId;
    systemDirective: string;
    thinkHarder?: boolean;
  }) => void;
  onDeleteCustomBot?: (botId: string) => void;
  onOpenBotsModal?: () => void;
}

export const BotLauncherView: React.FC<BotLauncherViewProps> = ({ userName }) => {
  const greeting = getTimeOfDayGreeting();
  const cleanName = (userName || '').trim();

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.35, ease: 'easeOut' }}
      className="min-h-[58vh] flex flex-col items-center justify-center text-center px-4 py-12"
    >
      <div className="flex flex-col items-center space-y-5 max-w-lg">
        <InfraLogo size="lg" />
        <div className="space-y-2">
          <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-white">
            {greeting}
            {cleanName ? `, ${cleanName}` : ''}
          </h1>
          <p className="text-sm sm:text-base text-[#9a9aa2] font-normal">
            How can I assist you?
          </p>
        </div>
      </div>
    </motion.div>
  );
};

interface BotsDirectoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  bots: InfraBotMeta[];
  activeBotId: string;
  onSelectBot: (bot: InfraBotMeta) => void;
  onCreateCustomBot: (draft: {
    name: string;
    tagline: string;
    defaultModel: InfraModelId;
    systemDirective: string;
    thinkHarder?: boolean;
  }) => void;
  onDeleteCustomBot: (botId: string) => void;
}

export const BotsDirectoryModal: React.FC<BotsDirectoryModalProps> = ({
  isOpen,
  onClose,
  bots,
  activeBotId,
  onSelectBot,
  onCreateCustomBot,
  onDeleteCustomBot,
}) => {
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [name, setName] = useState('');
  const [tagline, setTagline] = useState('');
  const [defaultModel, setDefaultModel] = useState<InfraModelId>('astra');
  const [systemDirective, setSystemDirective] = useState('');
  const [thinkHarder, setThinkHarder] = useState(false);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !systemDirective.trim()) return;
    onCreateCustomBot({
      name: name.trim(),
      tagline: tagline.trim() || 'Custom Specialist Bot',
      defaultModel,
      systemDirective: systemDirective.trim(),
      thinkHarder,
    });
    setName('');
    setTagline('');
    setDefaultModel('astra');
    setSystemDirective('');
    setThinkHarder(false);
    setShowCreateForm(false);
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center p-3 sm:p-5">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/75 backdrop-blur-sm"
          />
          <motion.div
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.98 }}
            className="relative w-full max-w-3xl max-h-[85vh] flex flex-col rounded-2xl bg-[#111114] border border-white/15 shadow-2xl overflow-hidden z-10"
          >
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-[#4285f4]/15 text-[#4285f4] flex items-center justify-center">
                  <Bot size={17} />
                </div>
                <div>
                  <h2 className="text-sm font-semibold text-white">INFRA Specialist Bots</h2>
                  <p className="text-[11px] text-[#8e918f]">
                    Switch domain bots or build your own fast assistant backed by INFRA models
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateForm((v) => !v)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#4285f4] hover:bg-[#3675dc] text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Plus size={14} />
                  <span>{showCreateForm ? 'Browse Bots' : 'New Custom Bot'}</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-8 h-8 rounded-xl hover:bg-white/10 text-[#9a9aa2] hover:text-white flex items-center justify-center cursor-pointer"
                  aria-label="Close bots directory"
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 custom-scrollbar">
              {showCreateForm ? (
                <form onSubmit={handleSubmit} className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-semibold uppercase text-[#9a9aa2]">
                        Bot Name
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={60}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="e.g. SQL Query Reviewer"
                        className="w-full px-3 py-2.5 rounded-xl bg-[#0a0a0c] border border-[#2a2a30] text-sm text-white placeholder:text-[#666670] focus:outline-none focus:border-[#4285f4]"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-semibold uppercase text-[#9a9aa2]">
                        Short Tagline
                      </label>
                      <input
                        type="text"
                        maxLength={80}
                        value={tagline}
                        onChange={(e) => setTagline(e.target.value)}
                        placeholder="e.g. PostgreSQL index & query tuning"
                        className="w-full px-3 py-2.5 rounded-xl bg-[#0a0a0c] border border-[#2a2a30] text-sm text-white placeholder:text-[#666670] focus:outline-none focus:border-[#4285f4]"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <label className="text-[11px] font-semibold uppercase text-[#9a9aa2]">
                        Default Fast Model
                      </label>
                      <select
                        value={defaultModel}
                        onChange={(e) => setDefaultModel(e.target.value as InfraModelId)}
                        className="w-full px-3 py-2.5 rounded-xl bg-[#0a0a0c] border border-[#2a2a30] text-sm text-white focus:outline-none focus:border-[#4285f4]"
                      >
                        {INFRA_MODEL_CATALOG.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name} ({m.speedLabel}) — {m.tagline}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex items-end pb-1">
                      <label className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-[#0a0a0c] border border-[#2a2a30] w-full cursor-pointer">
                        <input
                          type="checkbox"
                          checked={thinkHarder}
                          onChange={(e) => setThinkHarder(e.target.checked)}
                          className="accent-[#8b5cf6]"
                        />
                        <span className="text-xs font-medium text-white">
                          Enable Deep Reasoning (Think Harder)
                        </span>
                      </label>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[11px] font-semibold uppercase text-[#9a9aa2]">
                      System Instructions
                    </label>
                    <textarea
                      required
                      rows={4}
                      maxLength={2000}
                      value={systemDirective}
                      onChange={(e) => setSystemDirective(e.target.value)}
                      placeholder="Describe how this bot should analyze tasks, format responses, and enforce rules..."
                      className="w-full px-3 py-2.5 rounded-xl bg-[#0a0a0c] border border-[#2a2a30] text-sm text-white placeholder:text-[#666670] focus:outline-none focus:border-[#4285f4] resize-none"
                    />
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowCreateForm(false)}
                      className="px-4 py-2 rounded-xl bg-[#1a1a1f] hover:bg-[#23232a] text-xs font-medium text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-xl bg-[#4285f4] hover:bg-[#3675dc] text-xs font-semibold text-white cursor-pointer"
                    >
                      Create &amp; Activate Bot
                    </button>
                  </div>
                </form>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {bots.map((bot) => {
                    const isSelected = activeBotId === bot.id;
                    const modelMeta =
                      INFRA_MODEL_CATALOG.find((m) => m.id === bot.defaultModel) || INFRA_MODEL_CATALOG[0];
                    return (
                      <div
                        key={bot.id}
                        className={cn(
                          'flex flex-col justify-between p-4 rounded-2xl border transition-all',
                          isSelected
                            ? 'bg-[#19191f] border-white/25'
                            : 'bg-[#151518] border-[#26262b] hover:border-[#36363f]'
                        )}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-start gap-3 min-w-0">
                            <div className="w-9 h-9 rounded-xl bg-black/70 border border-white/10 flex items-center justify-center shrink-0">
                              <BotGlyph icon={bot.icon} accentHex={bot.accentHex} size={17} />
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-semibold text-white truncate">
                                  {bot.name}
                                </span>
                                {bot.isCustom && (
                                  <span className="text-[10px] font-medium text-[#4285f4] whitespace-nowrap">
                                    Custom
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-[#9a9aa2] mt-0.5 line-clamp-2 leading-snug">
                                {bot.description}
                              </p>
                            </div>
                          </div>
                          {bot.isCustom && (
                            <button
                              type="button"
                              onClick={() => onDeleteCustomBot(bot.id)}
                              className="p-1.5 rounded-lg hover:bg-red-500/20 text-[#767680] hover:text-red-400 cursor-pointer shrink-0"
                              title="Delete custom bot"
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2 mt-3 pt-2.5 border-t border-white/5">
                          <span className="text-[10px] font-mono text-[#8e918f]">
                            {modelMeta.name} ({modelMeta.speedLabel})
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              onSelectBot(bot);
                              onClose();
                            }}
                            className={cn(
                              'px-3 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap',
                              isSelected
                                ? 'bg-white text-black'
                                : 'bg-white/10 hover:bg-white/20 text-white'
                            )}
                          >
                            {isSelected ? 'Active' : 'Use Bot'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};
