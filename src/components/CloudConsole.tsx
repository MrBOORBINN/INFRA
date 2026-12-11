import React, { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import { Terminal, Cpu, Database, Cloud, Activity, Shield, Globe, Zap, X } from 'lucide-react';
import { cn } from '../lib/utils';
import { getApiUrl } from '../lib/apiBase';
import { CloudTelemetrySnapshot, infCloudService } from '../services/infCloudService';

interface CloudConsoleProps {
  isOpen: boolean;
  onClose: () => void;
}

function formatDurationClock(secTotal: number): string {
  const s = Math.max(0, Math.floor(secTotal));
  const h = String(Math.floor(s / 3600)).padStart(2, '0');
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const rem = String(s % 60).padStart(2, '0');
  return `${h}:${m}:${rem}`;
}

const CloudConsole: React.FC<CloudConsoleProps> = ({ isOpen, onClose }) => {
  const [snapshot, setSnapshot] = useState<CloudTelemetrySnapshot | null>(null);
  const [rttMs, setRttMs] = useState<number>(0);
  const [uptimeStr, setUptimeStr] = useState<string>('00:00:00');
  const [brainReady, setBrainReady] = useState<boolean>(true);
  const [memPercent, setMemPercent] = useState<number>(0);

  useEffect(() => {
    if (!isOpen) return;

    const unsubscribe = infCloudService.subscribe((nextSnap) => {
      setSnapshot(nextSnap);
    });

    const probeHealth = async () => {
      const t0 = performance.now();
      try {
        const res = await fetch(getApiUrl('/api/brain/status'));
        const elapsed = Math.max(1, Math.round(performance.now() - t0));
        setRttMs(elapsed);
        if (res.ok) {
          const data = await res.json();
          setBrainReady(data?.status === 'ready');
          if (typeof data?.host?.uptimeSeconds === 'number') {
            setUptimeStr(formatDurationClock(data.host.uptimeSeconds));
          }
        }
      } catch {
        setBrainReady(false);
        setRttMs(0);
      }

      const perfMem = (performance as any)?.memory;
      if (perfMem && perfMem.jsHeapSizeLimit > 0) {
        setMemPercent(Math.min(100, Math.round((perfMem.usedJSHeapSize / perfMem.jsHeapSizeLimit) * 100)));
      }
    };

    void probeHealth();
    const interval = setInterval(() => {
      void probeHealth();
    }, 5000);

    return () => {
      unsubscribe();
      clearInterval(interval);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const logs = (snapshot?.recentLogs || []).map((entry) => ({
    id: entry.id,
    type: entry.level,
    message: entry.message,
    timestamp: new Date(entry.timestamp).toLocaleTimeString(),
  }));

  const queueActivityPct = snapshot
    ? Math.min(100, snapshot.activeUploadsCount * 35 + snapshot.queuedUploadsCount * 10)
    : 0;
  const displayMemPct = memPercent > 0 ? memPercent : Math.round(snapshot?.quotaPercentUsed || 0);
  const isOnline = snapshot?.isOnline ?? (typeof navigator !== 'undefined' ? navigator.onLine : true);

  return (
    <motion.div 
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.95 }}
      className="fixed inset-0 z-[100] flex items-center justify-center p-4 md:p-10"
    >
      <div 
        className="absolute inset-0 bg-black/70 backdrop-blur-sm"
        onClick={onClose}
      />
      
      <div className="w-full max-w-5xl h-[80vh] bg-[#0b0b0c] border border-white/10 rounded-[32px] overflow-hidden flex flex-col relative z-10 shadow-2xl">
        {/* Header */}
        <div className="p-6 border-b border-white/5 flex items-center justify-between bg-white/5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-500/20 flex items-center justify-center">
              <Cloud className="text-blue-400" size={24} />
            </div>
            <div>
              <h2 className="text-xl font-bold text-white tracking-tight">INFRA Cloud Console</h2>
              <p className="text-xs text-white/40 font-mono">
                {isOnline ? 'ACTIVE_SESSION' : 'OFFLINE_QUEUE_ACTIVE'}
              </p>
            </div>
          </div>
          <button 
            onClick={onClose}
            className="p-2 hover:bg-white/10 rounded-full text-[#8e918f] hover:text-white transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-hidden flex flex-col md:flex-row">
          {/* Sidebar Stats */}
          <div className="w-full md:w-72 border-r border-white/5 p-6 space-y-6 bg-black/20">
            <div className="space-y-4">
              <h3 className="text-[10px] font-bold text-white/30 uppercase tracking-widest">System Health</h3>
              
              <StatItem icon={<Cpu size={14} />} label="Queue Load" value={`${queueActivityPct}%`} color="text-blue-400" />
              <StatItem icon={<Activity size={14} />} label="Memory" value={`${displayMemPct}%`} color="text-purple-400" />
              <StatItem icon={<Zap size={14} />} label="Latency" value={rttMs > 0 ? `${rttMs}ms` : '--'} color="text-yellow-400" />
              <StatItem
                icon={<Shield size={14} />}
                label="Security"
                value={snapshot?.conflictCount ? `${snapshot.conflictCount} CONFLICT` : 'ENCRYPTED'}
                color={snapshot?.conflictCount ? 'text-yellow-400' : 'text-green-400'}
              />
            </div>

            <div className="space-y-4 pt-6 border-t border-white/5">
              <h3 className="text-[10px] font-bold text-white/30 uppercase tracking-widest">Cloud Infrastructure</h3>
              <div className="flex items-center gap-3 p-3 rounded-xl bg-white/5 border border-white/5">
                <Database size={18} className="text-blue-400" />
                <div>
                  <p className="text-xs font-bold text-white">Firestore</p>
                  <p className={cn("text-[10px]", isOnline ? "text-green-400" : "text-yellow-400")}>
                    {isOnline ? `CONNECTED (${snapshot?.cachedCount ?? 0} CACHED)` : `OFFLINE (${snapshot?.pendingSyncCount ?? 0} QUEUED)`}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3 p-3 rounded-xl bg-white/5 border border-white/5">
                <Globe size={18} className="text-purple-400" />
                <div>
                  <p className="text-xs font-bold text-white">Edge Network</p>
                  <p className={cn("text-[10px]", brainReady ? "text-green-400" : "text-yellow-400")}>
                    {brainReady ? 'OPTIMIZED' : 'STANDBY'}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Terminal / Logs */}
          <div className="flex-1 flex flex-col bg-black/40">
            <div className="p-4 border-b border-white/5 flex items-center gap-2 bg-black/20">
              <Terminal size={14} className="text-white/40" />
              <span className="text-[10px] font-mono text-white/40 uppercase tracking-widest">System Logs</span>
            </div>
            
            <div className="flex-1 overflow-y-auto p-4 font-mono text-xs space-y-2 custom-scrollbar">
              {logs.length === 0 && (
                <div className="h-full flex items-center justify-center text-white/20">
                  <p>No cloud transfer or sync events recorded yet.</p>
                </div>
              )}
              {logs.map((log, lIdx) => (
                <div key={log.id ? `cloud-log-${log.id}` : `cloud-log-idx-${lIdx}`} className="flex gap-3 animate-in fade-in slide-in-from-left-2 duration-300">
                  <span className="text-white/20 shrink-0">[{log.timestamp}]</span>
                  <span className={cn(
                    "font-bold shrink-0 w-16",
                    log.type === 'info' && "text-blue-400",
                    log.type === 'warn' && "text-yellow-400",
                    log.type === 'error' && "text-red-400",
                    log.type === 'success' && "text-green-400"
                  )}>
                    {log.type.toUpperCase()}
                  </span>
                  <span className="text-white/70">{log.message}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 bg-black border-t border-white/5 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <div className={cn("w-2 h-2 rounded-full", isOnline ? "bg-green-500" : "bg-yellow-500")} />
              <span className="text-[10px] font-mono text-white/40 uppercase">
                Cloud Sync: {snapshot?.activeUploadsCount ? 'Transferring' : isOnline ? 'Active' : 'Queued Offline'}
              </span>
            </div>
            <div className="h-3 w-px bg-white/10" />
            <span className="text-[10px] font-mono text-white/40 uppercase">Uptime: {uptimeStr}</span>
          </div>
          <span className="text-[10px] font-mono text-white/20">Private Storage</span>
        </div>
      </div>
    </motion.div>
  );
};

const StatItem = ({ icon, label, value, color }: { icon: React.ReactNode; label: string; value: string; color: string }) => (
  <div className="flex items-center justify-between">
    <div className="flex items-center gap-2 text-white/60">
      {icon}
      <span className="text-xs font-medium">{label}</span>
    </div>
    <span className={cn("text-xs font-bold font-mono", color)}>{value}</span>
  </div>
);

export default CloudConsole;
