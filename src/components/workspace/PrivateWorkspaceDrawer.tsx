import React, { useState, useEffect, useRef } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Brain,
  Globe,
  Plus,
  Trash2,
  Search,
  Check,
  BookOpen,
  Sliders,
  X,
  FolderCode,
  FileText,
  FolderPlus,
  Save,
  History,
  Upload,
  Download,
  Edit3,
  Package,
  Terminal,
  Activity,
  Eye,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
} from 'lucide-react';
import {
  PersonalAssistant,
  KnowledgeNode,
  WorkspaceFileEntry,
  FileHistoryVersion,
  WorkspacePackage,
  WorkspaceProjectInfo,
} from '../../types';
import {
  getUserKnowledgeGraph,
  addKnowledgeNode,
  deleteKnowledgeNode,
} from '../../services/personalBrainService';
import { updatePersonalAssistant } from '../../services/paipService';
import { workspaceService } from '../../services/workspaceService';
import { DeveloperToolsTab } from '../settings/DeveloperToolsTab';
import { ActivityTimelineTab } from '../settings/ActivityTimelineTab';
import { auth } from '../../firebase';
import { getApiUrl } from '../../lib/apiBase';

interface PrivateWorkspaceDrawerProps {
  assistant: PersonalAssistant | null;
  userId: string;
  isGuest?: boolean;
  onClose: () => void;
  onUpdateAssistant: (updated: PersonalAssistant) => void;
}

type DrawerTab =
  | 'explorer'
  | 'search_packages'
  | 'devtools'
  | 'agent'
  | 'brain'
  | 'browser'
  | 'assistant';

export const PrivateWorkspaceDrawer: React.FC<PrivateWorkspaceDrawerProps> = ({
  assistant,
  userId,
  isGuest = false,
  onClose,
  onUpdateAssistant,
}) => {
  const workspaceId = 'default';
  const [activeTab, setActiveTab] = useState<DrawerTab>(isGuest ? 'brain' : 'explorer');

  // File Explorer & Code Editor state
  const [files, setFiles] = useState<WorkspaceFileEntry[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [savingFile, setSavingFile] = useState(false);
  const [showMarkdownPreview, setShowMarkdownPreview] = useState(false);
  const [fileHistory, setFileHistory] = useState<FileHistoryVersion[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [newEntryPath, setNewEntryPath] = useState('');
  const [renameTarget, setRenameTarget] = useState('');
  const [workspaceNotice, setWorkspaceNotice] = useState<string | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);

  // Search & Packages state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchMode, setSearchMode] = useState<'content' | 'files'>('content');
  const [searchResults, setSearchResults] = useState<Array<{ path: string; line?: number; snippet?: string }>>([]);
  const [searching, setSearching] = useState(false);
  const [packages, setPackages] = useState<WorkspacePackage[]>([]);
  const [projectInfo, setProjectInfo] = useState<WorkspaceProjectInfo | null>(null);
  const [pkgInput, setPkgInput] = useState('');
  const [pkgManager, setPkgManager] = useState<'auto' | 'npm' | 'pip'>('auto');
  const [pkgBusy, setPkgBusy] = useState(false);

  // Legacy Knowledge Graph, Browser & PAIP state
  const [knowledgeNodes, setKnowledgeNodes] = useState<KnowledgeNode[]>([]);
  const [isLoadingNodes, setIsLoadingNodes] = useState(false);
  const [newNodeTitle, setNewNodeTitle] = useState('');
  const [newNodeContent, setNewNodeContent] = useState('');
  const [newNodeCategory, setNewNodeCategory] = useState<KnowledgeNode['category']>('preference');
  const [isAddingNode, setIsAddingNode] = useState(false);

  const [browserUrl, setBrowserUrl] = useState('');
  const [isBrowsing, setIsBrowsing] = useState(false);
  const [browserResult, setBrowserResult] = useState<{ title?: string; text?: string } | null>(null);

  const [assistantName, setAssistantName] = useState(assistant?.name || 'Personal Assistant');
  const [personality, setPersonality] = useState(assistant?.personality || 'balanced');
  const [customInstructions, setCustomInstructions] = useState(assistant?.customInstructions || '');
  const [isSavingProfile, setIsSavingProfile] = useState(false);

  const refreshFiles = async () => {
    if (isGuest) return;
    setLoadingFiles(true);
    try {
      const list = await workspaceService.getWorkspaceFiles(workspaceId);
      setFiles(list);
    } catch (err: any) {
      setWorkspaceError(err?.message || 'Failed to load workspace files.');
    } finally {
      setLoadingFiles(false);
    }
  };

  const refreshPackagesAndProject = async () => {
    if (isGuest) return;
    try {
      const [pkgs, proj] = await Promise.all([
        workspaceService.getInstalledPackages(workspaceId),
        workspaceService.detectProject(workspaceId),
      ]);
      setPackages(pkgs);
      setProjectInfo(proj);
    } catch {
      // Non-fatal
    }
  };

  useEffect(() => {
    void loadKnowledge();
    if (!isGuest) {
      void refreshFiles();
      void refreshPackagesAndProject();
    }
  }, [userId, isGuest]);

  const handleOpenFile = async (filePath: string) => {
    setWorkspaceError(null);
    setWorkspaceNotice(null);
    setShowHistory(false);
    try {
      const data = await workspaceService.readFile(filePath, workspaceId);
      setSelectedFile(data.path);
      setFileContent(data.content);
      setSavedContent(data.content);
      setRenameTarget(data.path);
      setShowMarkdownPreview(data.path.toLowerCase().endsWith('.md'));
    } catch (err: any) {
      setWorkspaceError(err?.message || `Unable to open ${filePath}.`);
    }
  };

  const handleSaveFile = async () => {
    if (!selectedFile) return;
    setSavingFile(true);
    setWorkspaceError(null);
    setWorkspaceNotice(null);
    try {
      const res = await workspaceService.saveFile(selectedFile, fileContent, workspaceId);
      setSavedContent(fileContent);
      const diffMsg = res.diff ? ` (+${res.diff.added} / -${res.diff.removed} lines)` : '';
      setWorkspaceNotice(`Saved ${selectedFile}${diffMsg}`);
      void refreshFiles();
    } catch (err: any) {
      setWorkspaceError(err?.message || `Failed to save ${selectedFile}.`);
    } finally {
      setSavingFile(false);
    }
  };

  const handleCreateFile = async () => {
    const clean = newEntryPath.trim().replace(/^\/+/, '');
    if (!clean) return;
    setWorkspaceError(null);
    try {
      await workspaceService.saveFile(clean, '', workspaceId);
      setNewEntryPath('');
      await refreshFiles();
      await handleOpenFile(clean);
      setWorkspaceNotice(`Created file "${clean}".`);
    } catch (err: any) {
      setWorkspaceError(err?.message || 'Failed to create file.');
    }
  };

  const handleCreateFolder = async () => {
    const clean = newEntryPath.trim().replace(/^\/+/, '');
    if (!clean) return;
    setWorkspaceError(null);
    try {
      await workspaceService.createDirectory(clean, workspaceId);
      setNewEntryPath('');
      await refreshFiles();
      setWorkspaceNotice(`Created folder "${clean}".`);
    } catch (err: any) {
      setWorkspaceError(err?.message || 'Failed to create folder.');
    }
  };

  const handleRenameSelected = async () => {
    if (!selectedFile || !renameTarget.trim() || renameTarget.trim() === selectedFile) return;
    setWorkspaceError(null);
    try {
      await workspaceService.renameEntry(selectedFile, renameTarget.trim(), workspaceId);
      const next = renameTarget.trim();
      setSelectedFile(next);
      await refreshFiles();
      setWorkspaceNotice(`Renamed to "${next}".`);
    } catch (err: any) {
      setWorkspaceError(err?.message || 'Rename failed.');
    }
  };

  const handleDeleteEntry = async (targetPath: string) => {
    setWorkspaceError(null);
    try {
      await workspaceService.deleteEntry(targetPath, workspaceId);
      if (selectedFile === targetPath) {
        setSelectedFile(null);
        setFileContent('');
        setSavedContent('');
      }
      await refreshFiles();
      setWorkspaceNotice(`Deleted "${targetPath}".`);
    } catch (err: any) {
      setWorkspaceError(err?.message || 'Delete failed.');
    }
  };

  const handleLoadHistory = async () => {
    if (!selectedFile) return;
    setShowHistory(!showHistory);
    if (!showHistory) {
      try {
        const versions = await workspaceService.getFileHistory(selectedFile, workspaceId);
        setFileHistory(versions);
      } catch (err: any) {
        setWorkspaceError(err?.message || 'Failed to load snapshots.');
      }
    }
  };

  const handleRestoreVersion = async (versionId: string) => {
    if (!selectedFile) return;
    setWorkspaceError(null);
    try {
      const restored = await workspaceService.restoreFileVersion(selectedFile, versionId, workspaceId);
      if (typeof restored.content === 'string') {
        setFileContent(restored.content);
        setSavedContent(restored.content);
      } else {
        await handleOpenFile(selectedFile);
      }
      setShowHistory(false);
      setWorkspaceNotice(`Restored snapshot for "${selectedFile}".`);
    } catch (err: any) {
      setWorkspaceError(err?.message || 'Restore failed.');
    }
  };

  const handleImportZip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setWorkspaceError(null);
    try {
      const res = await workspaceService.importZip(file, workspaceId);
      await refreshFiles();
      setWorkspaceNotice(
        `Imported ${res.importedFiles.length} file(s)${
          res.skippedEntries.length > 0 ? ` (${res.skippedEntries.length} unsafe/skipped)` : ''
        }.`
      );
    } catch (err: any) {
      setWorkspaceError(err?.message || 'ZIP import failed.');
    } finally {
      if (zipInputRef.current) zipInputRef.current.value = '';
    }
  };

  const handleExportZip = async () => {
    setWorkspaceError(null);
    try {
      const { blob, filename, fileCount } = await workspaceService.exportZip(workspaceId);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      setWorkspaceNotice(`Exported ${fileCount} file(s) as ${filename}.`);
    } catch (err: any) {
      setWorkspaceError(err?.message || 'ZIP export failed.');
    }
  };

  const handleSearchWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    setWorkspaceError(null);
    try {
      const res = await workspaceService.searchFiles(searchQuery.trim(), workspaceId, searchMode);
      setSearchResults(res);
    } catch (err: any) {
      setWorkspaceError(err?.message || 'Search failed.');
    } finally {
      setSearching(false);
    }
  };

  const handleInstallPkg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pkgInput.trim()) return;
    setPkgBusy(true);
    setWorkspaceError(null);
    setWorkspaceNotice(null);
    try {
      const res = await workspaceService.installPackage(pkgInput.trim(), pkgManager, workspaceId);
      if (res.success) {
        setPkgInput('');
        setWorkspaceNotice(`Installed ${res.packageName}${res.version ? `@${res.version}` : ''}.`);
        await refreshPackagesAndProject();
      } else {
        setWorkspaceError(res.error || 'Package install failed.');
      }
    } finally {
      setPkgBusy(false);
    }
  };

  const handleUninstallPkg = async (pkg: WorkspacePackage) => {
    setPkgBusy(true);
    setWorkspaceError(null);
    try {
      const res = await workspaceService.uninstallPackage(pkg.name, pkg.manager, workspaceId);
      if (res.success) {
        setWorkspaceNotice(`Removed ${pkg.name}.`);
        await refreshPackagesAndProject();
      } else {
        setWorkspaceError(res.error || 'Uninstall failed.');
      }
    } finally {
      setPkgBusy(false);
    }
  };

  const handleValidateJson = () => {
    try {
      const formatted = JSON.stringify(JSON.parse(fileContent), null, 2);
      setFileContent(formatted);
      setWorkspaceNotice('Valid JSON — formatted cleanly.');
      setWorkspaceError(null);
    } catch (err: any) {
      setWorkspaceError(`Invalid JSON: ${err?.message || 'Syntax error'}`);
    }
  };

  const loadKnowledge = async () => {
    setIsLoadingNodes(true);
    try {
      const nodes = await getUserKnowledgeGraph(userId);
      setKnowledgeNodes(nodes);
    } catch {
      // silent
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
      setKnowledgeNodes((prev) => [created, ...prev]);
      setNewNodeTitle('');
      setNewNodeContent('');
    } finally {
      setIsAddingNode(false);
    }
  };

  const handleDeleteNode = async (nodeId: string) => {
    try {
      await deleteKnowledgeNode(userId, nodeId);
      setKnowledgeNodes((prev) => prev.filter((n) => n.nodeId !== nodeId));
    } catch {}
  };

  const handleSaveAssistantConfig = async () => {
    setIsSavingProfile(true);
    try {
      const updated = await updatePersonalAssistant(userId, {
        name: assistantName,
        personality: personality as any,
        customInstructions,
      });
      if (updated) onUpdateAssistant(updated);
      setWorkspaceNotice('Assistant directives updated.');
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
      const targetUrl = isHttp
        ? browserUrl
        : `https://html.duckduckgo.com/html/?q=${encodeURIComponent(browserUrl)}`;
      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
      const res = await fetch(getApiUrl('/api/fetch-url'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: targetUrl }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success && data.content) {
        setBrowserResult({ title: data.title || targetUrl, text: data.content.slice(0, 3000) });
      } else {
        setBrowserResult({
          title: 'Browser Notice',
          text: data?.error || `Request blocked or unreachable (${res.status}).`,
        });
      }
    } catch (err: any) {
      setBrowserResult({ title: 'Browser Notice', text: err?.message || String(err) });
    } finally {
      setIsBrowsing(false);
    }
  };

  const isDirty = selectedFile !== null && fileContent !== savedContent;
  const isJsonFile = Boolean(selectedFile?.toLowerCase().endsWith('.json'));
  const isMarkdownFile = Boolean(selectedFile?.toLowerCase().endsWith('.md'));

  const tabs: Array<{ id: DrawerTab; label: string; icon: React.ComponentType<{ size?: number }> }> = [
    { id: 'explorer', label: 'Files & Editor', icon: FolderCode },
    { id: 'search_packages', label: 'Search & Packages', icon: Package },
    { id: 'devtools', label: 'DevTools & Git', icon: Terminal },
    { id: 'agent', label: 'Autonomous Agent', icon: Activity },
    { id: 'brain', label: `Knowledge (${knowledgeNodes.length})`, icon: Brain },
    { id: 'browser', label: 'Private Browser', icon: Globe },
    { id: 'assistant', label: 'PAIP Profile', icon: Sliders },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-2 sm:p-5">
      <div className="bg-[#000000] border border-[#26262a] w-full max-w-6xl rounded-2xl flex flex-col h-[92vh] overflow-hidden text-zinc-200">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#222226] bg-[#0a0a0c]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#141416] border border-[#26262a] flex items-center justify-center text-white">
              <FolderCode size={18} />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">INFRA AI Workspace</h2>
              <p className="text-xs text-zinc-400">
                Isolated sandbox · {assistant?.name || 'Personal Assistant'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] min-w-[38px] rounded-xl bg-[#141416] hover:bg-[#1c1c20] border border-[#26262a] flex items-center justify-center text-zinc-400 hover:text-white transition-colors"
            aria-label="Close workspace"
          >
            <X size={17} />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="flex items-center gap-1 px-4 py-2 border-b border-[#222226] bg-[#0a0a0c] overflow-x-auto">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`min-h-[36px] px-3 rounded-xl text-xs font-medium flex items-center gap-2 shrink-0 transition-colors ${
                  active
                    ? 'bg-white text-black'
                    : 'text-zinc-400 hover:text-white hover:bg-[#141416]'
                }`}
              >
                <Icon size={14} />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Status Banners */}
        {(workspaceError || workspaceNotice) && (
          <div className="px-5 pt-3 space-y-2">
            {workspaceError && (
              <div className="bg-[#141416] border border-rose-500/40 rounded-xl px-4 py-2.5 text-xs text-rose-300 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle size={14} className="shrink-0" />
                  <span>{workspaceError}</span>
                </div>
                <button type="button" onClick={() => setWorkspaceError(null)} className="text-zinc-400 hover:text-white">
                  <X size={13} />
                </button>
              </div>
            )}
            {workspaceNotice && (
              <div className="bg-[#141416] border border-emerald-500/30 rounded-xl px-4 py-2.5 text-xs text-emerald-300 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CheckCircle2 size={14} className="shrink-0" />
                  <span>{workspaceNotice}</span>
                </div>
                <button type="button" onClick={() => setWorkspaceNotice(null)} className="text-zinc-400 hover:text-white">
                  <X size={13} />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {activeTab === 'explorer' && (
            isGuest ? (
              <div className="bg-[#141416] border border-amber-500/30 rounded-2xl p-5 text-xs text-amber-300">
                Sign in with a verified account to create, edit, or import files inside your isolated INFRA workspace.
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 h-full">
                {/* Left Sidebar: File Tree + Import/Export */}
                <div className="lg:col-span-4 bg-[#141416] border border-[#26262a] rounded-2xl p-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-white">Workspace Files ({files.length})</span>
                    <div className="flex items-center gap-1.5">
                      <input
                        ref={zipInputRef}
                        type="file"
                        accept=".zip"
                        onChange={handleImportZip}
                        className="hidden"
                      />
                      <button
                        type="button"
                        onClick={() => zipInputRef.current?.click()}
                        title="Import ZIP archive"
                        className="min-h-[32px] px-2.5 rounded-lg bg-black border border-[#26262a] text-[11px] text-zinc-300 hover:text-white flex items-center gap-1"
                      >
                        <Upload size={12} />
                        <span>Import ZIP</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleExportZip()}
                        title="Export Workspace ZIP"
                        className="min-h-[32px] px-2.5 rounded-lg bg-black border border-[#26262a] text-[11px] text-zinc-300 hover:text-white flex items-center gap-1"
                      >
                        <Download size={12} />
                        <span>Export</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void refreshFiles()}
                        title="Refresh file tree"
                        className="min-h-[32px] min-w-[32px] rounded-lg bg-black border border-[#26262a] text-zinc-400 hover:text-white flex items-center justify-center"
                      >
                        <RefreshCw size={12} className={loadingFiles ? 'animate-spin' : ''} />
                      </button>
                    </div>
                  </div>

                  {/* Create File / Folder */}
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={newEntryPath}
                      onChange={(e) => setNewEntryPath(e.target.value)}
                      placeholder="src/app.ts or folder/"
                      className="flex-1 min-h-[36px] px-3 rounded-xl bg-black border border-[#26262a] text-xs font-mono text-white placeholder-zinc-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCreateFile()}
                      disabled={!newEntryPath.trim()}
                      title="New File"
                      className="min-h-[36px] px-2.5 rounded-xl bg-white text-black text-xs font-semibold disabled:opacity-40 flex items-center gap-1"
                    >
                      <Plus size={13} />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCreateFolder()}
                      disabled={!newEntryPath.trim()}
                      title="New Folder"
                      className="min-h-[36px] px-2.5 rounded-xl bg-black border border-[#26262a] text-zinc-200 text-xs disabled:opacity-40 flex items-center gap-1"
                    >
                      <FolderPlus size={13} />
                    </button>
                  </div>

                  {/* File Tree List */}
                  <div className="flex-1 overflow-y-auto divide-y divide-[#222226] bg-black border border-[#26262a] rounded-xl max-h-[430px]">
                    {files.length === 0 ? (
                      <div className="p-6 text-center text-xs text-zinc-500">
                        Workspace is empty. Create a file or import a ZIP above.
                      </div>
                    ) : (
                      files.map((entry) => (
                        <div
                          key={entry.path}
                          className={`px-3 py-2 flex items-center justify-between gap-2 text-xs transition-colors ${
                            selectedFile === entry.path ? 'bg-[#1c1c20] text-white' : 'text-zinc-300 hover:bg-[#141416]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => !entry.isDirectory && void handleOpenFile(entry.path)}
                            className="flex items-center gap-2 text-left min-w-0 flex-1"
                          >
                            <FileText size={13} className={entry.isDirectory ? 'text-amber-400 shrink-0' : 'text-zinc-400 shrink-0'} />
                            <span className="font-mono truncate">{entry.path}{entry.isDirectory ? '/' : ''}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteEntry(entry.path)}
                            title={`Delete ${entry.path}`}
                            className="p-1 text-zinc-500 hover:text-rose-400 shrink-0"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Right Pane: Code Editor / Markdown Preview / Snapshot History */}
                <div className="lg:col-span-8 bg-[#141416] border border-[#26262a] rounded-2xl p-4 flex flex-col gap-3">
                  {selectedFile ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#222226]">
                        <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                          <input
                            type="text"
                            value={renameTarget}
                            onChange={(e) => setRenameTarget(e.target.value)}
                            className="flex-1 min-h-[34px] px-2.5 rounded-lg bg-black border border-[#26262a] text-xs font-mono text-white focus:outline-none"
                          />
                          {renameTarget !== selectedFile && (
                            <button
                              type="button"
                              onClick={() => void handleRenameSelected()}
                              className="min-h-[34px] px-2.5 rounded-lg bg-black border border-[#26262a] text-xs text-zinc-200 hover:text-white flex items-center gap-1"
                            >
                              <Edit3 size={12} />
                              <span>Rename</span>
                            </button>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {isMarkdownFile && (
                            <button
                              type="button"
                              onClick={() => setShowMarkdownPreview(!showMarkdownPreview)}
                              className={`min-h-[34px] px-3 rounded-lg border text-xs flex items-center gap-1.5 ${
                                showMarkdownPreview
                                  ? 'bg-white text-black border-white'
                                  : 'bg-black border-[#26262a] text-zinc-300'
                              }`}
                            >
                              <Eye size={13} />
                              <span>Preview</span>
                            </button>
                          )}
                          {isJsonFile && (
                            <button
                              type="button"
                              onClick={handleValidateJson}
                              className="min-h-[34px] px-3 rounded-lg bg-black border border-[#26262a] text-xs text-zinc-300 hover:text-white"
                            >
                              Validate JSON
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleLoadHistory()}
                            className="min-h-[34px] px-3 rounded-lg bg-black border border-[#26262a] text-xs text-zinc-300 hover:text-white flex items-center gap-1.5"
                          >
                            <History size={13} />
                            <span>History</span>
                          </button>
                          <button
                            type="button"
                            disabled={savingFile || !isDirty}
                            onClick={() => void handleSaveFile()}
                            className="min-h-[34px] px-3.5 rounded-lg bg-white text-black text-xs font-semibold hover:bg-zinc-200 disabled:opacity-40 flex items-center gap-1.5"
                          >
                            <Save size={13} />
                            <span>{savingFile ? 'Saving...' : isDirty ? 'Save' : 'Saved'}</span>
                          </button>
                        </div>
                      </div>

                      {showHistory && (
                        <div className="bg-black border border-[#26262a] rounded-xl p-3 space-y-2 max-h-40 overflow-y-auto">
                          <div className="text-xs font-medium text-zinc-300">Saved Snapshots</div>
                          {fileHistory.length === 0 ? (
                            <div className="text-xs text-zinc-500">No previous snapshots for this file yet.</div>
                          ) : (
                            fileHistory.map((ver) => (
                              <div key={ver.versionId} className="flex items-center justify-between text-xs py-1 border-b border-[#222226] last:border-0">
                                <span className="font-mono text-zinc-400">
                                  {new Date(ver.savedAt).toLocaleString()} · {ver.size} bytes
                                </span>
                                <button
                                  type="button"
                                  onClick={() => void handleRestoreVersion(ver.versionId)}
                                  className="px-2.5 py-1 rounded bg-[#1c1c20] text-zinc-200 hover:bg-white hover:text-black transition-colors"
                                >
                                  Restore
                                </button>
                              </div>
                            ))
                          )}
                        </div>
                      )}

                      {showMarkdownPreview && isMarkdownFile ? (
                        <div className="flex-1 bg-black border border-[#26262a] rounded-xl p-4 prose prose-invert prose-sm max-w-none overflow-y-auto min-h-[360px]">
                          <Markdown remarkPlugins={[remarkGfm]}>{fileContent}</Markdown>
                        </div>
                      ) : (
                        <textarea
                          value={fileContent}
                          onChange={(e) => setFileContent(e.target.value)}
                          spellCheck={false}
                          className="flex-1 min-h-[360px] w-full bg-black border border-[#26262a] rounded-xl p-4 font-mono text-xs text-zinc-200 leading-relaxed focus:outline-none focus:border-zinc-500 resize-none"
                        />
                      )}
                    </>
                  ) : (
                    <div className="flex-1 flex flex-col items-center justify-center text-center py-16 text-xs text-zinc-500">
                      <FileText size={28} className="mb-3 text-zinc-600" />
                      <p>Select a file from the left pane to edit, inspect snapshot history, or preview Markdown.</p>
                    </div>
                  )}
                </div>
              </div>
            )
          )}

          {activeTab === 'search_packages' && (
            isGuest ? (
              <div className="bg-[#141416] border border-amber-500/30 rounded-2xl p-5 text-xs text-amber-300">
                Workspace search and dependency installation require a registered account.
              </div>
            ) : (
              <div className="space-y-6">
                {/* Workspace Search */}
                <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-3">
                  <h3 className="text-sm font-semibold text-white">Workspace Search</h3>
                  <form onSubmit={handleSearchWorkspace} className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search filenames or text across files..."
                      className="flex-1 min-h-[40px] px-3.5 rounded-xl bg-black border border-[#26262a] text-xs text-white placeholder-zinc-600 focus:outline-none"
                    />
                    <select
                      value={searchMode}
                      onChange={(e) => setSearchMode(e.target.value as 'content' | 'files')}
                      className="min-h-[40px] px-3 rounded-xl bg-black border border-[#26262a] text-xs text-white"
                    >
                      <option value="content">File Content</option>
                      <option value="files">File Names</option>
                    </select>
                    <button
                      type="submit"
                      disabled={searching || !searchQuery.trim()}
                      className="min-h-[40px] px-4 rounded-xl bg-white text-black text-xs font-semibold hover:bg-zinc-200 disabled:opacity-50"
                    >
                      {searching ? 'Searching...' : 'Search'}
                    </button>
                  </form>

                  {searchResults.length > 0 && (
                    <div className="bg-black border border-[#26262a] rounded-xl divide-y divide-[#222226] max-h-56 overflow-y-auto text-xs">
                      {searchResults.map((res, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => {
                            setActiveTab('explorer');
                            void handleOpenFile(res.path);
                          }}
                          className="w-full text-left px-3.5 py-2.5 hover:bg-[#141416] transition-colors"
                        >
                          <div className="font-mono text-white">
                            {res.path}
                            {res.line ? `:${res.line}` : ''}
                          </div>
                          {res.snippet && <div className="text-zinc-400 font-mono truncate mt-0.5">{res.snippet}</div>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Package Installer */}
                <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-semibold text-white">Sandbox Package Manager</h3>
                      <p className="text-xs text-zinc-400">
                        Detected project: {projectInfo?.projectTypes.join(' · ') || 'Custom'}
                      </p>
                    </div>
                  </div>

                  <form onSubmit={handleInstallPkg} className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={pkgInput}
                      onChange={(e) => setPkgInput(e.target.value)}
                      placeholder="Package name (e.g. zod or requests)"
                      className="flex-1 min-h-[40px] px-3.5 rounded-xl bg-black border border-[#26262a] text-xs font-mono text-white placeholder-zinc-600 focus:outline-none"
                    />
                    <select
                      value={pkgManager}
                      onChange={(e) => setPkgManager(e.target.value as 'auto' | 'npm' | 'pip')}
                      className="min-h-[40px] px-3 rounded-xl bg-black border border-[#26262a] text-xs text-white"
                    >
                      <option value="auto">Auto</option>
                      <option value="npm">npm</option>
                      <option value="pip">pip</option>
                    </select>
                    <button
                      type="submit"
                      disabled={pkgBusy || !pkgInput.trim()}
                      className="min-h-[40px] px-4 rounded-xl bg-white text-black text-xs font-semibold hover:bg-zinc-200 disabled:opacity-50"
                    >
                      {pkgBusy ? 'Working...' : 'Install'}
                    </button>
                  </form>

                  <div className="bg-black border border-[#26262a] rounded-xl divide-y divide-[#222226] text-xs">
                    {packages.length === 0 ? (
                      <div className="p-4 text-zinc-500 text-center">No workspace packages tracked yet.</div>
                    ) : (
                      packages.map((pkg) => (
                        <div key={`${pkg.manager}-${pkg.name}`} className="px-4 py-2.5 flex items-center justify-between">
                          <div className="font-mono">
                            <span className="text-white">{pkg.name}</span>
                            <span className="text-zinc-500 ml-2">{pkg.version} · {pkg.manager}</span>
                          </div>
                          <button
                            type="button"
                            disabled={pkgBusy}
                            onClick={() => void handleUninstallPkg(pkg)}
                            className="text-zinc-400 hover:text-rose-400"
                          >
                            Remove
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )
          )}

          {activeTab === 'devtools' && <DeveloperToolsTab isGuest={isGuest} workspaceId={workspaceId} />}

          {activeTab === 'agent' && <ActivityTimelineTab isGuest={isGuest} workspaceId={workspaceId} />}

          {activeTab === 'brain' && (
            <div className="space-y-5">
              <div>
                <h3 className="text-sm font-semibold text-white">Private Knowledge Graph</h3>
                <p className="text-xs text-zinc-400">
                  Explicit personal facts, coding preferences, and guidelines remembered exclusively for your account.
                </p>
              </div>

              <form onSubmit={handleAddNode} className="p-4 bg-[#141416] border border-[#26262a] rounded-2xl space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <input
                    type="text"
                    placeholder="Knowledge Title (e.g., Tech Stack)"
                    value={newNodeTitle}
                    onChange={(e) => setNewNodeTitle(e.target.value)}
                    className="bg-black border border-[#26262a] rounded-xl px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none sm:col-span-2"
                  />
                  <select
                    value={newNodeCategory}
                    onChange={(e) => setNewNodeCategory(e.target.value as any)}
                    className="bg-black border border-[#26262a] rounded-xl px-3 py-2 text-xs text-white outline-none"
                  >
                    <option value="preference">Preference</option>
                    <option value="fact">Personal Fact</option>
                    <option value="skill">Skill</option>
                    <option value="project">Active Project</option>
                  </select>
                </div>

                <textarea
                  rows={2}
                  placeholder="Content or instruction..."
                  value={newNodeContent}
                  onChange={(e) => setNewNodeContent(e.target.value)}
                  className="w-full bg-black border border-[#26262a] rounded-xl px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none resize-none"
                />

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={isAddingNode || !newNodeTitle.trim() || !newNodeContent.trim()}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white text-black text-xs font-semibold disabled:opacity-40"
                  >
                    <Plus size={14} />
                    {isAddingNode ? 'Adding...' : 'Add Knowledge Node'}
                  </button>
                </div>
              </form>

              <div className="space-y-2">
                {isLoadingNodes ? (
                  <p className="text-xs text-zinc-500 text-center py-6">Loading isolated brain nodes...</p>
                ) : knowledgeNodes.length === 0 ? (
                  <div className="text-center py-8 border border-[#26262a] bg-[#141416] rounded-2xl">
                    <BookOpen size={24} className="mx-auto text-zinc-500 mb-2" />
                    <p className="text-xs text-zinc-400">No knowledge nodes recorded yet.</p>
                  </div>
                ) : (
                  knowledgeNodes.map((node) => (
                    <div key={node.nodeId} className="p-3.5 bg-[#141416] border border-[#26262a] rounded-xl flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-xs font-semibold text-white">{node.title}</span>
                          <span className="text-[10px] uppercase font-mono text-zinc-400">· {node.category}</span>
                        </div>
                        <p className="text-xs text-zinc-300 leading-relaxed">{node.content}</p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDeleteNode(node.nodeId)}
                        className="text-zinc-500 hover:text-rose-400 p-1.5"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {activeTab === 'browser' && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-white">Isolated Private AI Browser</h3>
                <p className="text-xs text-zinc-400">
                  Fetch public HTTPS webpages through SSRF-hardened backend proxy rules.
                </p>
              </div>

              <div className="flex gap-2">
                <div className="flex-1 relative">
                  <input
                    type="text"
                    placeholder="Enter HTTPS URL or search query..."
                    value={browserUrl}
                    onChange={(e) => setBrowserUrl(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && void handleRunPrivateBrowser()}
                    className="w-full bg-black border border-[#26262a] rounded-xl pl-9 pr-3 min-h-[40px] text-xs text-white placeholder-zinc-500 outline-none"
                  />
                  <Search size={14} className="absolute left-3 top-3 text-zinc-500" />
                </div>
                <button
                  type="button"
                  onClick={() => void handleRunPrivateBrowser()}
                  disabled={isBrowsing || !browserUrl.trim()}
                  className="px-4 min-h-[40px] rounded-xl bg-white text-black text-xs font-semibold disabled:opacity-40"
                >
                  {isBrowsing ? 'Fetching...' : 'Fetch'}
                </button>
              </div>

              {browserResult && (
                <div className="p-4 bg-[#141416] border border-[#26262a] rounded-2xl space-y-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-white">
                    <Globe size={14} />
                    <span>{browserResult.title}</span>
                  </div>
                  <div className="text-xs text-zinc-300 font-mono max-h-64 overflow-y-auto whitespace-pre-wrap leading-relaxed">
                    {browserResult.text}
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'assistant' && (
            <div className="space-y-4 bg-[#141416] border border-[#26262a] rounded-2xl p-5">
              <div>
                <h3 className="text-sm font-semibold text-white">PAIP Assistant Profile</h3>
                <p className="text-xs text-zinc-400">Configure behavioral traits and persistent workspace identity.</p>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1">Assistant Name</label>
                <input
                  type="text"
                  value={assistantName}
                  onChange={(e) => setAssistantName(e.target.value)}
                  className="w-full bg-black border border-[#26262a] rounded-xl px-3 min-h-[40px] text-xs text-white outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1">Reasoning Profile</label>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    { id: 'balanced', label: 'Balanced', desc: 'Natural & helpful' },
                    { id: 'creative', label: 'Creative', desc: 'Expressive' },
                    { id: 'technical', label: 'Technical', desc: 'Analytical' },
                    { id: 'concise', label: 'Concise', desc: 'Direct & brief' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setPersonality(opt.id as any)}
                      className={`p-3 rounded-xl border text-left transition-colors ${
                        personality === opt.id
                          ? 'bg-white text-black border-white'
                          : 'bg-black border-[#26262a] text-zinc-300'
                      }`}
                    >
                      <div className="text-xs font-semibold">{opt.label}</div>
                      <div className={`text-[10px] ${personality === opt.id ? 'text-zinc-700' : 'text-zinc-500'}`}>
                        {opt.desc}
                      </div>
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-zinc-300 mb-1">Custom System Directives</label>
                <textarea
                  rows={3}
                  value={customInstructions}
                  onChange={(e) => setCustomInstructions(e.target.value)}
                  className="w-full bg-black border border-[#26262a] rounded-xl px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none resize-none"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void handleSaveAssistantConfig()}
                  disabled={isSavingProfile}
                  className="flex items-center gap-1.5 px-4 min-h-[40px] rounded-xl bg-white text-black text-xs font-semibold disabled:opacity-40"
                >
                  <Check size={14} />
                  {isSavingProfile ? 'Saving...' : 'Save Configuration'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default PrivateWorkspaceDrawer;
