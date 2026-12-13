import React, { useEffect, useState } from 'react';
import {
  X,
  Shield,
  Users,
  Activity,
  RotateCcw,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  Cpu,
} from 'lucide-react';
import { auth } from '../../firebase';
import { getApiUrl } from '../../lib/apiBase';

interface OwnerDashboardModalProps {
  onClose: () => void;
}

interface AdminUsageUser {
  uid: string;
  tier: string;
  creditsRemaining: number;
  creditsAllocated: number;
  dailyRequestsUsed: number;
  dailyRequestLimit: number;
  dailyTokensUsed: number;
  dailyTokenLimit: number;
  totalRequests: number;
  totalTokens: number;
  estimatedCostUsdTotal: number;
  lastProvider: string | null;
  lastModel: string | null;
  updatedAt: string;
}

export const OwnerDashboardModal: React.FC<OwnerDashboardModalProps> = ({ onClose }) => {
  const [adminToken, setAdminToken] = useState('');
  const [loading, setLoading] = useState(true);
  const [unconfiguredError, setUnconfiguredError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [usageOverview, setUsageOverview] = useState<{
    totals: {
      totalUsers: number;
      totalRequests: number;
      totalTokens: number;
      totalEstimatedCostUsd: number;
    };
    users: AdminUsageUser[];
  } | null>(null);
  const [telemetry, setTelemetry] = useState<any>(null);
  const [auditReport, setAuditReport] = useState<any>(null);
  const [resetTargetUid, setResetTargetUid] = useState('');
  const [busyReset, setBusyReset] = useState(false);

  const getAdminExtraHeaders = (json = false): Record<string, string> => {
    const headers: Record<string, string> = {};
    if (json) headers['Content-Type'] = 'application/json';
    if (adminToken.trim()) headers['x-admin-token'] = adminToken.trim();
    return headers;
  };

  const fetchOwnerData = async () => {
    setLoading(true);
    setError(null);
    setUnconfiguredError(null);
    try {
      const { authFetch } = await import('../../lib/authFetch');
      const headers = getAdminExtraHeaders(false);
      const [usageRes, telemetryRes, auditRes] = await Promise.all([
        authFetch('/api/admin/usage', { headers, skipIfUnauthenticated: true }),
        authFetch('/api/admin/telemetry', { headers, skipIfUnauthenticated: true }),
        authFetch('/api/system/audit-cycle', { headers, skipIfUnauthenticated: true }),
      ]);

      const usageJson = await usageRes.json().catch(() => ({}));
      const telemetryJson = await telemetryRes.json().catch(() => ({}));
      const auditJson = await auditRes.json().catch(() => ({}));

      if (usageRes.status === 503 || usageJson?.code === 'ADMIN_TOKEN_UNCONFIGURED') {
        setUnconfiguredError(
          usageJson?.error || 'Admin endpoints are locked until ADMIN_TOKEN and OWNER_EMAILS are configured on the server.'
        );
        return;
      }

      if (!usageRes.ok) {
        setError(usageJson?.error || `Owner verification required (${usageRes.status}).`);
        return;
      }

      if (usageJson.overview) setUsageOverview(usageJson.overview);
      if (telemetryRes.ok) setTelemetry(telemetryJson);
      if (auditRes.ok && auditJson.currentReport) setAuditReport(auditJson.currentReport);
    } catch (err: any) {
      setError(err?.message || 'Unable to load owner diagnostics.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void fetchOwnerData();
  }, []);

  const handleResetQuota = async (targetUid?: string) => {
    setBusyReset(true);
    setError(null);
    setNotice(null);
    try {
      const { authFetch } = await import('../../lib/authFetch');
      const headers = getAdminExtraHeaders(true);
      const res = await authFetch('/api/admin/reset-quota', {
        method: 'POST',
        json: true,
        headers,
        skipIfUnauthenticated: true,
        body: JSON.stringify(targetUid ? { targetUid } : {}),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error || 'Reset failed.');
        return;
      }
      setNotice(data.message || `Quota reset applied for ${targetUid || 'provider cooldowns'}.`);
      setResetTargetUid('');
      await fetchOwnerData();
    } catch (err: any) {
      setError(err?.message || 'Failed to invoke reset.');
    } finally {
      setBusyReset(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-5xl max-h-[90vh] bg-[#0a0a0c] border border-[#26262a] rounded-2xl flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-[#222226] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Shield className="w-5 h-5 text-emerald-400" />
            <div>
              <h2 className="text-base font-semibold text-white">System Owner Console</h2>
              <p className="text-xs text-zinc-400">
                Server-verified admin telemetry, usage ledger, and failover controls
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] min-w-[38px] rounded-xl bg-[#141416] border border-[#26262a] flex items-center justify-center text-zinc-400 hover:text-white"
            aria-label="Close owner console"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Optional x-admin-token header input (kept in memory only) */}
          <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="flex-1">
              <div className="text-xs font-medium text-white">Runtime Admin Header (Optional)</div>
              <div className="text-[11px] text-zinc-400">
                Authenticated via verified Firebase owner session. Optionally provide an in-memory <span className="font-mono">x-admin-token</span> header for CLI-parity calls (never persisted to storage).
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="password"
                value={adminToken}
                onChange={(e) => setAdminToken(e.target.value)}
                placeholder="x-admin-token (memory only)"
                className="min-h-[38px] px-3 rounded-xl bg-black border border-[#26262a] text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
              />
              <button
                type="button"
                onClick={() => void fetchOwnerData()}
                className="min-h-[38px] px-3.5 rounded-xl bg-white text-black text-xs font-semibold hover:bg-zinc-200 flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {unconfiguredError && (
            <div className="bg-[#141416] border border-amber-500/40 rounded-2xl p-5 flex items-start gap-3 text-xs text-amber-200">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold">Fail-Closed Admin Security Active (HTTP 503)</div>
                <p className="text-amber-300/90 leading-relaxed">{unconfiguredError}</p>
              </div>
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

          {usageOverview && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-4">
                  <div className="text-xs text-zinc-400">Tracked Accounts</div>
                  <div className="text-2xl font-semibold text-white mt-1 tabular-nums">
                    {usageOverview.totals.totalUsers}
                  </div>
                </div>
                <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-4">
                  <div className="text-xs text-zinc-400">Total Requests</div>
                  <div className="text-2xl font-semibold text-white mt-1 tabular-nums">
                    {usageOverview.totals.totalRequests.toLocaleString()}
                  </div>
                </div>
                <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-4">
                  <div className="text-xs text-zinc-400">Total Tokens</div>
                  <div className="text-2xl font-semibold text-white mt-1 tabular-nums">
                    {usageOverview.totals.totalTokens.toLocaleString()}
                  </div>
                </div>
                <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-4">
                  <div className="text-xs text-zinc-400">Est. Compute Cost</div>
                  <div className="text-2xl font-semibold text-emerald-400 mt-1 tabular-nums">
                    ${usageOverview.totals.totalEstimatedCostUsd.toFixed(4)}
                  </div>
                </div>
              </div>

              {/* Quota & Cooldown Controls */}
              <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <RotateCcw className="w-4 h-4 text-zinc-300" />
                  <span className="text-xs text-zinc-200 font-medium">
                    Reset Provider Cooldowns or Specific User Quota
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={resetTargetUid}
                    onChange={(e) => setResetTargetUid(e.target.value)}
                    placeholder="Target UID (optional)"
                    className="min-h-[38px] px-3 rounded-xl bg-black border border-[#26262a] text-xs font-mono text-white placeholder-zinc-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busyReset || !resetTargetUid.trim()}
                    onClick={() => void handleResetQuota(resetTargetUid.trim())}
                    className="min-h-[38px] px-3.5 rounded-xl bg-[#1c1c20] border border-[#2e2e34] text-xs text-zinc-200 hover:bg-[#26262c] disabled:opacity-50"
                  >
                    Reset User Quota
                  </button>
                  <button
                    type="button"
                    disabled={busyReset}
                    onClick={() => void handleResetQuota()}
                    className="min-h-[38px] px-3.5 rounded-xl bg-white text-black text-xs font-semibold hover:bg-zinc-200 disabled:opacity-50"
                  >
                    Reset Provider Health
                  </button>
                </div>
              </div>

              {/* User Ledger Table */}
              <div className="bg-[#141416] border border-[#26262a] rounded-2xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[#222226] flex items-center gap-2">
                  <Users className="w-4 h-4 text-zinc-400" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    User Usage Ledger
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#222226] text-zinc-500">
                      <tr>
                        <th className="px-4 py-3 font-medium">UID</th>
                        <th className="px-4 py-3 font-medium">Tier</th>
                        <th className="px-4 py-3 font-medium">Credits</th>
                        <th className="px-4 py-3 font-medium">Daily Req</th>
                        <th className="px-4 py-3 font-medium">Tokens</th>
                        <th className="px-4 py-3 font-medium">Last Provider</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#222226] tabular-nums">
                      {usageOverview.users.map((u) => (
                        <tr key={u.uid} className="hover:bg-[#1c1c20]/50">
                          <td className="px-4 py-3 font-mono text-zinc-200 truncate max-w-[180px]">{u.uid}</td>
                          <td className="px-4 py-3 uppercase text-zinc-300">{u.tier}</td>
                          <td className="px-4 py-3 text-zinc-200">{u.creditsRemaining} / {u.creditsAllocated}</td>
                          <td className="px-4 py-3 text-zinc-300">{u.dailyRequestsUsed} / {u.dailyRequestLimit}</td>
                          <td className="px-4 py-3 text-zinc-300">{u.totalTokens.toLocaleString()}</td>
                          <td className="px-4 py-3 text-zinc-400 font-mono">
                            {u.lastProvider ? `${u.lastProvider} · ${u.lastModel || ''}` : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}

          {telemetry && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-zinc-300" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                    4-Provider Server Availability
                  </h3>
                </div>
                <div className="space-y-2 text-xs">
                  {Array.isArray(telemetry.providers) &&
                    telemetry.providers.map((p: any) => (
                      <div key={p.id} className="flex items-center justify-between py-1.5 border-b border-[#222226] last:border-0">
                        <span className="text-zinc-200 font-medium">{p.label || p.id}</span>
                        <span className={p.available ? 'text-emerald-400' : 'text-zinc-500'}>
                          {p.available ? `Ready · ${p.model || 'env'}` : 'Not configured'}
                        </span>
                      </div>
                    ))}
                </div>
              </div>

              {auditReport && (
                <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <Activity className="w-4 h-4 text-zinc-300" />
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                      Latest Autonomous Quality Audit
                    </h3>
                  </div>
                  <div className="text-xs text-zinc-300 space-y-1.5">
                    <div>
                      Health: <span className={auditReport.modelHealth === 'healthy' ? 'text-emerald-400' : 'text-amber-400'}>{auditReport.modelHealth}</span>
                      {' · '}
                      Cycle: <span className="font-mono text-zinc-400">{auditReport.cycleId}</span>
                    </div>
                    <ul className="list-disc pl-4 text-zinc-400 space-y-1">
                      {Array.isArray(auditReport.optimizationsApplied) &&
                        auditReport.optimizationsApplied.map((opt: string, i: number) => (
                          <li key={i}>{opt}</li>
                        ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
