import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Zap,
  Globe,
  Cpu,
  Lock,
} from 'lucide-react';
import {
  AiConnectionInfo,
  ProviderId,
  ProviderPreference,
  ProviderVerificationStatus,
  TaskRoutingPrefs,
} from '../../types';
import {
  getAiConnections,
  updateAiConnection,
  updateTaskRouting,
  verifyAiConnection,
} from '../../services/aiConnectionsService';

interface AiConnectionsTabProps {
  isGuest?: boolean;
}

const STATUS_META: Record<ProviderVerificationStatus, { label: string; tone: string }> = {
  verified: { label: 'Verified', tone: 'text-emerald-400' },
  unverified: { label: 'Not verified', tone: 'text-zinc-400' },
  missing_api_key: { label: 'Missing API key', tone: 'text-amber-400' },
  missing_model_env: { label: 'Missing model env', tone: 'text-amber-400' },
  auth_failed: { label: 'Authentication failed', tone: 'text-rose-400' },
  rate_limited: { label: 'Rate limited', tone: 'text-amber-400' },
  unreachable: { label: 'Unreachable', tone: 'text-rose-400' },
};

const ROUTING_OPTIONS: Array<{ value: ProviderPreference; label: string }> = [
  { value: 'auto', label: 'Auto (Smart Routing)' },
  { value: 'claude', label: 'Claude (Anthropic)' },
  { value: 'chatgpt', label: 'ChatGPT (OpenAI)' },
  { value: 'gemini', label: 'Gemini (Google)' },
  { value: 'codex', label: 'Codex (Coding)' },
];

export const AiConnectionsTab: React.FC<AiConnectionsTabProps> = ({ isGuest = false }) => {
  const [providers, setProviders] = useState<AiConnectionInfo[]>([]);
  const [routing, setRouting] = useState<TaskRoutingPrefs>({
    general: 'auto',
    coding: 'codex',
    research: 'gemini',
    file_editing: 'claude',
    fallbackEnabled: true,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({});
  const [baseUrlDrafts, setBaseUrlDrafts] = useState<Record<string, string>>({});
  const [modelDrafts, setModelDrafts] = useState<Record<string, string>>({});
  const [busyProvider, setBusyProvider] = useState<ProviderId | null>(null);
  const [verifyingProvider, setVerifyingProvider] = useState<ProviderId | null>(null);
  const [savingRouting, setSavingRouting] = useState(false);

  const loadOverview = async () => {
    setLoading(true);
    setError(null);
    try {
      const overview = await getAiConnections();
      setProviders(overview.providers);
      setRouting(overview.routing);
      const urls: Record<string, string> = {};
      const models: Record<string, string> = {};
      for (const p of overview.providers) {
        urls[p.provider] = p.baseUrl || '';
        models[p.provider] = p.modelName || '';
      }
      setBaseUrlDrafts(urls);
      setModelDrafts(models);
    } catch (err: any) {
      setError(err?.message || 'Unable to load AI connections.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
  }, []);

  const handleSaveProvider = async (providerInfo: AiConnectionInfo, overrides?: { enabled?: boolean; clearApiKey?: boolean }) => {
    if (isGuest) return;
    setBusyProvider(providerInfo.provider);
    setError(null);
    setNotice(null);
    try {
      const apiKey = providerInfo.allowUserApiKeyInput ? keyDrafts[providerInfo.provider]?.trim() : undefined;
      const updated = await updateAiConnection(providerInfo.provider, {
        enabled: overrides?.enabled ?? providerInfo.enabled,
        ...(apiKey ? { apiKey } : {}),
        ...(overrides?.clearApiKey ? { clearApiKey: true } : {}),
        ...(providerInfo.allowUserApiKeyInput ? { baseUrl: baseUrlDrafts[providerInfo.provider]?.trim() || '' } : {}),
        modelOverride: modelDrafts[providerInfo.provider]?.trim() || '',
      });
      setProviders(updated.providers);
      setRouting(updated.routing);
      if (apiKey || overrides?.clearApiKey) {
        setKeyDrafts((prev) => ({ ...prev, [providerInfo.provider]: '' }));
      }
      setNotice(
        overrides?.clearApiKey
          ? `Removed stored user key for ${providerInfo.label}.`
          : `Saved ${providerInfo.label} configuration.`
      );
    } catch (err: any) {
      setError(err?.message || `Failed to save ${providerInfo.label}.`);
    } finally {
      setBusyProvider(null);
    }
  };

  const handleVerifyProvider = async (providerInfo: AiConnectionInfo) => {
    if (isGuest) return;
    setVerifyingProvider(providerInfo.provider);
    setError(null);
    setNotice(null);
    try {
      const res = await verifyAiConnection(providerInfo.provider);
      if (res.snapshot) {
        setProviders(res.snapshot.providers);
        setRouting(res.snapshot.routing);
      } else {
        await loadOverview();
      }
      if (res.ok) {
        setNotice(`${providerInfo.label}: ${res.message}`);
      } else {
        setError(`${providerInfo.label}: ${res.message}`);
      }
    } catch (err: any) {
      setError(err?.message || `Verification failed for ${providerInfo.label}.`);
    } finally {
      setVerifyingProvider(null);
    }
  };

  const handleRoutingChange = async (patch: Partial<TaskRoutingPrefs>) => {
    if (isGuest) return;
    const next = { ...routing, ...patch };
    setRouting(next);
    setSavingRouting(true);
    setError(null);
    try {
      const updated = await updateTaskRouting(next);
      setProviders(updated.providers);
      setRouting(updated.routing);
      setNotice('Task routing preferences saved.');
    } catch (err: any) {
      setError(err?.message || 'Failed to save routing preferences.');
    } finally {
      setSavingRouting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 flex items-start gap-3.5">
        <ShieldCheck className="w-5 h-5 text-zinc-300 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <h3 className="text-sm font-medium text-white">Official API Credentials &amp; Privacy</h3>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Consumer subscriptions (ChatGPT Plus, Claude Pro, or Gemini Advanced) do not unlock external API billing or API keys.
            Keys you save here are encrypted with AES-256-GCM on the server and never sent back to the browser.
            Gemini uses server-managed environment credentials exclusively.
          </p>
        </div>
      </div>

      {isGuest && (
        <div className="bg-[#141416] border border-amber-500/30 rounded-2xl p-4 text-xs text-amber-300">
          Sign in with a verified account to connect custom API keys or modify task routing. Guest mode uses shared server routing within chat limits.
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

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {[1, 2, 3, 4].map((item) => (
            <div key={item} className="h-52 bg-[#141416] border border-[#26262a] rounded-2xl animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {providers.map((p) => {
            const statusMeta = STATUS_META[p.verificationStatus] || STATUS_META.unverified;
            const isSaving = busyProvider === p.provider;
            const isVerifying = verifyingProvider === p.provider;

            return (
              <div
                key={p.provider}
                className="bg-[#141416] border border-[#26262a] hover:border-[#34343a] rounded-2xl p-5 flex flex-col justify-between gap-4 transition-colors"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-semibold text-white">{p.label}</h4>
                        <span className={`text-xs font-medium ${statusMeta.tone}`}>
                          · {statusMeta.label}
                        </span>
                      </div>
                      <p className="text-xs text-zinc-400 mt-1">
                        Source: <span className="text-zinc-200">{p.keySource === 'user_connection' ? 'Encrypted user key' : p.keySource === 'server_env' ? 'Server env' : 'None'}</span>
                        {' · '}
                        Model: <span className="text-zinc-200 font-mono">{p.modelName || `Unset (${p.modelEnvVar})`}</span>
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={isGuest || isSaving}
                      onClick={() => handleSaveProvider(p, { enabled: !p.enabled })}
                      className={`min-h-[36px] px-3 rounded-lg text-xs font-medium border transition-colors ${
                        p.enabled
                          ? 'bg-white text-black border-white hover:bg-zinc-200'
                          : 'bg-[#1c1c20] text-zinc-400 border-[#2e2e34] hover:text-white'
                      } disabled:opacity-50`}
                    >
                      {p.enabled ? 'Enabled' : 'Disabled'}
                    </button>
                  </div>

                  <p className="text-[11px] text-zinc-500 leading-relaxed">
                    {p.subscriptionNote}
                  </p>

                  {p.lastError && (
                    <p className="text-[11px] text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-lg px-2.5 py-1.5">
                      {p.lastError}
                    </p>
                  )}

                  {p.allowUserApiKeyInput ? (
                    <div className="space-y-2.5 pt-1">
                      <div>
                        <label className="block text-[11px] text-zinc-400 mb-1">
                          API Key {p.hasCustomKey ? '(Stored encrypted — enter new key to rotate)' : ''}
                        </label>
                        <div className="flex items-center gap-2">
                          <div className="relative flex-1">
                            <KeyRound className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="password"
                              disabled={isGuest}
                              value={keyDrafts[p.provider] || ''}
                              onChange={(e) => setKeyDrafts((prev) => ({ ...prev, [p.provider]: e.target.value }))}
                              placeholder={p.hasCustomKey ? '••••••••••••••••••••' : `Paste ${p.label} API key`}
                              className="w-full min-h-[40px] pl-9 pr-3 rounded-xl bg-black border border-[#26262a] text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
                            />
                          </div>
                          {p.hasCustomKey && (
                            <button
                              type="button"
                              disabled={isGuest || isSaving}
                              onClick={() => handleSaveProvider(p, { clearApiKey: true })}
                              title="Remove stored API key"
                              className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-black border border-[#26262a] text-zinc-400 hover:text-rose-400 hover:border-rose-500/40 transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[11px] text-zinc-400 mb-1">Model Override</label>
                          <div className="relative">
                            <Cpu className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="text"
                              disabled={isGuest}
                              value={modelDrafts[p.provider] ?? ''}
                              onChange={(e) => setModelDrafts((prev) => ({ ...prev, [p.provider]: e.target.value }))}
                              placeholder={`Uses ${p.modelEnvVar}`}
                              className="w-full min-h-[40px] pl-9 pr-3 rounded-xl bg-black border border-[#26262a] text-xs text-white placeholder-zinc-600 font-mono focus:outline-none focus:border-zinc-500"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-[11px] text-zinc-400 mb-1">HTTPS Endpoint (Optional)</label>
                          <div className="relative">
                            <Globe className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="url"
                              disabled={isGuest}
                              value={baseUrlDrafts[p.provider] ?? ''}
                              onChange={(e) => setBaseUrlDrafts((prev) => ({ ...prev, [p.provider]: e.target.value }))}
                              placeholder="https://..."
                              className="w-full min-h-[40px] pl-9 pr-3 rounded-xl bg-black border border-[#26262a] text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-xl bg-black border border-[#26262a] p-3 flex items-center gap-2.5 text-xs text-zinc-400">
                      <Lock className="w-4 h-4 text-zinc-500 shrink-0" />
                      <span>
                        Server-managed credentials only (<span className="font-mono text-zinc-300">GEMINI_API_KEY</span> &amp; <span className="font-mono text-zinc-300">{p.modelEnvVar}</span>). Client API key input is disabled for security.
                      </span>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#222226]">
                  <span className="text-[11px] text-zinc-500 tabular-nums">
                    {p.lastVerifiedAt ? `Checked ${new Date(p.lastVerifiedAt).toLocaleTimeString()}` : 'Not tested yet'}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isGuest || isVerifying}
                      onClick={() => handleVerifyProvider(p)}
                      className="min-h-[38px] px-3 rounded-xl bg-[#1c1c20] border border-[#2e2e34] text-xs font-medium text-zinc-200 hover:bg-[#26262c] disabled:opacity-50 flex items-center gap-1.5"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isVerifying ? 'animate-spin' : ''}`} />
                      <span>{isVerifying ? 'Testing...' : 'Test Connection'}</span>
                    </button>
                    {p.allowUserApiKeyInput && (
                      <button
                        type="button"
                        disabled={isGuest || isSaving}
                        onClick={() => handleSaveProvider(p)}
                        className="min-h-[38px] px-3.5 rounded-xl bg-white text-black text-xs font-semibold hover:bg-zinc-200 disabled:opacity-50"
                      >
                        {isSaving ? 'Saving...' : 'Save'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Task Routing Matrix */}
      <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Task Routing &amp; Automatic Failover</h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              Choose default AI providers by task type when Auto mode is active.
            </p>
          </div>
          <button
            type="button"
            disabled={isGuest || savingRouting}
            onClick={() => handleRoutingChange({ fallbackEnabled: !routing.fallbackEnabled })}
            className={`min-h-[40px] px-3.5 rounded-xl border text-xs font-medium flex items-center gap-2 transition-colors ${
              routing.fallbackEnabled
                ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                : 'bg-black border-[#26262a] text-zinc-400'
            } disabled:opacity-50`}
          >
            <Zap className="w-3.5 h-3.5" />
            <span>Auto-Fallback {routing.fallbackEnabled ? 'On' : 'Off'}</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {(
            [
              ['general', 'General Chat'],
              ['coding', 'Coding & Debugging'],
              ['research', 'Web Research'],
              ['file_editing', 'File & Workspace Edits'],
            ] as const
          ).map(([field, label]) => (
            <div key={field} className="space-y-1.5">
              <label className="block text-xs text-zinc-400">{label}</label>
              <select
                disabled={isGuest || savingRouting}
                value={routing[field]}
                onChange={(e) => handleRoutingChange({ [field]: e.target.value as ProviderPreference })}
                className="w-full min-h-[40px] px-3 rounded-xl bg-black border border-[#26262a] text-xs text-white focus:outline-none focus:border-zinc-500"
              >
                {ROUTING_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
