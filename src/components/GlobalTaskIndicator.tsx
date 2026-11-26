import React, { useState, useEffect } from 'react';
import { Play, Square, CheckCircle, AlertTriangle, XCircle, ChevronRight, Terminal, X, ExternalLink, Loader2 } from 'lucide-react';
import { TaskService } from '../services/taskService';
import { AgentTask } from '../types';
import { cn } from '../lib/utils';

interface GlobalTaskIndicatorProps {
  onNavigateToConversation?: (conversationId: string) => void;
}

export const GlobalTaskIndicator: React.FC<GlobalTaskIndicatorProps> = ({
  onNavigateToConversation
}) => {
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [activeTaskModal, setActiveTaskModal] = useState<AgentTask | null>(null);

  useEffect(() => {
    const taskService = TaskService.getInstance();
    const unsub = taskService.subscribe((updatedTasks) => {
      setTasks(updatedTasks);
      // Keep modal updated if open
      if (activeTaskModal) {
        const refreshed = updatedTasks.find(t => t.id === activeTaskModal.id);
        if (refreshed) setActiveTaskModal(refreshed);
      }
    });

    return () => unsub();
  }, [activeTaskModal]);

  // Find currently running or active task
  const runningTask = tasks.find(t => t.status === 'running' || t.status === 'queued') || tasks[0];

  if (!runningTask) return null;

  const isRunning = runningTask.status === 'running' || runningTask.status === 'queued';

  const handleStopTask = async (e: React.MouseEvent, taskId: string) => {
    e.stopPropagation();
    await TaskService.getInstance().cancelTask(taskId);
  };

  return (
    <>
      {/* Floating Global Task Pill */}
      <div 
        onClick={() => setActiveTaskModal(runningTask)}
        className={cn(
          "flex items-center gap-2.5 px-3 py-1.5 rounded-full border shadow-lg cursor-pointer transition-all backdrop-blur-md select-none",
          isRunning 
            ? "bg-blue-950/60 border-blue-500/40 hover:border-blue-400 hover:bg-blue-900/60 text-white" 
            : runningTask.status === 'completed'
            ? "bg-green-950/40 border-green-500/30 text-green-200"
            : runningTask.status === 'cancelled'
            ? "bg-amber-950/40 border-amber-500/30 text-amber-200"
            : "bg-red-950/40 border-red-500/30 text-red-200"
        )}
      >
        {/* Status Indicator Icon */}
        <div className="flex items-center justify-center shrink-0">
          {isRunning ? (
            <div className="relative w-4 h-4 flex items-center justify-center">
              <Loader2 size={15} className="animate-spin text-blue-400" />
            </div>
          ) : runningTask.status === 'completed' ? (
            <CheckCircle size={15} className="text-green-400" />
          ) : runningTask.status === 'cancelled' ? (
            <XCircle size={15} className="text-amber-400" />
          ) : (
            <AlertTriangle size={15} className="text-red-400" />
          )}
        </div>

        {/* Task Title & Progress */}
        <div className="flex items-center gap-2 max-w-[150px] sm:max-w-[220px]">
          <span className="text-xs font-semibold truncate text-white/90">
            {runningTask.title}
          </span>
          {isRunning && (
            <span className="text-[11px] font-mono text-blue-300 shrink-0">
              {runningTask.progress}%
            </span>
          )}
        </div>

        {/* Real Stop Button */}
        {isRunning && (
          <button
            onClick={(e) => handleStopTask(e, runningTask.id)}
            className="flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-500/20 hover:bg-red-500/40 border border-red-500/40 text-red-300 text-[11px] font-bold transition-all cursor-pointer shadow-sm hover:scale-105"
            title="Stop running agent task"
          >
            <Square size={10} className="fill-red-300" />
            <span>Stop</span>
          </button>
        )}
      </div>

      {/* Task Details & Streaming Logs Modal */}
      {activeTaskModal && (
        <div 
          onClick={() => setActiveTaskModal(null)}
          className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in"
        >
          <div 
            onClick={(e) => e.stopPropagation()}
            className="bg-[#121214] border border-[#303036] rounded-2xl w-full max-w-2xl max-h-[85vh] flex flex-col shadow-2xl overflow-hidden"
          >
            {/* Modal Header */}
            <div className="flex items-center justify-between p-4 border-b border-white/10 bg-white/[0.02]">
              <div className="flex items-center gap-3">
                <div className={cn(
                  "p-2 rounded-xl border",
                  activeTaskModal.status === 'running' ? "bg-blue-500/10 border-blue-500/30 text-blue-400" :
                  activeTaskModal.status === 'completed' ? "bg-green-500/10 border-green-500/30 text-green-400" :
                  "bg-amber-500/10 border-amber-500/30 text-amber-400"
                )}>
                  <Terminal size={18} />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-bold text-white">{activeTaskModal.title}</h3>
                  <div className="text-xs text-white/50 flex items-center gap-2 mt-0.5">
                    <span className="capitalize">{activeTaskModal.status}</span>
                    <span>•</span>
                    <span>Progress: {activeTaskModal.progress}%</span>
                    {activeTaskModal.conversationTitle && (
                      <>
                        <span>•</span>
                        <span className="truncate max-w-[120px]">{activeTaskModal.conversationTitle}</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {(activeTaskModal.status === 'running' || activeTaskModal.status === 'queued') && (
                  <button
                    onClick={(e) => handleStopTask(e, activeTaskModal.id)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/20 hover:bg-red-500/30 border border-red-500/30 text-red-300 text-xs font-bold transition-all cursor-pointer"
                  >
                    <Square size={12} className="fill-red-300" />
                    <span>Stop Task</span>
                  </button>
                )}

                <button
                  onClick={() => setActiveTaskModal(null)}
                  className="p-1.5 rounded-lg text-white/60 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* Progress Bar */}
            <div className="w-full bg-white/5 h-1.5">
              <div 
                className={cn(
                  "h-full transition-all duration-300",
                  activeTaskModal.status === 'completed' ? "bg-green-500" :
                  activeTaskModal.status === 'cancelled' ? "bg-amber-500" : "bg-blue-500"
                )}
                style={{ width: `${activeTaskModal.progress}%` }}
              />
            </div>

            {/* Logs Area */}
            <div className="flex-1 p-4 overflow-y-auto font-mono text-xs text-white/80 space-y-2 bg-black/50 custom-scrollbar max-h-72">
              <div className="text-[11px] text-white/40 mb-2 font-sans flex items-center justify-between">
                <span>Task Execution Stream</span>
                <span>{activeTaskModal.logs.length} logs recorded</span>
              </div>
              {activeTaskModal.logs.map((log, lIdx) => (
                <div key={`log-${lIdx}`} className="flex items-start gap-2 py-0.5 leading-relaxed">
                  <span className="text-white/30 shrink-0 text-[10px]">
                    {new Date(log.timestamp).toLocaleTimeString()}
                  </span>
                  <span className={cn(
                    "uppercase font-bold text-[10px] px-1 rounded shrink-0",
                    log.level === 'error' ? "bg-red-500/20 text-red-400" :
                    log.level === 'warn' ? "bg-amber-500/20 text-amber-400" :
                    "bg-blue-500/20 text-blue-400"
                  )}>
                    {log.level}
                  </span>
                  <span className="text-white/90 break-all">{log.message}</span>
                </div>
              ))}
            </div>

            {/* Generated Artifacts Section */}
            {activeTaskModal.generatedArtifacts && activeTaskModal.generatedArtifacts.length > 0 && (
              <div className="p-3 border-t border-white/10 bg-white/[0.01]">
                <div className="text-xs font-semibold text-white/70 mb-2">Generated Artifacts:</div>
                <div className="flex flex-wrap gap-2">
                  {activeTaskModal.generatedArtifacts.map((art) => (
                    <div 
                      key={art.id}
                      className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/5 border border-white/10 text-xs text-white"
                    >
                      <Terminal size={12} className="text-blue-400" />
                      <span>{art.name}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Modal Footer */}
            <div className="p-3 border-t border-white/10 flex items-center justify-between bg-white/[0.02] text-xs">
              {activeTaskModal.conversationId && onNavigateToConversation ? (
                <button
                  onClick={() => {
                    onNavigateToConversation(activeTaskModal.conversationId);
                    setActiveTaskModal(null);
                  }}
                  className="flex items-center gap-1 text-blue-400 hover:text-blue-300 font-medium transition-colors cursor-pointer"
                >
                  <span>Go to Chat</span>
                  <ExternalLink size={12} />
                </button>
              ) : <div />}

              <button
                onClick={() => setActiveTaskModal(null)}
                className="px-4 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white font-medium transition-colors cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
