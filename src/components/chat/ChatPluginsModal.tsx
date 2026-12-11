import React, { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Puzzle, X, Globe, FileText, Terminal, Eye, Sparkles, Loader2 } from 'lucide-react';
import { PluginItem, UserSettings } from '../../types';
import { getPlugins, togglePlugin } from '../../services/pluginService';
import { PluginsDirectoryPanel } from '../plugins/PluginsDirectoryPanel';
import { cn } from '../../lib/utils';

interface ChatPluginsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: UserSettings;
  onUpdatePluginSetting: (patch: Partial<UserSettings['plugins']>) => void;
}

const PLUGIN_SETTING_MAP: Record<string, keyof UserSettings['plugins']> = {
  web_research: 'webGrounding',
  youtube_research: 'webGrounding',
  instagram_lookup: 'webGrounding',
  url_reader: 'webGrounding',
  weather: 'webGrounding',
  news_research: 'webGrounding',
  file_reader: 'librarySearch',
  conversation_search: 'librarySearch',
  document_summarizer: 'librarySearch',
  safe_code_runner: 'codeSandbox',
  code_assistant: 'codeSandbox',
  vision_analyzer: 'documentVision',
};

export const ChatPluginsModal: React.FC<ChatPluginsModalProps> = ({
  isOpen,
  onClose,
  settings,
  onUpdatePluginSetting,
}) => {
  const [plugins, setPlugins] = useState<PluginItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'integrations' | 'capabilities'>('integrations');

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setLoading(true);
    getPlugins()
      .then((list) => {
        if (!active) return;
        setPlugins(list);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen]);

  const handleToggle = async (plugin: PluginItem) => {
    const nextState = !plugin.isEnabled;
    setTogglingId(plugin.id);
    const ok = await togglePlugin(plugin.id, nextState);
    if (ok) {
      setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? { ...p, isEnabled: nextState } : p)));
      const settingsKey = PLUGIN_SETTING_MAP[plugin.id];
      if (settingsKey) {
        onUpdatePluginSetting({ [settingsKey]: nextState });
      }
    }
    setTogglingId(null);
  };

  const quickSwitches: Array<{
    key: keyof UserSettings['plugins'];
    pluginId: string;
    label: string;
    desc: string;
    icon: React.ReactNode;
  }> = [
    {
      key: 'webGrounding',
      pluginId: 'web_research',
      label: 'Live Web Grounding',
      desc: 'Search live pages and attach verified citations',
      icon: <Globe size={16} className="text-[#22d3ee]" />,
    },
    {
      key: 'librarySearch',
      pluginId: 'file_reader',
      label: 'Private Library & Documents',
      desc: 'Search your UID-isolated uploaded documents & history',
      icon: <FileText size={16} className="text-[#4285f4]" />,
    },
    {
      key: 'codeSandbox',
      pluginId: 'safe_code_runner',
      label: 'Sandboxed Code Execution',
      desc: 'Run & verify JavaScript snippets safely in worker isolation',
      icon: <Terminal size={16} className="text-emerald-400" />,
    },
    {
      key: 'documentVision',
      pluginId: 'vision_analyzer',
      label: 'Visual & Document OCR',
      desc: 'Analyze screenshots, camera snapshots, and PDF pages',
      icon: <Eye size={16} className="text-pink-400" />,
    },
  ];

  return (
    <AnimatePresence>
      {isOpen && (
        <div
          className="fixed inset-0 z-[85] bg-black/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-label="INFRA Plugins Manager"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 12 }}
            className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-3xl bg-[#0c0c0e] border border-[#26262a] overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#26262a] bg-[#000000]">
              <div className="flex items-center gap-2.5">
                <Puzzle size={18} className="text-[#4285f4]" />
                <div>
                  <h2 className="text-sm font-bold text-white">INFRA Plugins &amp; Integrations</h2>
                  <p className="text-[11px] text-zinc-400">Manage connected workspace services and session tools</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1 p-1 bg-[#141416] border border-[#26262a] rounded-xl">
                  <button
                    type="button"
                    onClick={() => setActiveTab('integrations')}
                    className={cn(
                      'px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                      activeTab === 'integrations' ? 'bg-white text-black' : 'text-zinc-400 hover:text-white'
                    )}
                  >
                    Integrations (13)
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('capabilities')}
                    className={cn(
                      'px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                      activeTab === 'capabilities' ? 'bg-white text-black' : 'text-zinc-400 hover:text-white'
                    )}
                  >
                    Session Tools
                  </button>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-[#141416] text-zinc-400 hover:text-white cursor-pointer"
                  aria-label="Close plugins modal"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 custom-scrollbar">
              {activeTab === 'integrations' ? (
                <PluginsDirectoryPanel />
              ) : (
                <>
                  <div className="space-y-2">
                    {quickSwitches.map((item) => {
                      const enabled = settings.plugins[item.key];
                      return (
                        <div
                          key={item.key}
                          className="flex items-center justify-between gap-3 p-3.5 rounded-2xl bg-[#141416] border border-[#26262a]"
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-9 h-9 rounded-xl bg-[#0c0c0e] border border-[#26262a] flex items-center justify-center shrink-0">
                              {item.icon}
                            </div>
                            <div className="min-w-0">
                              <div className="text-xs font-bold text-white">{item.label}</div>
                              <div className="text-[11px] text-zinc-400 truncate">{item.desc}</div>
                            </div>
                          </div>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={enabled}
                            onClick={async () => {
                              const next = !enabled;
                              onUpdatePluginSetting({ [item.key]: next });
                              await togglePlugin(item.pluginId, next).catch(() => false);
                              setPlugins((prev) =>
                                prev.map((p) => (p.id === item.pluginId ? { ...p, isEnabled: next } : p))
                              );
                            }}
                            className={cn(
                              'w-12 h-7 rounded-full p-1 transition-colors cursor-pointer shrink-0',
                              enabled ? 'bg-[#4285f4]' : 'bg-zinc-700'
                            )}
                          >
                            <div
                              className={cn(
                                'w-5 h-5 rounded-full bg-white transition-transform',
                                enabled ? 'translate-x-5' : 'translate-x-0'
                              )}
                            />
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  {loading ? (
                    <div className="flex items-center justify-center py-6 gap-2 text-xs text-zinc-400">
                      <Loader2 size={15} className="animate-spin text-[#4285f4]" />
                      <span>Loading installed plugins...</span>
                    </div>
                  ) : (
                    plugins.length > 0 && (
                      <div className="space-y-2 pt-2 border-t border-[#26262a]">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-400 px-1">
                          Registered Server Capabilities ({plugins.length})
                        </div>
                        {plugins.map((plugin) => (
                          <div
                            key={plugin.id}
                            className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-[#141416] border border-[#26262a]"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <Sparkles size={12} className="text-[#4285f4] shrink-0" />
                                <span className="text-xs font-semibold text-white truncate">{plugin.name}</span>
                              </div>
                              <p className="text-[11px] text-zinc-400 line-clamp-2 mt-0.5">{plugin.description}</p>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={plugin.isEnabled}
                              disabled={togglingId === plugin.id}
                              onClick={() => handleToggle(plugin)}
                              className={cn(
                                'w-11 h-6 rounded-full p-0.5 transition-colors cursor-pointer shrink-0 disabled:opacity-50',
                                plugin.isEnabled ? 'bg-emerald-500' : 'bg-zinc-700'
                              )}
                            >
                              <div
                                className={cn(
                                  'w-5 h-5 rounded-full bg-white transition-transform',
                                  plugin.isEnabled ? 'translate-x-5' : 'translate-x-0'
                                )}
                              />
                            </button>
                          </div>
                        ))}
                      </div>
                    )
                  )}
                </>
              )}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
};

export default ChatPluginsModal;
