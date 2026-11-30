import React, { useEffect, useState } from 'react';
import {
  Terminal,
  GitBranch,
  Play,
  RefreshCw,
  Wrench,
  CheckCircle2,
  XCircle,
  AlertTriangle,
} from 'lucide-react';
import { GitWorkspaceStatus, WorkspaceProjectInfo } from '../../types';
import { workspaceService } from '../../services/workspaceService';

interface DeveloperToolsTabProps {
  isGuest?: boolean;
  workspaceId?: string;
}

const QUICK_COMMANDS = ['npm test', 'npm run lint', 'npm run build', 'git status'];

export const DeveloperToolsTab: React.FC<DeveloperToolsTabProps> = ({
  isGuest = false,
  workspaceId = 'default',
}) => {
  const [project, setProject] = useState<WorkspaceProjectInfo | null>(null);
  const [gitStatus, setGitStatus] = useState<GitWorkspaceStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [commandInput, setCommandInput] = useState('git status');
  const [running, setRunning] = useState(false);
  const [cmdResult, setCmdResult] = useState<{
    success: boolean;
    exitCode: number | null;
    stdout: string;
    stderr: string;
    error?: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadWorkspaceDevInfo = async () => {
    if (isGuest) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [projInfo, gitInfo] = await Promise.all([
        workspaceService.detectProject(workspaceId),
        workspaceService.getGitStatus(workspaceId),
      ]);
      setProject(projInfo);
      setGitStatus(gitInfo);
    } catch (err: any) {
      setError(err?.message || 'Unable to inspect workspace developer tools.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadWorkspaceDevInfo();
  }, [workspaceId, isGuest]);

  const handleRunCommand = async (cmdToRun?: string) => {
    if (isGuest) return;
    const command = (cmdToRun ?? commandInput).trim();
    if (!command) return;
    if (cmdToRun) setCommandInput(cmdToRun);
    setRunning(true);
    setError(null);
    try {
      const result = await workspaceService.runCommand(command, workspaceId);
      setCmdResult(result);
      void loadWorkspaceDevInfo();
    } catch (err: any) {
      setError(err?.message || 'Command execution blocked.');
    } finally {
      setRunning(false);
    }
  };

  if (isGuest) {
    return (
      <div className="bg-[#141416] border border-amber-500/30 rounded-2xl p-5 text-xs text-amber-300">
        Sign in with a verified account to run sandboxed project commands, inspect Git status, or manage dependencies.
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="bg-[#141416] border border-rose-500/40 rounded-xl px-4 py-3 text-xs text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Detected Stack & Tool Availability */}
      <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Wrench className="w-4 h-4 text-zinc-300" />
            <h3 className="text-sm font-semibold text-white">Project Stack &amp; Host Runtime Tools</h3>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadWorkspaceDevInfo()}
            className="min-h-[36px] px-3 rounded-xl bg-black border border-[#26262a] text-xs text-zinc-300 hover:text-white flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>

        {loading && !project ? (
          <div className="h-24 bg-black/50 rounded-xl animate-pulse" />
        ) : project ? (
          <div className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="bg-black border border-[#26262a] rounded-xl p-3.5">
                <div className="text-zinc-500 mb-1">Detected Project Types</div>
                <div className="text-zinc-200 font-medium">
                  {project.projectTypes.length > 0 ? project.projectTypes.join(' · ') : 'Empty / Custom'}
                </div>
              </div>
              <div className="bg-black border border-[#26262a] rounded-xl p-3.5">
                <div className="text-zinc-500 mb-1">Manifests Found</div>
                <div className="text-zinc-200 font-mono truncate">
                  {project.manifests.length > 0 ? project.manifests.join(', ') : 'None yet'}
                </div>
              </div>
              <div className="bg-black border border-[#26262a] rounded-xl p-3.5">
                <div className="text-zinc-500 mb-1">Package Scripts</div>
                <div className="text-zinc-200 font-mono truncate">
                  {Object.keys(project.scripts || {}).length > 0
                    ? Object.keys(project.scripts).join(', ')
                    : 'No scripts'}
                </div>
              </div>
            </div>

            <div>
              <div className="text-xs text-zinc-400 mb-2">Available Container Binaries</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-2">
                {Object.entries(project.availableTools || {}).map(([tool, available]) => (
                  <div
                    key={tool}
                    className="flex items-center justify-between px-3 py-2 rounded-xl bg-black border border-[#26262a] text-xs"
                  >
                    <span className="font-mono text-zinc-200">{tool}</span>
                    {available ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-zinc-600 shrink-0" />
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* Sandboxed Command Runner */}
      <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-4">
        <div className="flex items-center gap-2.5">
          <Terminal className="w-4 h-4 text-zinc-300" />
          <div>
            <h3 className="text-sm font-semibold text-white">Sandboxed Workspace Runner</h3>
            <p className="text-xs text-zinc-400">
              Runs allowlisted developer binaries strictly inside your isolated workspace with timeout protection.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {QUICK_COMMANDS.map((preset) => (
            <button
              key={preset}
              type="button"
              disabled={running}
              onClick={() => void handleRunCommand(preset)}
              className="min-h-[34px] px-3 rounded-lg bg-black border border-[#26262a] text-xs font-mono text-zinc-300 hover:text-white hover:border-zinc-500 transition-colors"
            >
              {preset}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleRunCommand();
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <input
            type="text"
            value={commandInput}
            onChange={(e) => setCommandInput(e.target.value)}
            placeholder="e.g. npm test"
            className="flex-1 min-h-[42px] px-3.5 rounded-xl bg-black border border-[#26262a] text-xs font-mono text-white placeholder-zinc-600 focus:outline-none focus:border-zinc-500"
          />
          <button
            type="submit"
            disabled={running || !commandInput.trim()}
            className="min-h-[42px] px-5 rounded-xl bg-white text-black text-xs font-semibold hover:bg-zinc-200 disabled:opacity-50 flex items-center justify-center gap-2"
          >
            <Play className="w-3.5 h-3.5" />
            <span>{running ? 'Running...' : 'Execute'}</span>
          </button>
        </form>

        {cmdResult && (
          <div className="bg-black border border-[#26262a] rounded-xl p-4 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className={cmdResult.success ? 'text-emerald-400 font-medium' : 'text-rose-400 font-medium'}>
                {cmdResult.exitCode === 127
                  ? 'Tool Unavailable on Host (exit 127)'
                  : cmdResult.success
                  ? 'Completed'
                  : 'Failed'}
              </span>
              <span className="text-zinc-500 font-mono tabular-nums">
                exit {cmdResult.exitCode ?? '—'}
              </span>
            </div>
            {cmdResult.error && (
              <div className="text-xs text-rose-300">{cmdResult.error}</div>
            )}
            {(cmdResult.stdout || cmdResult.stderr) && (
              <pre className="text-xs font-mono text-zinc-300 whitespace-pre-wrap break-words max-h-64 overflow-y-auto pt-1">
                {[cmdResult.stdout, cmdResult.stderr].filter(Boolean).join('\n')}
              </pre>
            )}
          </div>
        )}
      </div>

      {/* Git Status & Diff Preview */}
      <div className="bg-[#141416] border border-[#26262a] rounded-2xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <GitBranch className="w-4 h-4 text-zinc-300" />
            <h3 className="text-sm font-semibold text-white">Git Repository Status</h3>
          </div>
          {gitStatus?.isRepo && (
            <span className="text-xs font-mono text-zinc-300">
              branch: {gitStatus.branch || 'HEAD'}
            </span>
          )}
        </div>

        {!gitStatus || !gitStatus.isRepo ? (
          <p className="text-xs text-zinc-500">
            No Git repository initialized in this workspace yet. Clone a repository in Files &amp; Workspace or run <span className="font-mono text-zinc-300">git init</span>.
          </p>
        ) : (
          <div className="space-y-3 text-xs">
            <div>
              <div className="text-zinc-400 mb-1.5">
                Changed Files ({gitStatus.changedFiles.length})
              </div>
              {gitStatus.changedFiles.length === 0 ? (
                <div className="text-zinc-500">Working tree clean.</div>
              ) : (
                <div className="bg-black border border-[#26262a] rounded-xl divide-y divide-[#222226] max-h-40 overflow-y-auto">
                  {gitStatus.changedFiles.map((file, idx) => (
                    <div key={`${file.path}-${idx}`} className="px-3 py-2 flex items-center justify-between font-mono">
                      <span className="text-zinc-200">{file.path}</span>
                      <span className="text-amber-400">{file.status}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {gitStatus.diffPreview && (
              <div>
                <div className="text-zinc-400 mb-1.5">Diff Preview</div>
                <pre className="bg-black border border-[#26262a] rounded-xl p-3 font-mono text-[11px] text-zinc-300 whitespace-pre-wrap max-h-52 overflow-y-auto">
                  {gitStatus.diffPreview}
                </pre>
              </div>
            )}

            {gitStatus.recentCommits.length > 0 && (
              <div>
                <div className="text-zinc-400 mb-1.5">Recent Commits</div>
                <div className="bg-black border border-[#26262a] rounded-xl p-3 space-y-1 font-mono text-[11px] text-zinc-300">
                  {gitStatus.recentCommits.map((commit, i) => (
                    <div key={i} className="truncate">{commit}</div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
