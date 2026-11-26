import React, { useState, useEffect } from 'react';
import { 
  ShieldAlert, 
  Cpu, 
  Activity, 
  RefreshCw, 
  CheckCircle2, 
  AlertTriangle, 
  XCircle, 
  Terminal, 
  Zap, 
  X,
  Server,
  Layers,
  Sparkles
} from 'lucide-react';
import { NetworkTelemetry } from '../../services/infPirateService';

interface InfPirateControlPlaneProps {
  userEmail: string;
  onClose: () => void;
}

export const InfPirateControlPlane: React.FC<InfPirateControlPlaneProps> = ({
  userEmail,
  onClose,
}) => {
  const [telemetry, setTelemetry] = useState<NetworkTelemetry | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [agentTestType, setAgentTestType] = useState('research');
  const [agentTaskInput, setAgentTaskInput] = useState('');
  const [agentResult, setAgentResult] = useState<string | null>(null);
  const [isAgentExecuting, setIsAgentExecuting] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);

  const fetchTelemetry = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/inf-pirate/telemetry', {
        headers: {
          'x-user-email': userEmail,
        },
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Failed to authorize with INF PIRATE Master Intelligence.');
      }
      const data = await res.json();
      setTelemetry(data.telemetry);
    } catch (err: any) {
      setError(err.message || 'Unable to connect to Master Intelligence.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchTelemetry();
  }, [userEmail]);

  const handleResetQuota = async (provider: string) => {
    setResetMessage(null);
    try {
      const res = await fetch('/api/inf-pirate/reset-quota', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-user-email': userEmail,
        },
        body: JSON.stringify({ provider }),
      });
      const data = await res.json();
      if (data.success) {
        setResetMessage(`Quota breaker cleared for ${provider}`);
        fetchTelemetry();
      } else {
        setResetMessage(data.error || 'Failed to reset quota');
      }
    } catch (e: any) {
      setResetMessage(e.message || 'Network error');
    }
  };

  const handleDispatchAgent = async () => {
    if (!agentTaskInput.trim()) return;
    setIsAgentExecuting(true);
    setAgentResult(null);
    try {
      const res = await fetch('/api/inf-pirate/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentType: agentTestType,
          task: agentTaskInput,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setAgentResult(data.result);
        fetchTelemetry();
      } else {
        setAgentResult(`Error: ${data.error || 'Agent execution failed'}`);
      }
    } catch (err: any) {
      setAgentResult(`Error: ${err.message || 'Network failure'}`);
    } finally {
      setIsAgentExecuting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-md flex items-center justify-center p-3 sm:p-6 overflow-y-auto">
      <div className="bg-[#0B0B0E] border border-purple-900/40 w-full max-w-5xl rounded-2xl shadow-2xl flex flex-col max-h-[92vh] overflow-hidden text-gray-200">
        
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-purple-900/30 bg-[#121217]">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-purple-600/20 border border-purple-500/40 flex items-center justify-center text-purple-400">
              <Zap size={22} className="animate-pulse" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-white tracking-wide">INF PIRATE</h2>
                <span className="text-[10px] px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-300 border border-purple-500/30 font-semibold tracking-wider">
                  MASTER INTELLIGENCE
                </span>
              </div>
              <p className="text-xs text-gray-400">
                Central Orchestration & System-Wide Network Administration (Owner Only)
              </p>
            </div>
          </div>
          
          <div className="flex items-center gap-2">
            <button
              onClick={fetchTelemetry}
              disabled={isLoading}
              className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-gray-300 hover:text-white transition-colors"
              title="Refresh Telemetry"
            >
              <RefreshCw size={16} className={isLoading ? "animate-spin" : ""} />
            </button>
            <button
              onClick={onClose}
              className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-gray-300 hover:text-white transition-colors"
              title="Close Master Control"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Content body */}
        <div className="p-6 overflow-y-auto space-y-6">
          {error ? (
            <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 flex items-center gap-3">
              <ShieldAlert size={20} className="shrink-0 text-rose-400" />
              <div>
                <p className="font-semibold text-sm">Owner Access Denied</p>
                <p className="text-xs text-rose-400/80">{error}</p>
              </div>
            </div>
          ) : null}

          {/* Top KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div className="bg-[#121217] border border-white/5 rounded-xl p-4">
              <div className="flex items-center justify-between text-gray-400 mb-2">
                <span className="text-xs">Network Version</span>
                <Server size={14} className="text-purple-400" />
              </div>
              <p className="text-lg font-bold text-white">{telemetry?.version || '2.0.0'}</p>
              <p className="text-[11px] text-gray-500 mt-1">Multi-Provider Router Active</p>
            </div>

            <div className="bg-[#121217] border border-white/5 rounded-xl p-4">
              <div className="flex items-center justify-between text-gray-400 mb-2">
                <span className="text-xs">Personal Assistants</span>
                <Layers size={14} className="text-blue-400" />
              </div>
              <p className="text-lg font-bold text-white">{telemetry?.activePersonalAssistants ?? 1}</p>
              <p className="text-[11px] text-gray-500 mt-1">PAIP Auto-Provisioned</p>
            </div>

            <div className="bg-[#121217] border border-white/5 rounded-xl p-4">
              <div className="flex items-center justify-between text-gray-400 mb-2">
                <span className="text-xs">System Uptime</span>
                <Activity size={14} className="text-emerald-400" />
              </div>
              <p className="text-lg font-bold text-white">{telemetry ? `${Math.floor(telemetry.uptimeSeconds / 60)}m ${telemetry.uptimeSeconds % 60}s` : '--'}</p>
              <p className="text-[11px] text-gray-500 mt-1">Continuous Monitoring</p>
            </div>

            <div className="bg-[#121217] border border-white/5 rounded-xl p-4">
              <div className="flex items-center justify-between text-gray-400 mb-2">
                <span className="text-xs">Active Agents</span>
                <Sparkles size={14} className="text-amber-400" />
              </div>
              <p className="text-lg font-bold text-white">6 Specialists</p>
              <p className="text-[11px] text-gray-500 mt-1">Research, Code, Vision, Web</p>
            </div>
          </div>

          {/* Model Providers & Failover Status */}
          <div className="bg-[#121217] border border-white/5 rounded-xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cpu size={16} className="text-purple-400" />
                <h3 className="text-sm font-semibold text-white">Multi-Provider Intelligent Router & Health</h3>
              </div>
              {resetMessage && (
                <span className="text-xs text-purple-300 bg-purple-500/10 px-2.5 py-1 rounded-md border border-purple-500/20">
                  {resetMessage}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {/* Primary Gemini Provider */}
              <div className="p-3.5 bg-black/40 border border-white/5 rounded-lg space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">INFRA Core (Gemini)</span>
                  {telemetry?.providers.infBrain?.isAvailable ? (
                    <span className="flex items-center gap-1 text-[11px] text-emerald-400">
                      <CheckCircle2 size={12} /> Active
                    </span>
                  ) : (
                    <span className="flex items-center gap-1 text-[11px] text-amber-400">
                      <AlertTriangle size={12} /> Unconfigured
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-gray-400">
                  Total Requests: <span className="text-white">{telemetry?.providers.infBrain?.totalRequests ?? 0}</span>
                </p>
                {telemetry?.providers.infBrain?.lastError && (
                  <p className="text-[10px] text-amber-300/80 truncate">
                    {telemetry.providers.infBrain.lastError}
                  </p>
                )}
                <button
                  onClick={() => handleResetQuota('gemini')}
                  className="w-full text-[11px] py-1 px-2 rounded bg-purple-600/20 hover:bg-purple-600/30 text-purple-300 border border-purple-500/30 transition-colors"
                >
                  Reset Circuit Breaker
                </button>
              </div>

              {/* OpenAI Provider */}
              <div className="p-3.5 bg-black/40 border border-white/5 rounded-lg space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">OpenAI Secondary</span>
                  {telemetry?.providers.openai.isConfigured ? (
                    <span className="flex items-center gap-1 text-[11px] text-emerald-400">
                      <CheckCircle2 size={12} /> Active / Ready
                    </span>
                  ) : (
                    <span className="text-[11px] text-gray-500">Unconfigured</span>
                  )}
                </div>
                <p className="text-[11px] text-gray-400">
                  Failover Target: <span className="text-white">GPT-4o / Mini</span>
                </p>
                <p className="text-[10px] text-gray-500">Requires OPENAI_API_KEY env</p>
              </div>

              {/* Unified Orchestrator Status */}
              <div className="p-3.5 bg-black/40 border border-white/5 rounded-lg space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-white">INFRA Atom &amp; Volt</span>
                  <span className="flex items-center gap-1 text-[11px] text-emerald-400">
                    <CheckCircle2 size={12} /> Real API Inference
                  </span>
                </div>
                <p className="text-[11px] text-gray-400">
                  Routing: <span className="text-white">Gemini + OpenAI</span>
                </p>
                <p className="text-[10px] text-gray-500">Zero placeholder or mock replies</p>
              </div>
            </div>
          </div>

          {/* Specialist Agent Dispatcher Sandbox */}
          <div className="bg-[#121217] border border-white/5 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Terminal size={16} className="text-purple-400" />
              <h3 className="text-sm font-semibold text-white">Specialist Agent Test Console</h3>
            </div>

            <div className="flex flex-col sm:flex-row gap-3">
              <select
                value={agentTestType}
                onChange={(e) => setAgentTestType(e.target.value)}
                className="bg-black/60 border border-white/10 rounded-lg px-3 py-2 text-xs text-white outline-none focus:border-purple-500"
              >
                <option value="research">Research Agent</option>
                <option value="coding">Coding Specialist Agent</option>
                <option value="vision">Vision Reasoning Agent</option>
                <option value="browser">Private Browser Agent</option>
                <option value="security">Security & Policy Agent</option>
              </select>

              <input
                type="text"
                placeholder="Enter test prompt or task for specialist agent..."
                value={agentTaskInput}
                onChange={(e) => setAgentTaskInput(e.target.value)}
                className="flex-1 bg-black/60 border border-white/10 rounded-lg px-3 py-2 text-xs text-white placeholder-gray-500 outline-none focus:border-purple-500"
              />

              <button
                onClick={handleDispatchAgent}
                disabled={isAgentExecuting || !agentTaskInput.trim()}
                className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-semibold disabled:opacity-40 transition-colors"
              >
                {isAgentExecuting ? 'Executing...' : 'Dispatch'}
              </button>
            </div>

            {agentResult && (
              <div className="p-3.5 bg-black/60 border border-purple-900/30 rounded-lg text-xs font-mono text-gray-300 max-h-48 overflow-y-auto whitespace-pre-wrap">
                {agentResult}
              </div>
            )}
          </div>

          {/* Audit Logs */}
          <div className="bg-[#121217] border border-white/5 rounded-xl p-5 space-y-3">
            <h3 className="text-sm font-semibold text-white">INF PIRATE Audit Trail</h3>
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {telemetry?.recentAuditLogs && telemetry.recentAuditLogs.length > 0 ? (
                telemetry.recentAuditLogs.map((log, i) => (
                  <div key={i} className="flex items-start gap-2.5 text-[11px] font-mono py-1 border-b border-white/5 last:border-none">
                    <span className="text-gray-500 shrink-0">
                      {new Date(log.timestamp).toLocaleTimeString()}
                    </span>
                    <span className={`px-1.5 py-0.2 rounded text-[10px] font-bold shrink-0 ${
                      log.level === 'error' ? 'bg-rose-500/20 text-rose-300' :
                      log.level === 'warn' ? 'bg-amber-500/20 text-amber-300' :
                      'bg-purple-500/20 text-purple-300'
                    }`}>
                      {log.level.toUpperCase()}
                    </span>
                    <span className="text-gray-300 truncate">{log.event}</span>
                  </div>
                ))
              ) : (
                <p className="text-xs text-gray-500">No recent incidents recorded.</p>
              )}
            </div>
          </div>

        </div>
      </div>
    </div>
  );
};

export default InfPirateControlPlane;
