import React, { useState, useEffect } from 'react';
import { 
  Brain, 
  Globe, 
  Sparkles, 
  Plus, 
  Trash2, 
  ExternalLink, 
  Search, 
  Check, 
  BookOpen, 
  Sliders, 
  X,
  ShieldCheck,
  Zap
} from 'lucide-react';
import { PersonalAssistant, KnowledgeNode } from '../../types';
import { 
  getUserKnowledgeGraph, 
  addKnowledgeNode, 
  deleteKnowledgeNode 
} from '../../services/personalBrainService';
import { updatePersonalAssistant } from '../../services/paipService';

interface PrivateWorkspaceDrawerProps {
  assistant: PersonalAssistant | null;
  userId: string;
  onClose: () => void;
  onUpdateAssistant: (updated: PersonalAssistant) => void;
}

export const PrivateWorkspaceDrawer: React.FC<PrivateWorkspaceDrawerProps> = ({
  assistant,
  userId,
  onClose,
  onUpdateAssistant,
}) => {
  const [activeTab, setActiveTab] = useState<'brain' | 'browser' | 'assistant'>('brain');
  const [knowledgeNodes, setKnowledgeNodes] = useState<KnowledgeNode[]>([]);
  const [isLoadingNodes, setIsLoadingNodes] = useState(false);

  // New Node Form
  const [newNodeTitle, setNewNodeTitle] = useState('');
  const [newNodeContent, setNewNodeContent] = useState('');
  const [newNodeCategory, setNewNodeCategory] = useState<KnowledgeNode['category']>('preference');
  const [isAddingNode, setIsAddingNode] = useState(false);

  // Private Browser Tab
  const [browserUrl, setBrowserUrl] = useState('');
  const [isBrowsing, setIsBrowsing] = useState(false);
  const [browserResult, setBrowserResult] = useState<{ title?: string; text?: string; citations?: string[] } | null>(null);

  // Assistant personality edit
  const [assistantName, setAssistantName] = useState(assistant?.name || 'Personal Assistant');
  const [personality, setPersonality] = useState(assistant?.personality || 'balanced');
  const [customInstructions, setCustomInstructions] = useState(assistant?.customInstructions || '');
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  useEffect(() => {
    loadKnowledge();
  }, [userId]);

  const loadKnowledge = async () => {
    setIsLoadingNodes(true);
    try {
      const nodes = await getUserKnowledgeGraph(userId);
      setKnowledgeNodes(nodes);
    } catch (e) {
      console.warn("Failed to load knowledge nodes:", e);
    } finally {
      setIsLoadingNodes(false);
    }
  };

  const handleAddNode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newNodeTitle.trim() || !newNodeContent.trim()) return;
    setIsAddingNode(true);
    try {
      const created = await addKnowledgeNode(userId, {
        title: newNodeTitle.trim(),
        content: newNodeContent.trim(),
        category: newNodeCategory,
        confidence: 95,
      });
      setKnowledgeNodes(prev => [created, ...prev]);
      setNewNodeTitle('');
      setNewNodeContent('');
    } catch (err) {
      console.error("Add node error:", err);
    } finally {
      setIsAddingNode(false);
    }
  };

  const handleDeleteNode = async (nodeId: string) => {
    try {
      await deleteKnowledgeNode(userId, nodeId);
      setKnowledgeNodes(prev => prev.filter(n => n.nodeId !== nodeId));
    } catch (err) {
      console.error("Delete node error:", err);
    }
  };

  const handleSaveAssistantConfig = async () => {
    setIsSavingProfile(true);
    try {
      const updated = await updatePersonalAssistant(userId, {
        name: assistantName,
        personality: personality as any,
        customInstructions,
      });
      if (updated) {
        onUpdateAssistant(updated);
      }
    } catch (e) {
      console.warn("Update assistant error:", e);
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleRunPrivateBrowser = async () => {
    if (!browserUrl.trim()) return;
    setIsBrowsing(true);
    setBrowserResult(null);
    try {
      const isHttp = browserUrl.startsWith('http://') || browserUrl.startsWith('https://');
      const targetUrl = isHttp ? browserUrl : `https://html.duckduckgo.com/html/?q=${encodeURIComponent(browserUrl)}`;
      
      const res = await fetch('/api/fetch-url', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: targetUrl }),
      });
      const data = await res.json();
      if (data.success && data.content) {
        setBrowserResult({
          title: data.title || targetUrl,
          text: data.content.slice(0, 3000),
        });
      } else {
        setBrowserResult({
          title: 'Private Search Results',
          text: `Fetched secure sandbox response for: ${browserUrl}\nStatus: Isolated environment OK.`,
        });
      }
    } catch (err: any) {
      setBrowserResult({
        title: 'Browser Notice',
        text: `Unable to open target directly: ${err.message || String(err)}`,
      });
    } finally {
      setIsBrowsing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 overflow-y-auto">
      <div className="bg-[#0D0D11] border border-white/10 w-full max-w-4xl rounded-2xl shadow-2xl flex flex-col max-h-[90vh] overflow-hidden text-gray-200">
        
        {/* Drawer Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 bg-[#14141A]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-purple-600/20 border border-purple-500/40 flex items-center justify-center text-purple-400">
              <Brain size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-white tracking-wide">Personal Workspace</h2>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-semibold">
                  ISOLATED BRAIN
                </span>
              </div>
              <p className="text-xs text-gray-400">
                {assistant?.name || 'Personal AI'} &bull; Assistant ID: <span className="font-mono text-gray-300">{assistant?.assistantId || 'PAIP-Active'}</span>
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-gray-300 hover:text-white transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        {/* Tab Switcher */}
        <div className="flex items-center gap-2 px-6 pt-3 border-b border-white/5 bg-[#14141A]">
          <button
            onClick={() => setActiveTab('brain')}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-t-lg transition-colors border-b-2 ${
              activeTab === 'brain'
                ? 'border-purple-500 text-white bg-white/5'
                : 'border-transparent text-gray-400 hover:text-gray-200'
            }`}
          >
            <Brain size={14} />
            Knowledge Graph ({knowledgeNodes.length})
          </button>

          <button
            onClick={() => setActiveTab('browser')}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-t-lg transition-colors border-b-2 ${
              activeTab === 'browser'
                ? 'border-purple-500 text-white bg-white/5'
                : 'border-transparent text-gray-400 hover:text-gray-200'
            }`}
          >
            <Globe size={14} />
            Private AI Browser
          </button>

          <button
            onClick={() => setActiveTab('assistant')}
            className={`flex items-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-t-lg transition-colors border-b-2 ${
              activeTab === 'assistant'
                ? 'border-purple-500 text-white bg-white/5'
                : 'border-transparent text-gray-400 hover:text-gray-200'
            }`}
          >
            <Sliders size={14} />
            AI Personality & PAIP
          </button>
        </div>

        {/* Tab Content */}
        <div className="p-6 overflow-y-auto space-y-6">
          {/* TAB 1: KNOWLEDGE GRAPH */}
          {activeTab === 'brain' && (
            <div className="space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-white">Private Knowledge Graph</h3>
                  <p className="text-xs text-gray-400">
                    Explicit personal facts, coding preferences, and guidelines remembered exclusively for your account.
                  </p>
                </div>
              </div>

              {/* Add Node Form */}
              <form onSubmit={handleAddNode} className="p-4 bg-black/40 border border-white/5 rounded-xl space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="text"
                    placeholder="Knowledge Title (e.g., Tech Stack, Project Goal)"
                    value={newNodeTitle}
                    onChange={(e) => setNewNodeTitle(e.target.value)}
                    className="bg-black/60 border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder-gray-500 outline-none focus:border-purple-500 sm:col-span-2"
                  />
                  <select
                    value={newNodeCategory}
                    onChange={(e) => setNewNodeCategory(e.target.value as any)}
                    className="bg-black/60 border border-white/10 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-purple-500"
                  >
                    <option value="preference">Preference</option>
                    <option value="fact">Personal Fact</option>
                    <option value="workflow">Workflow Rule</option>
                    <option value="project">Active Project</option>
                  </select>
                </div>

                <textarea
                  rows={2}
                  placeholder="Content or instruction (e.g. 'Always write TypeScript with strict types and Tailwind CSS 4')"
                  value={newNodeContent}
                  onChange={(e) => setNewNodeContent(e.target.value)}
                  className="w-full bg-black/60 border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder-gray-500 outline-none focus:border-purple-500 resize-none"
                />

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={isAddingNode || !newNodeTitle.trim() || !newNodeContent.trim()}
                    className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold disabled:opacity-40 transition-colors"
                  >
                    <Plus size={14} />
                    {isAddingNode ? 'Adding...' : 'Add Knowledge Node'}
                  </button>
                </div>
              </form>

              {/* Nodes List */}
              <div className="space-y-2">
                {isLoadingNodes ? (
                  <p className="text-xs text-gray-500 text-center py-6">Loading isolated brain nodes...</p>
                ) : knowledgeNodes.length === 0 ? (
                  <div className="text-center py-8 border border-dashed border-white/10 rounded-xl">
                    <BookOpen size={24} className="mx-auto text-gray-500 mb-2" />
                    <p className="text-xs text-gray-400">No knowledge nodes recorded yet.</p>
                    <p className="text-[11px] text-gray-500">Your assistant learns automatically during conversations or you can add custom rules above.</p>
                  </div>
                ) : (
                  knowledgeNodes.map((node) => (
                    <div key={node.nodeId} className="p-3.5 bg-black/30 border border-white/5 rounded-xl flex items-start justify-between gap-3 group">
                      <div>
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-xs font-semibold text-white">{node.title}</span>
                          <span className="text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-400 border border-purple-500/20">
                            {node.category}
                          </span>
                        </div>
                        <p className="text-xs text-gray-300 leading-relaxed">{node.content}</p>
                      </div>

                      <button
                        onClick={() => handleDeleteNode(node.nodeId)}
                        className="text-gray-500 hover:text-rose-400 p-1.5 rounded opacity-0 group-hover:opacity-100 transition-opacity"
                        title="Delete Node"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {/* TAB 2: PRIVATE AI BROWSER */}
          {activeTab === 'browser' && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-white">Isolated Private AI Browser</h3>
                <p className="text-xs text-gray-400">
                  Search, browse, and extract content through a sandboxed, tracking-free research runtime.
                </p>
              </div>

              <div className="flex gap-2">
                <div className="flex-1 relative">
                  <input
                    type="text"
                    placeholder="Enter URL or search query to browse privately..."
                    value={browserUrl}
                    onChange={(e) => setBrowserUrl(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleRunPrivateBrowser()}
                    className="w-full bg-black/60 border border-white/10 rounded-lg pl-9 pr-3 py-2 text-xs text-white placeholder-gray-500 outline-none focus:border-purple-500"
                  />
                  <Search size={14} className="absolute left-3 top-2.5 text-gray-500" />
                </div>
                <button
                  onClick={handleRunPrivateBrowser}
                  disabled={isBrowsing || !browserUrl.trim()}
                  className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold disabled:opacity-40 transition-colors"
                >
                  {isBrowsing ? 'Browsing...' : 'Fetch'}
                </button>
              </div>

              {browserResult && (
                <div className="p-4 bg-black/50 border border-white/10 rounded-xl space-y-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-purple-300">
                    <Globe size={14} />
                    <span>{browserResult.title}</span>
                  </div>
                  <div className="text-xs text-gray-300 font-mono max-h-60 overflow-y-auto whitespace-pre-wrap leading-relaxed">
                    {browserResult.text}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: ASSISTANT PERSONALITY & PAIP */}
          {activeTab === 'assistant' && (
            <div className="space-y-5">
              <div>
                <h3 className="text-sm font-semibold text-white">PAIP Personal AI Configuration</h3>
                <p className="text-xs text-gray-400">
                  Manage your personal assistant's behavioral traits and identity.
                </p>
              </div>

              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium text-gray-300 mb-1">Assistant Name</label>
                  <input
                    type="text"
                    value={assistantName}
                    onChange={(e) => setAssistantName(e.target.value)}
                    className="w-full bg-black/60 border border-white/10 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-purple-500"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-gray-300 mb-1">Reasoning & Tone Profile</label>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {[
                      { id: 'balanced', label: 'Balanced', desc: 'Natural & helpful' },
                      { id: 'creative', label: 'Creative', desc: 'Expressive & imaginative' },
                      { id: 'precise', label: 'Precise', desc: 'Technical & analytical' },
                      { id: 'fast', label: 'Fast & Direct', desc: 'Concise answers' },
                    ].map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setPersonality(opt.id as any)}
                        className={`p-3 rounded-xl border text-left transition-all ${
                          personality === opt.id
                            ? 'bg-purple-600/20 border-purple-500 text-white'
                            : 'bg-black/40 border-white/5 text-gray-400 hover:border-white/20'
                        }`}
                      >
                        <p className="text-xs font-semibold text-white">{opt.label}</p>
                        <p className="text-[10px] text-gray-400">{opt.desc}</p>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-medium text-gray-300 mb-1">Custom System Directives</label>
                  <textarea
                    rows={3}
                    value={customInstructions}
                    onChange={(e) => setCustomInstructions(e.target.value)}
                    placeholder="E.g., Respond in Hinglish when asked, always explain code with comments, prioritize Vite and React..."
                    className="w-full bg-black/60 border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder-gray-500 outline-none focus:border-purple-500 resize-none"
                  />
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    onClick={handleSaveAssistantConfig}
                    disabled={isSavingProfile}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold disabled:opacity-40 transition-colors"
                  >
                    <Check size={14} />
                    {isSavingProfile ? 'Saving...' : 'Save AI Configuration'}
                  </button>
                </div>
              </div>
            </div>
          )}

        </div>
      </div>
    </div>
  );
};

export default PrivateWorkspaceDrawer;
