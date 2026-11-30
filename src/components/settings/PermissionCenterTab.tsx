import React, { useEffect, useState } from 'react';
import {
  ShieldAlert,
  FolderLock,
  Plus,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
} from 'lucide-react';
import {
  PermissionRecord,
  PermissionScope,
  PermissionScopeMeta,
  PermissionState,
} from '../../types';
import {
  getPermissions,
  revokeAllPermissions,
  updatePermissions,
} from '../../services/permissionsService';

interface PermissionCenterTabProps {
  isGuest?: boolean;
}

const STATE_OPTIONS: Array<{ value: PermissionState; label: string }> = [
  { value: 'allowed', label: 'Allow' },
  { value: 'ask', label: 'Ask' },
  { value: 'workspace_only', label: 'Workspace' },
  { value: 'denied', label: 'Deny' },
];

const GROUPS: Array<{ title: string; scopes: PermissionScope[] }> = [
  {
    title: 'Files & Directories',
    scopes: ['project_files', 'selected_folders', 'file_creation', 'file_modification', 'file_deletion'],
  },
  {
    title: 'Workspace & Developer Tools',
    scopes: ['terminal_access', 'package_installation', 'git_operations', 'build_tools', 'project_execution'],
  },
  {
    title: 'Network & Autonomous Tasks',
    scopes: ['network_access', 'browser_access', 'external_apis', 'background_tasks', 'notifications'],
  },
];

export const PermissionCenterTab: React.FC<PermissionCenterTabProps> = ({ isGuest = false }) => {
  const [catalog, setCatalog] = useState<PermissionScopeMeta[]>([]);
  const [record, setRecord] = useState<PermissionRecord | null>(null);
  const [folderInput, setFolderInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [savingScope, setSavingScope] = useState<string | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadPermissions = async () => {
    setLoading(true);
    setError(null);
    try {
      const snapshot = await getPermissions();
      setCatalog(snapshot.catalog);
      setRecord(snapshot.record);
    } catch (err: any) {
      setError(err?.message || 'Failed to load permissions.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadPermissions();
  }, []);

  const handleStateChange = async (scope: PermissionScope, state: PermissionState) => {
    if (isGuest) return;
    setSavingScope(scope);
    setError(null);
    setNotice(null);
    try {
      const updated = await updatePermissions({ [scope]: state });
      setRecord(updated);
      setNotice(`Updated "${scope.replace(/_/g, ' ')}" to ${state.replace(/_/g, ' ')}.`);
    } catch (err: any) {
      setError(err?.message || 'Failed to update permission.');
    } finally {
      setSavingScope(null);
    }
  };

  const handleAddFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isGuest || !record) return;
    const cleaned = folderInput.trim().replace(/^\/+/, '').replace(/\/+$/, '');
    if (!cleaned) return;
    if (record.selectedFolders.includes(cleaned)) {
      setFolderInput('');
      return;
    }
    const nextFolders = [...record.selectedFolders, cleaned];
    setSavingScope('selected_folders');
    setError(null);
    try {
      const updated = await updatePermissions({}, nextFolders);
      setRecord(updated);
      setFolderInput('');
      setNotice(`Added approved folder "${cleaned}".`);
    } catch (err: any) {
      setError(err?.message || 'Failed to save folder whitelist.');
    } finally {
      setSavingScope(null);
    }
  };

  const handleRemoveFolder = async (folder: string) => {
    if (isGuest || !record) return;
    const nextFolders = record.selectedFolders.filter((f) => f !== folder);
    setSavingScope('selected_folders');
    setError(null);
    try {
      const updated = await updatePermissions({}, nextFolders);
      setRecord(updated);
      setNotice(`Removed folder "${folder}".`);
    } catch (err: any) {
      setError(err?.message || 'Failed to remove folder.');
    } finally {
      setSavingScope(null);
    }
  };

  const handleRevokeAll = async () => {
    if (isGuest) return;
    setRevoking(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await revokeAllPermissions();
      setRecord(updated);
      setNotice('All elevated workspace permissions revoked to safe defaults.');
    } catch (err: any) {
      setError(err?.message || 'Failed to revoke permissions.');
    } finally {
      setRevoking(false);
    }
  };

  const metaByScope = new Map(catalog.map((c) => [c.scope, c]));

  return (
    <div className="space-y-6">
      <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <ShieldAlert className="w-5 h-5 text-zinc-300 shrink-0 mt-0.5" />
          <div>
            <h3 className="text-sm font-semibold text-white">Granular Access Control</h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              Every file, Git, package, terminal, and autonomous agent action checks these policies on the server before execution.
            </p>
          </div>
        </div>
        <button
          type="button"
          disabled={isGuest || revoking || loading}
          onClick={handleRevokeAll}
          className="min-h-[40px] px-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50 flex items-center gap-2 shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>{revoking ? 'Revoking...' : 'Revoke All Access'}</span>
        </button>
      </div>

      {isGuest && (
        <div className="bg-[#141416] border border-amber-500/30 rounded-2xl p-4 text-xs text-amber-300">
          Guest sessions cannot enable file, Git, package, or terminal execution scopes.
        </div>
      )}

      {error && (
        <div className="bg-[#141416] border border-rose-500/40 rounded-xl px-4 py-3 text-xs text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="bg-[#141416] border border-emerald-500/30 rounded-xl px-4 py-3 text-xs text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Approved Selected Folders */}
      <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-3">
        <div className="flex items-center gap-2">
          <FolderLock className="w-4 h-4 text-zinc-300" />
          <h4 className="text-sm font-medium text-white">Approved Folder Whitelist</h4>
        </div>
        <p className="text-xs text-zinc-400">
          Optional workspace subfolder prefixes (e.g. <span className="font-mono text-zinc-300">src</span>, <span className="font-mono text-zinc-300">docs</span>). Leave empty to scope across the full workspace root.
        </p>
        <form onSubmit={handleAddFolder} className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            disabled={isGuest}
            value={folderInput}
            onChange={(e) => setFolderInput(e.target.value)}
            placeholder="e.g. src/components"
            className="flex-1 min-h-[40px] px-3.5 rounded-xl bg-black border border-[#26262a] text-xs text-white placeholder-zinc-600 font-mono focus:outline-none focus:border-zinc-500"
          />
          <button
            type="submit"
            disabled={isGuest || !folderInput.trim() || savingScope === 'selected_folders'}
            className="min-h-[40px] px-4 rounded-xl bg-white text-black text-xs font-semibold hover:bg-zinc-200 disabled:opacity-50 flex items-center justify-center gap-1.5"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Folder</span>
          </button>
        </form>
        {record && record.selectedFolders.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {record.selectedFolders.map((folder) => (
              <div
                key={folder}
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-black border border-[#26262a] text-xs font-mono text-zinc-200"
              >
                <span>{folder}</span>
                <button
                  type="button"
                  disabled={isGuest}
                  onClick={() => handleRemoveFolder(folder)}
                  className="text-zinc-500 hover:text-rose-400 transition-colors"
                  title="Remove folder"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Grouped Scopes */}
      {loading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-44 bg-[#141416] border border-[#26262a] rounded-2xl animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          {GROUPS.map((group) => (
            <div key={group.title} className="bg-[#141416] border border-[#26262a] rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-[#222226]">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  {group.title}
                </h4>
              </div>
              <div className="divide-y divide-[#222226]">
                {group.scopes.map((scope) => {
                  const meta = metaByScope.get(scope);
                  if (!meta) return null;
                  const currentState = record?.scopes?.[scope] || meta.defaultState;
                  const riskColor =
                    meta.risk === 'high'
                      ? 'text-rose-400'
                      : meta.risk === 'medium'
                      ? 'text-amber-400'
                      : 'text-zinc-500';

                  return (
                    <div
                      key={scope}
                      className="px-5 py-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 hover:bg-[#1c1c20]/60 transition-colors"
                    >
                      <div className="space-y-1 max-w-xl">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-white">{meta.label}</span>
                          <span className={`text-[11px] font-medium ${riskColor}`}>
                            · {meta.risk} risk
                          </span>
                        </div>
                        <p className="text-xs text-zinc-400">{meta.description}</p>
                      </div>

                      <div className="inline-flex rounded-xl bg-black border border-[#26262a] p-1 shrink-0">
                        {STATE_OPTIONS.map((opt) => {
                          const active = currentState === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              disabled={isGuest || savingScope === scope}
                              onClick={() => handleStateChange(scope, opt.value)}
                              className={`min-h-[34px] px-3 rounded-lg text-xs font-medium transition-colors ${
                                active
                                  ? opt.value === 'denied'
                                    ? 'bg-rose-500/20 text-rose-300'
                                    : opt.value === 'allowed'
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : 'bg-[#26262a] text-white'
                                  : 'text-zinc-400 hover:text-white'
                              } disabled:opacity-50`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
