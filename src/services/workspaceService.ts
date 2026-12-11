/**
 * INFRA Workspace IDE, DevTools & Autonomous Agent Service
 * Manages isolated user workspaces, file operations, snapshot history/restore,
 * ZIP import/export, project/tool detection, sandboxed commands, Git status,
 * package management, and 8-stage SSE autonomous agent runs.
 */

import { auth } from '../firebase';
import { getApiUrl } from '../lib/apiBase';
import {
  AgentRunRecord,
  FileHistoryVersion,
  GitWorkspaceStatus,
  ProviderPreference,
  WorkspaceFileEntry,
  WorkspacePackage,
  WorkspaceProjectInfo,
} from '../types';

export interface RepoInstallProgress {
  stage: 'validating' | 'cloning' | 'inspecting' | 'installing_deps' | 'verifying' | 'completed' | 'failed';
  message: string;
  progressPercent: number;
  logs: string[];
  repoName?: string;
  filesInstalled?: string[];
  error?: string;
}

export type WorkspaceFile = WorkspaceFileEntry;

async function getAuthHeaders(json = true): Promise<Record<string, string>> {
  const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
  const headers: Record<string, string> = {};
  if (json) headers['Content-Type'] = 'application/json';
  if (idToken) headers['Authorization'] = `Bearer ${idToken}`;
  return headers;
}

function inferLanguageFromPath(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescriptreact',
    js: 'javascript',
    jsx: 'javascriptreact',
    json: 'json',
    md: 'markdown',
    py: 'python',
    css: 'css',
    html: 'html',
    yml: 'yaml',
    yaml: 'yaml',
    sh: 'shell',
  };
  return map[ext] || 'text';
}

export class WorkspaceService {
  private static instance: WorkspaceService;

  private constructor() {}

  public static getInstance(): WorkspaceService {
    if (!WorkspaceService.instance) {
      WorkspaceService.instance = new WorkspaceService();
    }
    return WorkspaceService.instance;
  }

  public async installRepository(
    repoUrl: string,
    workspaceId: string = 'default',
    onProgress?: (progress: RepoInstallProgress) => void
  ): Promise<{ success: boolean; repoName?: string; logs: string[]; error?: string }> {
    try {
      onProgress?.({
        stage: 'validating',
        message: 'Validating GitHub repository URL and sandbox boundaries...',
        progressPercent: 15,
        logs: [`[Validation] Checking target URL: ${repoUrl}`],
      });

      const headers = await getAuthHeaders(true);

      onProgress?.({
        stage: 'cloning',
        message: 'Cloning repository into isolated workspace directory...',
        progressPercent: 40,
        logs: [`[Git Clone] Allocating sandbox workspace container for ${workspaceId}`],
      });

      const res = await fetch(getApiUrl('/api/workspace/install-repo'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoUrl, workspaceId, approved: true }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.success) {
        const errorMsg = data.error || data.message || 'Failed to install repository.';
        onProgress?.({
          stage: 'failed',
          message: errorMsg,
          progressPercent: 100,
          logs: data.logs || [`[Error] ${errorMsg}`],
          error: errorMsg,
        });
        return { success: false, logs: data.logs || [], error: errorMsg };
      }

      onProgress?.({
        stage: 'completed',
        message: `Successfully installed repository "${data.repoName}" with verified dependencies.`,
        progressPercent: 100,
        logs: data.logs || [`[Success] Repository ${data.repoName} ready in isolated workspace.`],
        repoName: data.repoName,
        filesInstalled: data.filesInstalled,
      });

      return {
        success: true,
        repoName: data.repoName,
        logs: data.logs || [],
      };
    } catch (err: any) {
      const errorMsg = err?.message || 'Network error while connecting to workspace engine.';
      onProgress?.({
        stage: 'failed',
        message: errorMsg,
        progressPercent: 100,
        logs: [`[Exception] ${errorMsg}`],
        error: errorMsg,
      });
      return { success: false, logs: [], error: errorMsg };
    }
  }

  public async installPackage(
    packageName: string,
    manager: 'npm' | 'pip' | 'auto' = 'auto',
    workspaceId: string = 'default'
  ): Promise<{ success: boolean; packageName: string; version?: string; logs: string[]; error?: string; errorCode?: string }> {
    try {
      const headers = await getAuthHeaders(true);
      const res = await fetch(getApiUrl('/api/workspace/install-package'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ packageName, manager, workspaceId, approved: true }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        return {
          success: false,
          packageName,
          logs: data.logs || [],
          error: data.error || data.message || `Failed to install package ${packageName}.`,
          errorCode: data.errorCode,
        };
      }

      return {
        success: true,
        packageName: data.packageName,
        version: data.version,
        logs: data.logs || [],
      };
    } catch (err: any) {
      return {
        success: false,
        packageName,
        logs: [],
        error: err?.message || `Network error during package installation of ${packageName}.`,
      };
    }
  }

  public async uninstallPackage(
    packageName: string,
    manager: 'npm' | 'pip' | 'auto' = 'auto',
    workspaceId: string = 'default'
  ): Promise<{ success: boolean; logs: string[]; error?: string }> {
    try {
      const headers = await getAuthHeaders(true);
      const res = await fetch(getApiUrl('/api/workspace/uninstall-package'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ packageName, manager, workspaceId, approved: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        return { success: false, logs: data.logs || [], error: data.error || `Failed to uninstall ${packageName}.` };
      }
      return { success: true, logs: data.logs || [] };
    } catch (err: any) {
      return { success: false, logs: [], error: err?.message || 'Uninstall failed.' };
    }
  }

  public async getInstalledPackages(workspaceId: string = 'default'): Promise<WorkspacePackage[]> {
    try {
      const headers = await getAuthHeaders(false);
      const res = await fetch(getApiUrl(`/api/workspace/packages?workspaceId=${encodeURIComponent(workspaceId)}`), { headers });
      if (res.ok) {
        const data = await res.json();
        return data.packages || [];
      }
    } catch (err) {
      console.warn('[WorkspaceService] Error fetching installed packages:', err);
    }
    return [];
  }

  public async getWorkspaceFiles(workspaceId: string = 'default'): Promise<WorkspaceFile[]> {
    try {
      const headers = await getAuthHeaders(false);
      const res = await fetch(getApiUrl(`/api/workspace/files?workspaceId=${encodeURIComponent(workspaceId)}`), { headers });
      if (res.ok) {
        const data = await res.json();
        return Array.isArray(data.files) ? data.files : [];
      }
    } catch (err) {
      console.warn('[WorkspaceService] Error fetching workspace files:', err);
    }
    return [];
  }

  public async readFile(filePath: string, workspaceId: string = 'default'): Promise<{
    path: string;
    content: string;
    size: number;
    modifiedAt: string;
    language: string;
  }> {
    const headers = await getAuthHeaders(false);
    const res = await fetch(
      getApiUrl(`/api/workspace/file?workspaceId=${encodeURIComponent(workspaceId)}&path=${encodeURIComponent(filePath)}`),
      { headers }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Failed to read ${filePath} (${res.status})`);
    }
    return {
      path: data.path || filePath,
      content: typeof data.content === 'string' ? data.content : '',
      size: Number(data.size || 0),
      modifiedAt: data.modifiedAt || new Date().toISOString(),
      language: inferLanguageFromPath(data.path || filePath),
    };
  }

  public async saveFile(
    filePath: string,
    content: string,
    workspaceId: string = 'default'
  ): Promise<{
    success: boolean;
    path: string;
    size: number;
    diff?: { added: number; removed: number; preview?: string };
    versionId?: string;
  }> {
    const headers = await getAuthHeaders(true);
    const res = await fetch(getApiUrl('/api/workspace/file'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceId, path: filePath, content, approved: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Failed to save ${filePath} (${res.status})`);
    }
    return data;
  }

  public async createDirectory(dirPath: string, workspaceId: string = 'default'): Promise<void> {
    const headers = await getAuthHeaders(true);
    const res = await fetch(getApiUrl('/api/workspace/mkdir'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceId, path: dirPath, approved: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Failed to create folder (${res.status})`);
    }
  }

  public async renameEntry(oldPath: string, newPath: string, workspaceId: string = 'default'): Promise<void> {
    const headers = await getAuthHeaders(true);
    const res = await fetch(getApiUrl('/api/workspace/rename'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceId, oldPath, newPath, approved: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Failed to rename (${res.status})`);
    }
  }

  public async deleteEntry(targetPath: string, workspaceId: string = 'default'): Promise<void> {
    const headers = await getAuthHeaders(false);
    const res = await fetch(
      getApiUrl(`/api/workspace/entry?workspaceId=${encodeURIComponent(workspaceId)}&path=${encodeURIComponent(targetPath)}&approved=true`),
      { method: 'DELETE', headers }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Failed to delete (${res.status})`);
    }
  }

  public async searchFiles(
    queryText: string,
    workspaceId: string = 'default',
    mode: 'files' | 'content' = 'content'
  ): Promise<Array<{
    path: string;
    line?: number;
    snippet?: string;
  }>> {
    const headers = await getAuthHeaders(false);
    const res = await fetch(
      getApiUrl(`/api/workspace/search?workspaceId=${encodeURIComponent(workspaceId)}&q=${encodeURIComponent(queryText)}&mode=${mode}`),
      { headers }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Search failed (${res.status})`);
    }
    return Array.isArray(data.results) ? data.results : [];
  }

  public async getFileHistory(filePath: string, workspaceId: string = 'default'): Promise<FileHistoryVersion[]> {
    const headers = await getAuthHeaders(false);
    const res = await fetch(
      getApiUrl(`/api/workspace/file/history?workspaceId=${encodeURIComponent(workspaceId)}&path=${encodeURIComponent(filePath)}`),
      { headers }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Failed to load file history (${res.status})`);
    }
    return Array.isArray(data.versions) ? data.versions : [];
  }

  public async restoreFileVersion(filePath: string, versionId: string, workspaceId: string = 'default'): Promise<{ content?: string; size?: number }> {
    const headers = await getAuthHeaders(true);
    const res = await fetch(getApiUrl('/api/workspace/file/restore'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceId, path: filePath, versionId, approved: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Failed to restore version (${res.status})`);
    }
    return data;
  }

  public async importZip(file: File, workspaceId: string = 'default'): Promise<{ importedFiles: string[]; skippedEntries: string[] }> {
    const arrayBuffer = await file.arrayBuffer();
    const bytes = new Uint8Array(arrayBuffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    const base64Zip = btoa(binary);
    const headers = await getAuthHeaders(true);
    const res = await fetch(getApiUrl('/api/workspace/zip/import'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceId, base64Zip, approved: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `ZIP import failed (${res.status})`);
    }
    return {
      importedFiles: Array.isArray(data.importedFiles) ? data.importedFiles : [],
      skippedEntries: Array.isArray(data.skippedEntries) ? data.skippedEntries : [],
    };
  }

  public async exportZip(workspaceId: string = 'default'): Promise<{ blob: Blob; filename: string; fileCount: number }> {
    const headers = await getAuthHeaders(false);
    const res = await fetch(getApiUrl(`/api/workspace/zip/export?workspaceId=${encodeURIComponent(workspaceId)}`), { headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.base64) {
      throw new Error(data?.error || `ZIP export failed (${res.status})`);
    }
    const binary = atob(data.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: 'application/zip' });
    return {
      blob,
      filename: data.fileName || `infra-workspace-${workspaceId}.zip`,
      fileCount: Number(data.fileCount || 0),
    };
  }

  public async detectProject(workspaceId: string = 'default'): Promise<WorkspaceProjectInfo> {
    const headers = await getAuthHeaders(false);
    const res = await fetch(getApiUrl(`/api/workspace/detect?workspaceId=${encodeURIComponent(workspaceId)}`), { headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Project detection failed (${res.status})`);
    }
    return data.project || data;
  }

  public async runCommand(
    command: string,
    workspaceId: string = 'default'
  ): Promise<{
    success: boolean;
    bin?: string;
    args?: string[];
    exitCode: number | null;
    stdout: string;
    stderr: string;
    error?: string;
  }> {
    const headers = await getAuthHeaders(true);
    const res = await fetch(getApiUrl('/api/workspace/command'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ workspaceId, command, approved: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 403 || res.status === 409) {
      throw new Error(data?.error || 'Command execution blocked by permission settings.');
    }
    return {
      success: Boolean(data.success),
      bin: data.bin,
      args: Array.isArray(data.args) ? data.args : undefined,
      exitCode: typeof data.exitCode === 'number' ? data.exitCode : null,
      stdout: data.stdout || '',
      stderr: data.stderr || '',
      error: data.error,
    };
  }

  public async getGitStatus(workspaceId: string = 'default'): Promise<GitWorkspaceStatus> {
    const headers = await getAuthHeaders(false);
    const res = await fetch(getApiUrl(`/api/workspace/git?workspaceId=${encodeURIComponent(workspaceId)}`), { headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Failed to inspect Git status (${res.status})`);
    }
    return data.git || data;
  }

  // ---- 8-Stage Autonomous Agent Runner ----

  public async startAgentRun(
    goal: string,
    workspaceId: string = 'default',
    providerPreference: ProviderPreference = 'auto'
  ): Promise<AgentRunRecord> {
    const headers = await getAuthHeaders(true);
    const res = await fetch(getApiUrl('/api/agent/run'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ goal, workspaceId, providerPreference, approved: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `Failed to start agent run (${res.status})`);
    }
    return data.run;
  }

  public async listAgentRuns(): Promise<AgentRunRecord[]> {
    const headers = await getAuthHeaders(false);
    const res = await fetch(getApiUrl('/api/agent/runs'), { headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return [];
    return Array.isArray(data.runs) ? data.runs : [];
  }

  public async getAgentRun(runId: string): Promise<AgentRunRecord | null> {
    const headers = await getAuthHeaders(false);
    const res = await fetch(getApiUrl(`/api/tasks/${encodeURIComponent(runId)}/logs`), { headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return null;
    return data.run || null;
  }

  public async approveAgentRun(runId: string): Promise<AgentRunRecord> {
    const headers = await getAuthHeaders(true);
    const res = await fetch(getApiUrl(`/api/agent/${encodeURIComponent(runId)}/approve`), {
      method: 'POST',
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || 'Failed to approve agent action');
    return data.run;
  }

  public async rejectAgentRun(runId: string): Promise<AgentRunRecord> {
    const headers = await getAuthHeaders(true);
    const res = await fetch(getApiUrl(`/api/agent/${encodeURIComponent(runId)}/reject`), {
      method: 'POST',
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || 'Failed to reject agent action');
    return data.run;
  }

  public async cancelAgentRun(runId: string): Promise<AgentRunRecord> {
    const headers = await getAuthHeaders(true);
    const res = await fetch(getApiUrl(`/api/agent/${encodeURIComponent(runId)}/cancel`), {
      method: 'POST',
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || 'Failed to cancel agent run');
    return data.run;
  }

  public subscribeAgentStream(
    runId: string,
    onEvent: (event: { type: string; run?: AgentRunRecord; stage?: string; status?: string; log?: any; message?: string }) => void
  ): () => void {
    const controller = new AbortController();
    (async () => {
      try {
        const headers = await getAuthHeaders(false);
        const res = await fetch(getApiUrl(`/api/tasks/${encodeURIComponent(runId)}/stream`), {
          headers,
          signal: controller.signal,
        });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || '';
          for (const raw of lines) {
            const trimmed = raw.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (!payload || payload === '[DONE]') continue;
            try {
              onEvent(JSON.parse(payload));
            } catch {
              // ignore malformed chunk
            }
          }
        }
      } catch {
        // Closed or aborted cleanly
      }
    })();
    return () => controller.abort();
  }
}

export const workspaceService = WorkspaceService.getInstance();
