/**
 * INFRA Plugin & Permission System Service
 * Manages plugin discovery, installation, configuration, and granular permission enforcement:
 * READ_FILES, WRITE_FILES, NETWORK_ACCESS, EXECUTE_COMMANDS, DATABASE_ACCESS, EXTERNAL_API_ACCESS.
 */

import { PluginItem } from '../types';
import { auth } from '../firebase';
import { getApiUrl } from '../lib/apiBase';

export interface RepoInspectionResult {
  name: string;
  description: string;
  stars: number;
  forks: number;
  language: string;
  defaultBranch: string;
  files: string[];
  securityAudit: string[];
  permissionsRequired: string[];
  sandboxReady: boolean;
}

export interface PluginExecutionResult {
  success: boolean;
  pluginId: string;
  action: string;
  output?: any;
  error?: string;
  logs: string[];
  executionTimeMs: number;
}

/**
 * Loads all installed plugins and available directory items
 */
export async function getPlugins(): Promise<PluginItem[]> {
  try {
    const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
    const headers: Record<string, string> = {};
    if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

    const res = await fetch(getApiUrl('/api/plugins'), { headers });
    if (!res.ok) throw new Error(`HTTP error ${res.status}`);
    const data = await res.json();
    return data.plugins || [];
  } catch (err) {
    console.warn("[PluginService] Error loading plugins:", err);
    return [];
  }
}

/**
 * Toggles an installed plugin's active status
 */
export async function togglePlugin(pluginId: string, isEnabled: boolean): Promise<boolean> {
  try {
    const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

    const res = await fetch(getApiUrl('/api/plugins/toggle'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ pluginId, isEnabled })
    });

    return res.ok;
  } catch (err) {
    console.warn("[PluginService] Error toggling plugin:", err);
    return false;
  }
}

/**
 * Installs a plugin into the user's environment
 */
export async function installPlugin(plugin: Partial<PluginItem>): Promise<boolean> {
  try {
    const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

    const res = await fetch(getApiUrl('/api/plugins/install'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ plugin })
    });

    return res.ok;
  } catch (err) {
    console.warn("[PluginService] Error installing plugin:", err);
    return false;
  }
}

/**
 * Uninstalls a plugin
 */
export async function uninstallPlugin(pluginId: string): Promise<boolean> {
  try {
    const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

    const res = await fetch(getApiUrl('/api/plugins/uninstall'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ pluginId })
    });

    return res.ok;
  } catch (err) {
    console.warn("[PluginService] Error uninstalling plugin:", err);
    return false;
  }
}

/**
 * Executes a plugin action with permission enforcement
 */
export async function executePlugin(
  pluginId: string, 
  action: string, 
  params: Record<string, any> = {}
): Promise<PluginExecutionResult> {
  const t0 = performance.now();
  try {
    const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

    const res = await fetch(getApiUrl('/api/plugins/execute'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ pluginId, action, params })
    });

    const data = await res.json();
    return {
      success: res.ok && data.success,
      pluginId,
      action,
      output: data.output,
      error: data.error,
      logs: data.logs || [],
      executionTimeMs: Math.round(performance.now() - t0)
    };
  } catch (err: any) {
    return {
      success: false,
      pluginId,
      action,
      error: err?.message || "Plugin execution failed.",
      logs: [`[Exception] ${err?.message || err}`],
      executionTimeMs: Math.round(performance.now() - t0)
    };
  }
}

/**
 * Audits and inspects a GitHub repository for sandbox installation
 */
export async function inspectGitHubRepository(repoUrl: string): Promise<{ success: boolean; repo?: RepoInspectionResult; error?: string }> {
  try {
    const idToken = await auth.currentUser?.getIdToken().catch(() => undefined);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (idToken) headers['Authorization'] = `Bearer ${idToken}`;

    const res = await fetch(getApiUrl('/api/repo/inspect'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ repoUrl })
    });

    const data = await res.json();
    if (!res.ok || !data.success) {
      return {
        success: false,
        error: data.error || data.message || "Failed to inspect repository."
      };
    }

    return {
      success: true,
      repo: data.repo
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || "Network error while connecting to repository inspector."
    };
  }
}
