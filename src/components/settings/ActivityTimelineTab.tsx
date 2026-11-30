import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Play,
  Square,
  CheckCircle2,
  XCircle,
  Clock,
  AlertTriangle,
  FileDiff,
  Terminal,
  ShieldCheck,
} from 'lucide-react';
import { AgentRunRecord, ProviderPreference } from '../../types';
import { workspaceService } from '../../services/workspaceService';

interface ActivityTimelineTabProps {
  isGuest?: boolean;
  workspaceId?: string;
}

export const ActivityTimelineTab: React.FC<ActivityTimelineTabProps> = ({
  isGuest = false,
  workspaceId = 'default',
}) => {
  const [runs, setRuns] = useState<AgentRunRecord[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [goalInput, setGoalInput] = useState('');
  const [provider, setProvider] = useState<ProviderPreference>('auto');
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unsubRef = useRef<(() => void) | null>(null);

  const selectedRun = runs.find((r) => r.id === selectedRunId) || runs[0] || null;

  const upsertRun = (updated: AgentRunRecord) => {
    setRuns((prev) => {
      const idx = prev.findIndex((r) => r.id === updated.id);
      if (idx === -1) return [updated, ...prev];
      const next = [...prev];
      next[idx] = updated;
      return next;
    });
  };

  const subscribeToRun = (runId: string) => {
    unsubRef.current?.();
    unsubRef.current = workspaceService.subscribeAgentStream(runId, (evt) => {
      if (evt.run) {
        upsertRun(evt.run);
      } else if (evt.type === 'done' || evt.type === 'error') {
        void workspaceService.getAgentRun(runId).then((fresh) => {
          if (fresh) upsertRun(fresh);
        });
      }
    });
  };

  useEffect(() => {
    if (isGuest) {
      setLoading(false);
      return;
    }
    let mounted = true;
    (async () => {
      try {
        const list = await workspaceService.listAgentRuns();
        if (!mounted) return;
        setRuns(list);
        if (list[0]) {
          setSelectedRunId(list[0].id);
          if (list[0].status === 'running' || list[0].status === 'queued' || list[0].status === 'waiting_permission') {
            subscribeToRun(list[0].id);
          }
        }
      } catch (err: any) {
        if (mounted) setError(err?.message || 'Failed to load agent activity.');
      } finally {
        if (mounted) setLoading(false);
      }
    })();

    return () => {
      mounted = false;
      unsubRef.current?.();
    };
  }, [isGuest]);

  const handleStartAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isGuest || !goalInput.trim()) return;
    setStarting(true);
    setError(null);
    try {
      const created = await workspaceService.startAgentRun(goalInput.trim(), workspaceId, provider);
      setGoalInput('');
      upsertRun(created);
      setSelectedRunId(created.id);
      subscribeToRun(created.id);
    } catch (err: any) {
      setError(err?.message || 'Unable to start autonomous agent.');
    } finally {
      setStarting(false);
    }
  };

  const handleAction = async (action: 'approve' | 'reject' | 'cancel', runId: string) => {
    setError(null);
    try {
      const updated =
        action === 'approve'
          ? await workspaceService.approveAgentRun(runId)
          : action === 'reject'
          ? await workspaceService.rejectAgentRun(runId)
          : await workspaceService.cancelAgentRun(runId);
      upsertRun(updated);
    } catch (err: any) {
      setError(err?.message || `Action "${action}" failed.`);
    }
  };

  if (isGuest) {
    return (
      <div className="bg-[#141416] border border-amber-500/30 rounded-2xl p-5 text-xs text-amber-300">
        Autonomous workspace tasks and live execution logs require a registered account.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Start Autonomous Task */}
      <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Activity className="w-4 h-4 text-zinc-300" />
          <div>
            <h3 className="text-sm font-semibold text-white">Autonomous Workspace Agent</h3>
            <p className="text-xs text-zinc-400">
              Executes structured 8-stage workflows across your isolated workspace with live progress streaming and permission gates.
            </p>
          </div>
        </div>

        <form onSubmit={handleStartAgent} className="flex flex-col md:flex-row gap-2.5">
          <input
            type="text"
            value={goalInput}
            onChange={(e) => setGoalInput(e.target.value)}
            placeholder="Describe a project task (e.g. Inspect workspace files, run tests, and summarize errors)..."
            className="flex-1 min-h-[42px] px-3.5 rounded-xl bg-black border border-[#26262a] text-xs text-white placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
          />
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value as ProviderPreference)}
            className="min-h-[42px] px-3 rounded-xl bg-black border border-[#26262a] text-xs text-white focus:outline-none focus:border-zinc-500"
          >
            <option value="auto">Auto (Codex for Coding)</option>
            <option value="codex">Codex</option>
            <option value="claude">Claude</option>
            <option value="chatgpt">ChatGPT</option>
            <option value="gemini">Gemini</option>
          </select>
          <button
            type="submit"
            disabled={starting || !goalInput.trim()}
            className="min-h-[42px] px-5 rounded-xl bg-white text-black text-xs font-semibold hover:bg-zinc-200 disabled:opacity-50 flex items-center justify-center gap-2"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{starting ? 'Starting...' : 'Run Agent'}</span>
          </button>
        </form>
      </div>

      {error && (
        <div className="bg-[#141416] border border-rose-500/40 rounded-xl px-4 py-3 text-xs text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading ? (
        <div className="h-56 bg-[#141416] border border-[#26262a] rounded-2xl animate-pulse" />
      ) : runs.length === 0 ? (
        <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-8 text-center text-xs text-zinc-500">
          No autonomous tasks recorded yet. Start a task above to inspect real-time 8-stage execution logs.
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Recent Runs List */}
          <div className="bg-[#141416] border border-[#26262a] rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[#222226] text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Recent Runs ({runs.length})
            </div>
            <div className="divide-y divide-[#222226] max-h-[520px] overflow-y-auto">
              {runs.map((run) => {
                const active = selectedRun?.id === run.id;
                return (
                  <button
                    key={run.id}
                    type="button"
                    onClick={() => {
                      setSelectedRunId(run.id);
                      if (run.status === 'running' || run.status === 'waiting_permission') {
                        subscribeToRun(run.id);
                      }
                    }}
                    className={`w-full text-left px-4 py-3.5 transition-colors ${
                      active ? 'bg-[#1c1c20]' : 'hover:bg-[#19191d]'
                    }`}
                  >
                    <div className="text-xs font-medium text-white line-clamp-2">{run.goal}</div>
                    <div className="flex items-center justify-between text-[11px] text-zinc-400 mt-1.5 tabular-nums">
                      <span className="capitalize">{run.status.replace(/_/g, ' ')}</span>
                      <span>{run.progress}%</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Selected Run Details */}
          {selectedRun && (
            <div className="lg:col-span-2 space-y-4">
              <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div>
                    <h4 className="text-sm font-semibold text-white">{selectedRun.goal}</h4>
                    <p className="text-xs text-zinc-400 mt-1 tabular-nums">
                      Status: <span className="text-zinc-200 capitalize">{selectedRun.status.replace(/_/g, ' ')}</span>
                      {' · '}
                      Progress: <span className="text-zinc-200">{selectedRun.progress}%</span>
                    </p>
                  </div>

                  {(selectedRun.status === 'running' || selectedRun.status === 'queued' || selectedRun.status === 'waiting_permission') && (
                    <button
                      type="button"
                      onClick={() => void handleAction('cancel', selectedRun.id)}
                      className="min-h-[36px] px-3 rounded-xl bg-black border border-[#26262a] text-xs text-zinc-300 hover:text-rose-400 flex items-center gap-1.5"
                    >
                      <Square className="w-3.5 h-3.5" />
                      <span>Cancel</span>
                    </button>
                  )}
                </div>

                {/* Permission Approval Gate */}
                {selectedRun.status === 'waiting_permission' && selectedRun.pendingPermission && (
                  <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-4 space-y-3">
                    <div className="flex items-start gap-2.5">
                      <ShieldCheck className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <div className="text-xs">
                        <div className="font-semibold text-amber-200">
                          Approval Required: {selectedRun.pendingPermission.action}
                        </div>
                        <div className="text-amber-300/80 mt-0.5">{selectedRun.pendingPermission.reason}</div>
                        <div className="font-mono text-amber-100 mt-1">{selectedRun.pendingPermission.command}</div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleAction('approve', selectedRun.id)}
                        className="min-h-[36px] px-4 rounded-lg bg-emerald-500 text-black text-xs font-semibold hover:bg-emerald-400"
                      >
                        Approve &amp; Continue
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleAction('reject', selectedRun.id)}
                        className="min-h-[36px] px-4 rounded-lg bg-black border border-[#26262a] text-xs text-rose-300 hover:border-rose-500/40"
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                )}

                {/* 8-Stage Pipeline */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {selectedRun.stages.map((stage) => (
                    <div
                      key={stage.id}
                      className="bg-black border border-[#26262a] rounded-xl p-2.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="truncate text-zinc-200">{stage.label}</span>
                      {stage.status === 'completed' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : stage.status === 'failed' ? (
                        <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                      ) : stage.status === 'running' ? (
                        <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      ) : (
                        <span className="w-1.5 h-1.5 rounded-full bg-zinc-700 shrink-0" />
                      )}
                    </div>
                  ))}
                </div>

                {/* Live Logs */}
                <div className="bg-black border border-[#26262a] rounded-xl p-3.5 max-h-56 overflow-y-auto space-y-1 font-mono text-[11px]">
                  {selectedRun.logs.map((entry, idx) => (
                    <div
                      key={idx}
                      className={
                        entry.level === 'error'
                          ? 'text-rose-400'
                          : entry.level === 'warn'
                          ? 'text-amber-300'
                          : 'text-zinc-300'
                      }
                    >
                      <span className="text-zinc-600 mr-2 tabular-nums">
                        {new Date(entry.timestamp).toLocaleTimeString()}
                      </span>
                      {entry.message}
                    </div>
                  ))}
                </div>

                {/* Modified Files & Commands */}
                {selectedRun.modifiedFiles.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs text-zinc-400">
                      <FileDiff className="w-3.5 h-3.5" />
                      <span>Modified Files ({selectedRun.modifiedFiles.length})</span>
                    </div>
                    <div className="bg-black border border-[#26262a] rounded-xl divide-y divide-[#222226] text-xs font-mono">
                      {selectedRun.modifiedFiles.map((f, i) => (
                        <div key={i} className="px-3 py-2 flex items-center justify-between">
                          <span className="text-zinc-200">{f.path}</span>
                          <span className="text-zinc-400 tabular-nums">
                            <span className="text-emerald-400">+{f.added}</span> /{' '}
                            <span className="text-rose-400">-{f.removed}</span>
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {selectedRun.executedCommands.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-xs text-zinc-400">
                      <Terminal className="w-3.5 h-3.5" />
                      <span>Executed Commands ({selectedRun.executedCommands.length})</span>
                    </div>
                    <div className="bg-black border border-[#26262a] rounded-xl divide-y divide-[#222226] text-xs font-mono">
                      {selectedRun.executedCommands.map((cmd, i) => (
                        <div key={i} className="px-3 py-2 flex items-center justify-between">
                          <span className="text-zinc-200 truncate">{cmd.command}</span>
                          <span className={cmd.exitCode === 0 ? 'text-emerald-400' : 'text-rose-400'}>
                            exit {cmd.exitCode}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {selectedRun.finalReport && (
                  <div className="bg-black border border-[#26262a] rounded-xl p-3.5 text-xs text-zinc-300 whitespace-pre-wrap">
                    {selectedRun.finalReport}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
