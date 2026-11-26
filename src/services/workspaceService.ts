/**
 * INF BRAIN Isolated Workspace & Execution Service
 * Manages per-user isolated workspace filesystem, real GitHub repository cloning,
 * package installation (npm, pip, yarn, pnpm), and project file access.
 */

import { auth } from '../firebase';
import { WorkspacePackage } from '../types';

export interface RepoInstallProgress {
  stage: 'validating' | 'cloning' | 'inspecting' | 'installing_deps' | 'verifying' | 'completed' | 'failed';
  message: string;
  progressPercent: number;
  logs: string[];
  repoName?: string;
  filesInstalled?: string[];
  error?: string;
}

export interface WorkspaceFile {
  name: string;
  path: string;
  size: number;
  isDirectory: boolean;
  modifiedAt: string;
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

  /**
   * Installs a real GitHub repository into user's isolated workspace
   */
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
        logs: [`[Validation] Checking target URL: ${repoUrl}`]
      });

      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

      onProgress?.({
        stage: 'cloning',
        message: 'Cloning repository into isolated workspace directory...',
        progressPercent: 40,
        logs: [`[Git Clone] Allocating sandbox workspace container for ${workspaceId}`]
      });

      const res = await fetch('/api/workspace/install-repo', {
        method: 'POST',
        headers,
        body: JSON.stringify({ repoUrl, workspaceId })
      });

      const data = await res.json();

      if (!res.ok || !data.success) {
        const errorMsg = data.error || data.message || "Failed to install repository.";
        onProgress?.({
          stage: 'failed',
          message: errorMsg,
          progressPercent: 100,
          logs: data.logs || [`[Error] ${errorMsg}`],
          error: errorMsg
        });
        return { success: false, logs: data.logs || [], error: errorMsg };
      }

      onProgress?.({
        stage: 'completed',
        message: `Successfully installed repository "${data.repoName}" with all verified dependencies!`,
        progressPercent: 100,
        logs: data.logs || [`[Success] Repository ${data.repoName} ready in isolated workspace.`],
        repoName: data.repoName,
        filesInstalled: data.filesInstalled
      });

      return {
        success: true,
        repoName: data.repoName,
        logs: data.logs || []
      };
    } catch (err: any) {
      const errorMsg = err?.message || "Network error while connecting to workspace engine.";
      onProgress?.({
        stage: 'failed',
        message: errorMsg,
        progressPercent: 100,
        logs: [`[Exception] ${errorMsg}`],
        error: errorMsg
      });
      return { success: false, logs: [], error: errorMsg };
    }
  }

  /**
   * Installs a real package into the user's isolated workspace environment
   */
  public async installPackage(
    packageName: string,
    manager: 'npm' | 'pip' | 'auto' = 'auto',
    workspaceId: string = 'default'
  ): Promise<{ success: boolean; packageName: string; version?: string; logs: string[]; error?: string }> {
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

      const res = await fetch('/api/workspace/install-package', {
        method: 'POST',
        headers,
        body: JSON.stringify({ packageName, manager, workspaceId })
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        return {
          success: false,
          packageName,
          logs: data.logs || [],
          error: data.error || data.message || `Failed to install package ${packageName}.`
        };
      }

      return {
        success: true,
        packageName: data.packageName,
        version: data.version,
        logs: data.logs || []
      };
    } catch (err: any) {
      return {
        success: false,
        packageName,
        logs: [],
        error: err?.message || `Network error during package installation of ${packageName}.`
      };
    }
  }

  /**
   * Retrieves all installed packages in the workspace
   */
  public async getInstalledPackages(workspaceId: string = 'default'): Promise<WorkspacePackage[]> {
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = {};
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

      const res = await fetch(`/api/workspace/packages?workspaceId=${encodeURIComponent(workspaceId)}`, { headers });
      if (res.ok) {
        const data = await res.json();
        return data.packages || [];
      }
    } catch (err) {
      console.warn("[WorkspaceService] Error fetching installed packages:", err);
    }
    return [];
  }

  /**
   * Retrieves files within the isolated user workspace
   */
  public async getWorkspaceFiles(workspaceId: string = 'default'): Promise<WorkspaceFile[]> {
    try {
      const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
      const headers: Record<string, string> = {};
      if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

      const res = await fetch(`/api/workspace/files?workspaceId=${encodeURIComponent(workspaceId)}`, { headers });
      if (res.ok) {
        const data = await res.json();
        return data.files || [];
      }
    } catch (err) {
      console.warn("[WorkspaceService] Error fetching workspace files:", err);
    }
    return [];
  }
}

export const workspaceService = WorkspaceService.getInstance();
