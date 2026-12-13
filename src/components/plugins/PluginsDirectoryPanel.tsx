import React, { useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Search,
  Plug,
  CheckCircle2,
  AlertCircle,
  Settings2,
  Play,
  ExternalLink,
  Copy,
  Check,
  Loader2,
  ShieldCheck,
  X,
  RefreshCw,
} from 'lucide-react';
import {
  IntegrationCategory,
  IntegrationId,
  IntegrationPublicView,
  IntegrationQueryResult,
  connectGoogleWorkspacePlugin,
  disconnectIntegrationPlugin,
  fetchIntegrations,
  queryIntegrationPlugin,
  startOAuthIntegrationPopup,
  updateIntegrationPluginSettings,
} from '../../services/integrationsService';
import { sanitizeExternalHref } from '../../utils/safeUrl';
import { cn } from '../../lib/utils';

const CATEGORIES: Array<'All' | IntegrationCategory> = [
  'All',
  'Google Workspace',
  'Developer & Code',
  'Productivity',
  'Cloud Storage',
  'Communication',
  'Design & Product',
];

const IntegrationBrandIcon: React.FC<{ id: IntegrationId }> = ({ id }) => {
  switch (id) {
    case 'google_drive':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
          <path fill="#0F9D58" d="M7.7 3.5h8.6l-4.3 7.4L7.7 3.5z" />
          <path fill="#4285F4" d="M12 10.9l4.3-7.4 4.7 8.1-4.3 7.4H7.3l4.7-8.1z" />
          <path fill="#FBBC05" d="M7.7 3.5L3 11.6l4.3 7.4L12 10.9 7.7 3.5z" />
        </svg>
      );
    case 'gmail':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
          <path fill="#4285F4" d="M3 7.5v9c0 .8.7 1.5 1.5 1.5H7v-6.8L3 7.5z" />
          <path fill="#34A853" d="M21 7.5v9c0 .8-.7 1.5-1.5 1.5H17v-6.8l4-3.7z" />
          <path fill="#FBBC05" d="M17 11.2V6.3L21 7.5l-4 3.7z" />
          <path fill="#EA4335" d="M7 11.2l5 3.7 5-3.7V6.3L12 10 7 6.3v4.9z" />
          <path fill="#C5221F" d="M3 7.5l4-1.2v4.9L3 7.5z" />
        </svg>
      );
    case 'google_calendar':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
          <rect x="3" y="4" width="18" height="17" rx="3" fill="#FFFFFF" />
          <path fill="#4285F4" d="M3 7a3 3 0 013-3h12a3 3 0 013 3v2H3V7z" />
          <path fill="#34A853" d="M17 21h1a3 3 0 003-3v-1h-4v4z" />
          <path fill="#FBBC05" d="M7 21h10v-4H7v4z" />
          <path fill="#EA4335" d="M3 17v1a3 3 0 003 3h1v-4H3z" />
          <text x="12" y="15.5" textAnchor="middle" fontSize="6.5" fontWeight="700" fill="#1F2937">31</text>
        </svg>
      );
    case 'google_sheets':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
          <path fill="#0F9D58" d="M6 2h8l5 5v13a2 2 0 01-2 2H6a2 2 0 01-2-2V4a2 2 0 012-2z" />
          <path fill="#87CEAC" d="M14 2l5 5h-5V2z" />
          <rect x="7" y="10" width="10" height="8" rx="0.8" fill="#FFFFFF" />
          <path stroke="#0F9D58" strokeWidth="1.1" d="M7 13.5h10M11.5 10v8" />
        </svg>
      );
    case 'github':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5 text-white" fill="currentColor" aria-hidden="true">
          <path d="M12 2C6.48 2 2 6.58 2 12.26c0 4.53 2.86 8.37 6.84 9.73.5.09.68-.22.68-.49 0-.24-.01-.88-.01-1.73-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.5-1.11-1.5-.91-.64.07-.63.07-.63 1 .07 1.53 1.06 1.53 1.06.9 1.57 2.36 1.12 2.94.86.09-.67.35-1.12.64-1.38-2.22-.26-4.56-1.14-4.56-5.06 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.31.1-2.72 0 0 .84-.28 2.75 1.05a9.4 9.4 0 015 0c1.91-1.33 2.75-1.05 2.75-1.05.55 1.41.2 2.46.1 2.72.64.72 1.03 1.63 1.03 2.75 0 3.93-2.34 4.8-4.57 5.05.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.26 10.26 0 0022 12.26C22 6.58 17.52 2 12 2z" />
        </svg>
      );
    case 'gitlab':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
          <path fill="#E24329" d="M12 21L8.4 10.2h7.2L12 21z" />
          <path fill="#FC6D26" d="M12 21l-3.6-10.8H3.1L12 21z" />
          <path fill="#FCA326" d="M3.1 10.2L2 13.7c-.1.3 0 .7.3.9L12 21 3.1 10.2z" />
          <path fill="#E24329" d="M3.1 10.2h5.3L6.1 3.2c-.1-.4-.6-.4-.8 0L3.1 10.2z" />
          <path fill="#FC6D26" d="M12 21l3.6-10.8h5.3L12 21z" />
          <path fill="#FCA326" d="M20.9 10.2l1.1 3.5c.1.3 0 .7-.3.9L12 21l8.9-10.8z" />
          <path fill="#E24329" d="M20.9 10.2h-5.3l2.3-7c.1-.4.6-.4.8 0l2.2 7z" />
        </svg>
      );
    case 'discord':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="#5865F2" aria-hidden="true">
          <path d="M19.8 5.9a16 16 0 00-4-1.2l-.2.4a14.7 14.7 0 013.5 1.4 13.3 13.3 0 00-14.2 0A14.7 14.7 0 018.4 5.1l-.2-.4a16 16 0 00-4 1.2C1.7 9.6 1 13.2 1.3 16.8a16.2 16.2 0 004.9 2.5l1-1.6a10 10 0 01-1.6-.8l.4-.3a11.4 11.4 0 0012 0l.4.3c-.5.3-1 .6-1.6.8l1 1.6a16.2 16.2 0 004.9-2.5c.4-4.2-.6-7.8-2.9-10.9zM8.8 14.6c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2zm6.4 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2z" />
        </svg>
      );
    case 'notion':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="3" fill="#FFFFFF" />
          <path fill="#111111" d="M7.4 7.3h2.1l4.8 6.8V7.3h2.2v9.4h-2l-4.9-6.9v6.9H7.4V7.3z" />
        </svg>
      );
    case 'trello':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="3" fill="#0079BF" />
          <rect x="6" y="6" width="5" height="11" rx="1" fill="#FFFFFF" />
          <rect x="13" y="6" width="5" height="7" rx="1" fill="#FFFFFF" />
        </svg>
      );
    case 'dropbox':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" fill="#0061FF" aria-hidden="true">
          <path d="M7.5 3.5L2 7l5.5 3.5L13 7 7.5 3.5zm9 0L11 7l5.5 3.5L22 7l-5.5-3.5zM2 14l5.5 3.5L13 14l-5.5-3.5L2 14zm14.5-3.5L11 14l5.5 3.5L22 14l-5.5-3.5zM7.5 18.6L12 21.5l4.5-2.9L12 15.7l-4.5 2.9z" />
        </svg>
      );
    case 'onedrive':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
          <path fill="#0364B8" d="M9.7 8.4a5.4 5.4 0 019.6 2.5 3.8 3.8 0 011.2 7.4H7a4.6 4.6 0 01-1.3-9 5.3 5.3 0 014-.9z" />
          <path fill="#28A8EA" d="M13.6 12.2a4.3 4.3 0 016.9 6.1H7a4.6 4.6 0 01.7-9.1 5.6 5.6 0 015.9 3z" />
        </svg>
      );
    case 'slack':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
          <rect x="4" y="9" width="5.5" height="2.4" rx="1.2" fill="#36C5F0" />
          <rect x="7" y="4" width="2.4" height="5.5" rx="1.2" fill="#36C5F0" />
          <rect x="12.5" y="4" width="2.4" height="5.5" rx="1.2" fill="#2EB67D" />
          <rect x="14.5" y="7" width="5.5" height="2.4" rx="1.2" fill="#2EB67D" />
          <rect x="14.5" y="12.5" width="5.5" height="2.4" rx="1.2" fill="#ECB22E" />
          <rect x="14.5" y="14.5" width="2.4" height="5.5" rx="1.2" fill="#ECB22E" />
          <rect x="9" y="14.5" width="2.4" height="5.5" rx="1.2" fill="#E01E5A" />
          <rect x="4" y="14.5" width="5.5" height="2.4" rx="1.2" fill="#E01E5A" />
        </svg>
      );
    case 'figma':
      return (
        <svg viewBox="0 0 24 24" className="w-5 h-5" aria-hidden="true">
          <path fill="#F24E1E" d="M8.5 3A2.5 2.5 0 006 5.5 2.5 2.5 0 008.5 8H11V3H8.5z" />
          <path fill="#FF7262" d="M11 3v5h2.5a2.5 2.5 0 000-5H11z" />
          <path fill="#A259FF" d="M8.5 9A2.5 2.5 0 006 11.5 2.5 2.5 0 008.5 14H11V9H8.5z" />
          <circle cx="13.5" cy="11.5" r="2.5" fill="#1ABCFE" />
          <path fill="#0ACF83" d="M8.5 15A2.5 2.5 0 006 17.5 2.5 2.5 0 008.5 20a2.5 2.5 0 002.5-2.5V15H8.5z" />
        </svg>
      );
  }
};

export interface PluginsDirectoryPanelProps {
  compact?: boolean;
  onStatusNotice?: (msg: string) => void;
}

export const PluginsDirectoryPanel: React.FC<PluginsDirectoryPanelProps> = ({
  compact = false,
  onStatusNotice,
}) => {
  const [integrations, setIntegrations] = useState<IntegrationPublicView[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState<'All' | IntegrationCategory>('All');
  const [busyId, setBusyId] = useState<IntegrationId | null>(null);
  const [expandedId, setExpandedId] = useState<IntegrationId | null>(null);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error' | 'setup';
    text: string;
    requiredEnvVars?: string[];
    callbackUrl?: string;
    popupBlockedUrl?: string;
  } | null>(null);
  const [copiedCallback, setCopiedCallback] = useState(false);

  const [queryInputs, setQueryInputs] = useState<Record<string, string>>({});
  const [queryResults, setQueryResults] = useState<Record<string, IntegrationQueryResult | null>>({});
  const [queryLoadingId, setQueryLoadingId] = useState<IntegrationId | null>(null);

  const loadList = async () => {
    setLoading(true);
    setLoadError(null);
    const res = await fetchIntegrations();
    if (res.error) {
      setLoadError(res.error);
    } else {
      setIntegrations(res.integrations);
    }
    setLoading(false);
  };

  useEffect(() => {
    void loadList();
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return integrations.filter((item) => {
      if (category !== 'All' && item.category !== category) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q)
      );
    });
  }, [integrations, category, search]);

  const connectedCount = useMemo(
    () => integrations.filter((i) => i.connected).length,
    [integrations]
  );

  const handleConnect = async (item: IntegrationPublicView) => {
    setBusyId(item.id);
    setNotice(null);

    const res =
      item.authType === 'google_workspace'
        ? await connectGoogleWorkspacePlugin(item.id as 'google_drive' | 'gmail' | 'google_calendar' | 'google_sheets')
        : await startOAuthIntegrationPopup(item.id);

    setBusyId(null);

    if (res.ok) {
      if (res.integrations) setIntegrations(res.integrations);
      else await loadList();
      const msg = `${item.name} connected${res.accountLabel ? ` (${res.accountLabel})` : ''}.`;
      setNotice({ type: 'success', text: msg });
      onStatusNotice?.(msg);
      return;
    }

    if (res.configRequired) {
      setNotice({
        type: 'setup',
        text: res.message || `${item.name} needs OAuth credentials configured on the backend server.`,
        requiredEnvVars: res.requiredEnvVars || item.requiredEnvVars,
        callbackUrl: res.callbackUrl || item.callbackUrl,
      });
      setExpandedId(item.id);
      return;
    }

    if (res.popupBlockedUrl) {
      setNotice({
        type: 'setup',
        text: res.message || 'Popup blocked. Open the link below to authorize.',
        popupBlockedUrl: res.popupBlockedUrl,
      });
      return;
    }

    if (res.message) {
      setNotice({ type: 'error', text: res.message });
    }
  };

  const handleDisconnect = async (item: IntegrationPublicView) => {
    setBusyId(item.id);
    setNotice(null);
    const res = await disconnectIntegrationPlugin(item.id);
    setBusyId(null);
    if (res.ok && res.integrations) {
      setIntegrations(res.integrations);
      setQueryResults((prev) => ({ ...prev, [item.id]: null }));
      const msg = `${item.name} disconnected.`;
      setNotice({ type: 'success', text: msg });
      onStatusNotice?.(msg);
    } else if (res.error) {
      setNotice({ type: 'error', text: res.error });
    }
  };

  const handleToggleSetting = async (
    item: IntegrationPublicView,
    patch: { enabled?: boolean; autoContext?: boolean; readOnly?: boolean }
  ) => {
    const res = await updateIntegrationPluginSettings(item.id, {
      enabled: patch.enabled,
      settings:
        patch.autoContext !== undefined || patch.readOnly !== undefined
          ? { autoContext: patch.autoContext, readOnly: patch.readOnly }
          : undefined,
    });
    if (res.ok && res.integrations) {
      setIntegrations(res.integrations);
    } else if (res.error) {
      setNotice({ type: 'error', text: res.error });
    }
  };

  const handleRunQuery = async (item: IntegrationPublicView) => {
    setQueryLoadingId(item.id);
    const result = await queryIntegrationPlugin(item.id, queryInputs[item.id] || '');
    setQueryResults((prev) => ({ ...prev, [item.id]: result }));
    setQueryLoadingId(null);
    if (result.needsReconnect || result.status === 'expired_reconnect_required') {
      await loadList();
      setNotice({
        type: 'error',
        text: result.message || `${item.name} authorization expired. Please reconnect.`,
      });
    }
  };

  const copyCallbackUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCallback(true);
      setTimeout(() => setCopiedCallback(false), 2000);
    } catch {}
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white tracking-tight">Connected Integrations Directory</h3>
          <p className="text-xs text-zinc-400">
            <span className="tabular-nums">{connectedCount}</span> of{' '}
            <span className="tabular-nums">{integrations.length || 13}</span> services connected · Per-user encrypted OAuth
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadList()}
          className="self-start sm:self-auto min-h-[36px] px-3 py-1.5 rounded-xl bg-[#141416] hover:bg-[#1c1c20] border border-[#26262a] text-xs font-medium text-zinc-300 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Refresh Status
        </button>
      </div>

      {/* Search + Category Filter Bar */}
      <div className="space-y-2.5">
        <div className="relative">
          <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-zinc-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search Google Drive, GitHub, Gmail, Slack, Figma..."
            className="w-full h-10 pl-10 pr-9 rounded-xl bg-[#141416] border border-[#26262a] text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500 transition-colors"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-white cursor-pointer"
            >
              <X size={14} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
          {CATEGORIES.map((cat) => {
            const active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={cn(
                  'min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer border',
                  active
                    ? 'bg-white text-black border-white'
                    : 'bg-[#141416] text-zinc-400 border-[#26262a] hover:text-white hover:bg-[#1c1c20]'
                )}
              >
                {cat}
              </button>
            );
          })}
        </div>
      </div>

      {/* Inline Feedback / Setup Requirement Banner */}
      <AnimatePresence>
        {notice && (
          <motion.div
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className={cn(
              'p-3.5 rounded-xl border text-xs space-y-2',
              notice.type === 'success' && 'bg-[#0f1d14] border-emerald-700/50 text-emerald-200',
              notice.type === 'error' && 'bg-[#201012] border-red-800/60 text-red-200',
              notice.type === 'setup' && 'bg-[#17150d] border-amber-700/50 text-amber-100'
            )}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2">
                {notice.type === 'success' ? (
                  <CheckCircle2 size={15} className="text-emerald-400 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle
                    size={15}
                    className={notice.type === 'setup' ? 'text-amber-400 shrink-0 mt-0.5' : 'text-red-400 shrink-0 mt-0.5'}
                  />
                )}
                <span>{notice.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-zinc-400 hover:text-white shrink-0 cursor-pointer"
                aria-label="Dismiss notice"
              >
                <X size={14} />
              </button>
            </div>

            {notice.requiredEnvVars && notice.requiredEnvVars.length > 0 && (
              <div className="pl-6 space-y-1 text-[11px] text-zinc-300">
                <div>
                  Required server variables:{' '}
                  <code className="font-mono text-amber-200">{notice.requiredEnvVars.join(', ')}</code>
                </div>
                {notice.callbackUrl && (
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-zinc-400">OAuth Callback URL:</span>
                    <code className="font-mono text-zinc-200 break-all">{notice.callbackUrl}</code>
                    <button
                      type="button"
                      onClick={() => void copyCallbackUrl(notice.callbackUrl!)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[11px] text-white cursor-pointer"
                    >
                      {copiedCallback ? <Check size={11} /> : <Copy size={11} />}
                      <span>{copiedCallback ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {notice.popupBlockedUrl && sanitizeExternalHref(notice.popupBlockedUrl) && (
              <div className="pl-6">
                <a
                  href={sanitizeExternalHref(notice.popupBlockedUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white text-black font-semibold text-xs hover:bg-zinc-200 transition-colors"
                >
                  <ExternalLink size={13} />
                  <span>Open Authorization Page</span>
                </a>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Grid */}
      {loading ? (
        <div className={cn('grid gap-3', compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2')}>
          {[1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="h-32 rounded-2xl bg-[#141416] border border-[#26262a] animate-pulse"
            />
          ))}
        </div>
      ) : loadError ? (
        <div className="p-6 rounded-2xl bg-[#141416] border border-[#26262a] text-center space-y-2">
          <p className="text-xs text-red-300">{loadError}</p>
          <button
            type="button"
            onClick={() => void loadList()}
            className="min-h-[36px] px-4 py-1.5 rounded-xl bg-white text-black text-xs font-semibold hover:bg-zinc-200 cursor-pointer"
          >
            Retry
          </button>
        </div>
      ) : filtered.length === 0 ? (
        <div className="p-8 rounded-2xl bg-[#141416] border border-[#26262a] text-center space-y-2">
          <Plug size={20} className="mx-auto text-zinc-500" />
          <p className="text-xs text-zinc-400">No integrations match your filter.</p>
        </div>
      ) : (
        <div className={cn('grid gap-3', compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2')}>
          {filtered.map((item) => {
            const isBusy = busyId === item.id;
            const isExpanded = expandedId === item.id;
            const qRes = queryResults[item.id];
            const status = item.status || (item.connected ? 'connected' : 'not_connected');
            const isExpired = status === 'expired_reconnect_required';
            const isErrorState = status === 'error';
            const statusText = isBusy || status === 'connecting'
              ? 'Connecting...'
              : isExpired
                ? 'Expired · Reconnect required'
                : isErrorState
                  ? 'Connection error'
                  : item.connected
                    ? `Connected${item.accountLabel ? ` · ${item.accountLabel}` : ''}`
                    : item.configured
                      ? 'Ready to connect'
                      : 'Setup required';

            return (
              <div
                key={item.id}
                className={cn(
                  'rounded-2xl bg-[#141416] border transition-colors p-4 flex flex-col justify-between gap-3.5',
                  isExpired || isErrorState
                    ? 'border-amber-600/50'
                    : item.connected
                      ? 'border-emerald-700/40'
                      : 'border-[#26262a] hover:border-[#383840]'
                )}
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-xl bg-[#0c0c0e] border border-[#26262a] flex items-center justify-center shrink-0">
                        <IntegrationBrandIcon id={item.id} />
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-white truncate">{item.name}</div>
                        <div className="text-[11px] text-zinc-400 truncate">
                          {item.category}{' '}
                          <span aria-hidden="true">·</span>{' '}
                          <span
                            className={
                              isExpired
                                ? 'text-amber-400 font-medium'
                                : isErrorState
                                  ? 'text-red-400 font-medium'
                                  : item.connected
                                    ? 'text-emerald-400 font-medium'
                                    : item.configured
                                      ? 'text-zinc-300'
                                      : 'text-amber-300'
                            }
                          >
                            {statusText}
                          </span>
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : item.id)}
                      className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl text-zinc-400 hover:text-white hover:bg-[#1c1c20] transition-colors shrink-0 cursor-pointer"
                      aria-label={`Configure ${item.name}`}
                      title="Permissions & Settings"
                    >
                      <Settings2 size={16} />
                    </button>
                  </div>

                  <p className="text-xs text-zinc-400 leading-relaxed line-clamp-2">
                    {isExpired && item.lastError ? item.lastError : item.description}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  {isExpired ? (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleConnect(item)}
                        className="min-h-[40px] px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-black text-xs font-bold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw size={13} className={isBusy ? 'animate-spin' : ''} />
                        <span>{isBusy ? 'Reconnecting...' : 'Reconnect'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDisconnect(item)}
                        className="min-h-[40px] px-3.5 py-2 rounded-xl bg-red-950/40 hover:bg-red-900/50 border border-red-800/50 text-xs font-medium text-red-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        Disconnect
                      </button>
                    </>
                  ) : item.connected ? (
                    <>
                      <button
                        type="button"
                        disabled={queryLoadingId === item.id}
                        onClick={() => {
                          setExpandedId(item.id);
                          void handleRunQuery(item);
                        }}
                        className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#1e1e24] hover:bg-[#27272f] border border-[#32323a] text-xs font-medium text-white flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        {queryLoadingId === item.id ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Play size={13} />
                        )}
                        <span>{item.defaultActionLabel}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDisconnect(item)}
                        className="min-h-[40px] px-3.5 py-2 rounded-xl bg-red-950/40 hover:bg-red-900/50 border border-red-800/50 text-xs font-medium text-red-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        {isBusy ? 'Disconnecting...' : 'Disconnect'}
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="text-[11px] text-zinc-500 truncate">
                        {item.authType === 'google_workspace'
                          ? 'Google Workspace OAuth'
                          : item.configured
                            ? 'OAuth 2.0 Ready'
                            : `Requires ${item.requiredEnvVars.length} env var(s)`}
                      </span>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleConnect(item)}
                        className={cn(
                          'min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 disabled:opacity-50',
                          item.configured
                            ? 'bg-white text-black hover:bg-zinc-200'
                            : 'bg-[#1c1c20] text-zinc-200 border border-[#32323a] hover:bg-[#24242a]'
                        )}
                      >
                        {isBusy && <Loader2 size={13} className="animate-spin" />}
                        <span>{isBusy ? 'Connecting...' : item.configured ? 'Connect' : 'Check Setup'}</span>
                      </button>
                    </>
                  )}
                </div>

                {/* Expandable Permissions, Settings, & Live Query Output */}
                <AnimatePresence initial={false}>
                  {isExpanded && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      className="overflow-hidden border-t border-[#26262a] pt-3 space-y-3"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-300">
                          <ShieldCheck size={13} className="text-zinc-400" />
                          <span>Permissions Requested</span>
                        </div>
                        <ul className="text-[11px] text-zinc-400 space-y-0.5 pl-4 list-disc">
                          {item.permissionsSummary.map((perm) => (
                            <li key={perm}>{perm}</li>
                          ))}
                        </ul>
                      </div>

                      {!item.configured && item.requiredEnvVars.length > 0 && (
                        <div className="text-[11px] text-amber-200/90 space-y-1 pt-1">
                          <div>
                            Configure on server: <code className="font-mono">{item.requiredEnvVars.join(', ')}</code>
                          </div>
                          <div className="text-zinc-400 break-all">
                            Redirect URI: <code className="font-mono text-zinc-200">{item.callbackUrl}</code>
                          </div>
                        </div>
                      )}

                      {item.connected && (
                        <div className="space-y-2.5 pt-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-zinc-300">Active in workspace</span>
                            <input
                              type="checkbox"
                              checked={item.enabled}
                              onChange={(e) => void handleToggleSetting(item, { enabled: e.target.checked })}
                              className="w-4 h-4 accent-[#4285f4] cursor-pointer"
                            />
                          </div>
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-zinc-300">Allow AI context retrieval</span>
                            <input
                              type="checkbox"
                              checked={item.settings.autoContext}
                              onChange={(e) => void handleToggleSetting(item, { autoContext: e.target.checked })}
                              className="w-4 h-4 accent-[#4285f4] cursor-pointer"
                            />
                          </div>
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-zinc-300">Strict read-only mode</span>
                            <input
                              type="checkbox"
                              checked={item.settings.readOnly}
                              onChange={(e) => void handleToggleSetting(item, { readOnly: e.target.checked })}
                              className="w-4 h-4 accent-[#4285f4] cursor-pointer"
                            />
                          </div>

                          <div className="flex items-center gap-2 pt-1">
                            <input
                              type="text"
                              value={queryInputs[item.id] || ''}
                              onChange={(e) =>
                                setQueryInputs((prev) => ({ ...prev, [item.id]: e.target.value }))
                              }
                              placeholder="Optional filter query..."
                              className="flex-1 h-9 px-3 rounded-lg bg-[#0c0c0e] border border-[#26262a] text-xs text-white placeholder-zinc-500 focus:outline-none focus:border-zinc-500"
                            />
                            <button
                              type="button"
                              disabled={queryLoadingId === item.id}
                              onClick={() => void handleRunQuery(item)}
                              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white text-black text-xs font-semibold hover:bg-zinc-200 cursor-pointer shrink-0 disabled:opacity-50"
                            >
                              Run
                            </button>
                          </div>

                          {qRes && (
                            <div className="space-y-1.5 pt-1 text-xs">
                              <div className={qRes.ok ? 'text-emerald-300' : 'text-red-300'}>{qRes.message}</div>
                              {qRes.items.length > 0 && (
                                <ul className="divide-y divide-[#26262a] border border-[#26262a] rounded-xl overflow-hidden bg-[#0c0c0e]">
                                  {qRes.items.slice(0, 6).map((row, idx) => {
                                    const safeHref = row.url ? sanitizeExternalHref(row.url) : undefined;
                                    return (
                                      <li
                                        key={`${row.title}-${idx}`}
                                        className="px-3 py-2 flex items-center justify-between gap-2"
                                      >
                                        <div className="min-w-0">
                                          <div className="text-xs text-white truncate">{row.title}</div>
                                          {row.subtitle && (
                                            <div className="text-[11px] text-zinc-500 truncate">{row.subtitle}</div>
                                          )}
                                        </div>
                                        {safeHref && (
                                          <a
                                            href={safeHref}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="text-zinc-400 hover:text-white shrink-0"
                                            aria-label={`Open ${row.title}`}
                                          >
                                            <ExternalLink size={13} />
                                          </a>
                                        )}
                                      </li>
                                    );
                                  })}
                                </ul>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default PluginsDirectoryPanel;
