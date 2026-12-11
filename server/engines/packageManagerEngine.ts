import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  buildSanitizedChildEnv,
  checkBinaryAvailable,
  getWorkspaceRootForUser,
  listWorkspacePackages,
} from '../executionEngine';
import {
  checkOperationPermission,
  createSensitiveConfirmationToken,
  verifyAndConsumeConfirmationToken,
} from '../permissionService';
import { infraEventBus } from '../core/eventBus';

const execFileAsync = promisify(execFile);

export type SupportedPackageManager = 'npm' | 'pnpm' | 'pip' | 'pip3';

export interface RegistryPackageSearchResult {
  name: string;
  version: string;
  description: string;
  manager: 'npm' | 'pip';
  homepage?: string;
  license?: string;
  score?: number;
}

export interface PackageVersionInspection {
  ok: boolean;
  name: string;
  manager: 'npm' | 'pip';
  latestVersion?: string;
  versions: string[];
  dependencies?: Record<string, string>;
  description?: string;
  license?: string;
  homepage?: string;
  error?: string;
}

export interface DependencyConflictReport {
  hasConflicts: boolean;
  packageName: string;
  requestedSpec: string;
  existingSpec?: string;
  lockfileSpec?: string;
  conflicts: Array<{
    type: 'version_mismatch' | 'peer_or_major_jump' | 'duplicate_manager';
    detail: string;
  }>;
  safeToProceed: boolean;
}

export interface LockfileSummary {
  workspaceId: string;
  lockfiles: Array<{
    file: string;
    manager: 'npm' | 'pnpm' | 'pip';
    dependencyCount: number;
    entries: Array<{ name: string; version: string }>;
  }>;
  packageJsonPresent: boolean;
  requirementsTxtPresent: boolean;
}

const VALID_PKG_SPEC_REGEX = /^(@[a-z0-9_.-]+\/)?[a-z0-9_.-]+(@[a-z0-9_.^~*+-]+|==[a-z0-9_.*+-]+|>=?[a-z0-9_.-]+)?$/i;
const VALID_BASE_PKG_REGEX = /^(@[a-z0-9_.-]+\/)?[a-z0-9_.-]+$/i;

export function parsePackageSpec(rawSpec: string): { baseName: string; versionConstraint?: string; valid: boolean } {
  const clean = (rawSpec || '').trim();
  if (!clean || clean.length > 140 || !VALID_PKG_SPEC_REGEX.test(clean)) {
    return { baseName: clean, valid: false };
  }
  const eqIdx = clean.indexOf('==');
  if (eqIdx > 0) {
    return {
      baseName: clean.slice(0, eqIdx),
      versionConstraint: clean.slice(eqIdx + 2),
      valid: true,
    };
  }
  const lastAt = clean.lastIndexOf('@');
  if (lastAt > 0) {
    return {
      baseName: clean.slice(0, lastAt),
      versionConstraint: clean.slice(lastAt + 1),
      valid: true,
    };
  }
  return { baseName: clean, valid: true };
}

export async function detectAvailablePackageManagers(): Promise<{
  npm: boolean;
  pnpm: boolean;
  pip: boolean;
  pip3: boolean;
  pythonPipModule: boolean;
}> {
  const [npmOk, pnpmOk, pip3Ok, pipOk, pyOk] = await Promise.all([
    checkBinaryAvailable('npm'),
    checkBinaryAvailable('pnpm'),
    checkBinaryAvailable('pip3'),
    checkBinaryAvailable('pip'),
    checkBinaryAvailable('python3'),
  ]);

  let pythonPipModule = false;
  if (pyOk && !pip3Ok && !pipOk) {
    try {
      await execFileAsync('python3', ['-m', 'pip', '--version'], {
        timeout: 2500,
        env: buildSanitizedChildEnv(),
      });
      pythonPipModule = true;
    } catch {
      pythonPipModule = false;
    }
  }

  return {
    npm: npmOk,
    pnpm: pnpmOk,
    pip: pipOk || pip3Ok || pythonPipModule,
    pip3: pip3Ok || pythonPipModule,
    pythonPipModule,
  };
}

export async function searchPackageRegistry(
  query: string,
  manager: 'npm' | 'pip' = 'npm',
  limit: number = 10
): Promise<{ ok: boolean; manager: 'npm' | 'pip'; results: RegistryPackageSearchResult[]; error?: string }> {
  const clean = (query || '').trim();
  if (!clean || clean.length > 120) {
    return { ok: false, manager, results: [], error: 'Search query must be 1–120 characters.' };
  }
  const boundedLimit = Math.min(25, Math.max(1, Math.round(limit)));

  try {
    if (manager === 'npm') {
      const url = `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(clean)}&size=${boundedLimit}`;
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'INFRA-OS-PackageManager/1.0' },
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) {
        return { ok: false, manager, results: [], error: `npm registry returned HTTP ${res.status}` };
      }
      const data: any = await res.json();
      const objects = Array.isArray(data?.objects) ? data.objects : [];
      const results: RegistryPackageSearchResult[] = objects.map((obj: any) => ({
        name: String(obj?.package?.name || ''),
        version: String(obj?.package?.version || ''),
        description: String(obj?.package?.description || '').slice(0, 260),
        manager: 'npm',
        homepage: obj?.package?.links?.homepage || obj?.package?.links?.npm,
        license: typeof obj?.package?.license === 'string' ? obj.package.license : undefined,
        score: typeof obj?.score?.final === 'number' ? Number(obj.score.final.toFixed(3)) : undefined,
      }));
      return { ok: true, manager, results };
    }

    // PyPI direct package JSON lookup (official JSON API)
    const slug = clean.toLowerCase().replace(/[^a-z0-9_.-]/g, '-');
    const url = `https://pypi.org/pypi/${encodeURIComponent(slug)}/json`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'INFRA-OS-PackageManager/1.0' },
      signal: AbortSignal.timeout(6000),
    });
    if (res.status === 404) {
      return { ok: true, manager: 'pip', results: [] };
    }
    if (!res.ok) {
      return { ok: false, manager: 'pip', results: [], error: `PyPI returned HTTP ${res.status}` };
    }
    const data: any = await res.json();
    const info = data?.info || {};
    return {
      ok: true,
      manager: 'pip',
      results: [
        {
          name: String(info.name || slug),
          version: String(info.version || ''),
          description: String(info.summary || '').slice(0, 260),
          manager: 'pip',
          homepage: info.home_page || info.project_url,
          license: typeof info.license === 'string' ? info.license.slice(0, 60) : undefined,
        },
      ],
    };
  } catch (err: any) {
    return {
      ok: false,
      manager,
      results: [],
      error: err?.message || `Failed to query ${manager} registry.`,
    };
  }
}

export async function inspectPackageVersion(
  packageName: string,
  manager: 'npm' | 'pip' = 'npm'
): Promise<PackageVersionInspection> {
  const parsed = parsePackageSpec(packageName);
  if (!parsed.valid || !VALID_BASE_PKG_REGEX.test(parsed.baseName)) {
    return { ok: false, name: packageName, manager, versions: [], error: 'Invalid package name format.' };
  }

  try {
    if (manager === 'npm') {
      const encoded = parsed.baseName.startsWith('@')
        ? `@${encodeURIComponent(parsed.baseName.slice(1))}`
        : encodeURIComponent(parsed.baseName);
      const res = await fetch(`https://registry.npmjs.org/${encoded}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'INFRA-OS-PackageManager/1.0' },
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) {
        return {
          ok: false,
          name: parsed.baseName,
          manager,
          versions: [],
          error: res.status === 404 ? `Package "${parsed.baseName}" not found on npm.` : `npm registry HTTP ${res.status}`,
        };
      }
      const data: any = await res.json();
      const latestVersion = String(data?.['dist-tags']?.latest || '');
      const allVersions = data?.versions ? Object.keys(data.versions) : [];
      const targetVer = parsed.versionConstraint && data?.versions?.[parsed.versionConstraint]
        ? parsed.versionConstraint
        : latestVersion;
      const meta = data?.versions?.[targetVer] || {};
      return {
        ok: true,
        name: String(data?.name || parsed.baseName),
        manager: 'npm',
        latestVersion,
        versions: allVersions.slice(-20).reverse(),
        dependencies: meta?.dependencies || {},
        description: String(data?.description || meta?.description || '').slice(0, 300),
        license: typeof meta?.license === 'string' ? meta.license : typeof data?.license === 'string' ? data.license : undefined,
        homepage: data?.homepage,
      };
    }

    const res = await fetch(`https://pypi.org/pypi/${encodeURIComponent(parsed.baseName)}/json`, {
      headers: { Accept: 'application/json', 'User-Agent': 'INFRA-OS-PackageManager/1.0' },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      return {
        ok: false,
        name: parsed.baseName,
        manager: 'pip',
        versions: [],
        error: res.status === 404 ? `Package "${parsed.baseName}" not found on PyPI.` : `PyPI HTTP ${res.status}`,
      };
    }
    const data: any = await res.json();
    const info = data?.info || {};
    const releases = data?.releases ? Object.keys(data.releases) : [];
    const reqDist: string[] = Array.isArray(info?.requires_dist) ? info.requires_dist : [];
    const deps: Record<string, string> = {};
    for (const item of reqDist.slice(0, 30)) {
      const m = /^([a-zA-Z0-9_.-]+)\s*(.*)$/.exec(item);
      if (m) deps[m[1]] = m[2] || '*';
    }
    return {
      ok: true,
      name: String(info?.name || parsed.baseName),
      manager: 'pip',
      latestVersion: String(info?.version || ''),
      versions: releases.slice(-20).reverse(),
      dependencies: deps,
      description: String(info?.summary || '').slice(0, 300),
      license: typeof info?.license === 'string' ? info.license.slice(0, 60) : undefined,
      homepage: info?.home_page || info?.project_url,
    };
  } catch (err: any) {
    return {
      ok: false,
      name: parsed.baseName,
      manager,
      versions: [],
      error: err?.message || 'Version lookup failed.',
    };
  }
}

export function inspectWorkspaceLockfiles(uid: string, workspaceId: string = 'default'): LockfileSummary {
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  const lockfiles: LockfileSummary['lockfiles'] = [];

  const pkgLockPath = path.join(wsRoot, 'package-lock.json');
  if (fs.existsSync(pkgLockPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgLockPath, 'utf-8'));
      const entries: Array<{ name: string; version: string }> = [];
      if (parsed?.packages && typeof parsed.packages === 'object') {
        for (const [k, v] of Object.entries<any>(parsed.packages)) {
          if (!k) continue;
          const cleanName = k.replace(/^.*node_modules\//, '');
          if (cleanName && v?.version) entries.push({ name: cleanName, version: String(v.version) });
        }
      } else if (parsed?.dependencies && typeof parsed.dependencies === 'object') {
        for (const [k, v] of Object.entries<any>(parsed.dependencies)) {
          entries.push({ name: k, version: String(v?.version || '*') });
        }
      }
      lockfiles.push({
        file: 'package-lock.json',
        manager: 'npm',
        dependencyCount: entries.length,
        entries: entries.slice(0, 150),
      });
    } catch {}
  }

  const pnpmLockPath = path.join(wsRoot, 'pnpm-lock.yaml');
  if (fs.existsSync(pnpmLockPath)) {
    try {
      const raw = fs.readFileSync(pnpmLockPath, 'utf-8');
      const entries: Array<{ name: string; version: string }> = [];
      const lines = raw.split(/\r?\n/);
      for (const line of lines) {
        const m = /^\s{2,4}(['"]?)([@a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)?)\1:\s*([^\s]+)/.exec(line);
        if (m && !['dependencies', 'devDependencies', 'packages', 'importers'].includes(m[2])) {
          entries.push({ name: m[2], version: m[3] });
        }
      }
      lockfiles.push({
        file: 'pnpm-lock.yaml',
        manager: 'pnpm',
        dependencyCount: entries.length,
        entries: entries.slice(0, 150),
      });
    } catch {}
  }

  const reqPath = path.join(wsRoot, 'requirements.txt');
  if (fs.existsSync(reqPath)) {
    try {
      const lines = fs.readFileSync(reqPath, 'utf-8').split(/\r?\n/);
      const entries: Array<{ name: string; version: string }> = [];
      for (const l of lines) {
        const clean = l.split('#')[0].trim();
        if (!clean) continue;
        const m = /^([a-zA-Z0-9_.-]+)\s*([=~<>!]+.*)?$/.exec(clean);
        if (m) entries.push({ name: m[1], version: (m[2] || '*').trim() });
      }
      lockfiles.push({
        file: 'requirements.txt',
        manager: 'pip',
        dependencyCount: entries.length,
        entries: entries.slice(0, 150),
      });
    } catch {}
  }

  return {
    workspaceId,
    lockfiles,
    packageJsonPresent: fs.existsSync(path.join(wsRoot, 'package.json')),
    requirementsTxtPresent: fs.existsSync(reqPath),
  };
}

function extractMajorVersion(spec?: string): number | null {
  if (!spec) return null;
  const m = /(\d+)\./.exec(spec);
  return m ? Number(m[1]) : null;
}

export function detectDependencyConflicts(
  uid: string,
  workspaceId: string,
  packageSpec: string,
  manager: 'npm' | 'pnpm' | 'pip' | 'pip3' = 'npm'
): DependencyConflictReport {
  const parsed = parsePackageSpec(packageSpec);
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);
  const conflicts: DependencyConflictReport['conflicts'] = [];
  let existingSpec: string | undefined;
  let lockfileSpec: string | undefined;

  if (manager === 'npm' || manager === 'pnpm') {
    const pkgPath = path.join(wsRoot, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
        existingSpec =
          pkg?.dependencies?.[parsed.baseName] ||
          pkg?.devDependencies?.[parsed.baseName] ||
          pkg?.peerDependencies?.[parsed.baseName];
      } catch {}
    }
    const locks = inspectWorkspaceLockfiles(uid, workspaceId);
    for (const lf of locks.lockfiles) {
      if (lf.manager === 'npm' || lf.manager === 'pnpm') {
        const match = lf.entries.find((e) => e.name === parsed.baseName);
        if (match) lockfileSpec = match.version;
      }
    }
    if (fs.existsSync(path.join(wsRoot, 'package-lock.json')) && manager === 'pnpm') {
      conflicts.push({
        type: 'duplicate_manager',
        detail: 'Workspace already uses npm (package-lock.json); installing via pnpm may create conflicting lockfiles.',
      });
    }
    if (fs.existsSync(path.join(wsRoot, 'pnpm-lock.yaml')) && manager === 'npm') {
      conflicts.push({
        type: 'duplicate_manager',
        detail: 'Workspace already uses pnpm (pnpm-lock.yaml); installing via npm may desync pnpm-lock.yaml.',
      });
    }
  } else {
    const reqPath = path.join(wsRoot, 'requirements.txt');
    if (fs.existsSync(reqPath)) {
      try {
        const lines = fs.readFileSync(reqPath, 'utf-8').split(/\r?\n/);
        for (const l of lines) {
          const m = /^([a-zA-Z0-9_.-]+)\s*(.*)$/.exec(l.split('#')[0].trim());
          if (m && m[1].toLowerCase() === parsed.baseName.toLowerCase()) {
            existingSpec = m[2] || '*';
            lockfileSpec = existingSpec;
          }
        }
      } catch {}
    }
  }

  if (existingSpec && parsed.versionConstraint && existingSpec !== parsed.versionConstraint) {
    const reqMajor = extractMajorVersion(parsed.versionConstraint);
    const curMajor = extractMajorVersion(existingSpec);
    if (reqMajor !== null && curMajor !== null && reqMajor !== curMajor) {
      conflicts.push({
        type: 'peer_or_major_jump',
        detail: `Requested major version (${parsed.versionConstraint}) differs from installed constraint (${existingSpec}).`,
      });
    } else {
      conflicts.push({
        type: 'version_mismatch',
        detail: `Requested version (${parsed.versionConstraint}) differs from existing manifest (${existingSpec}).`,
      });
    }
  }

  return {
    hasConflicts: conflicts.length > 0,
    packageName: parsed.baseName,
    requestedSpec: parsed.versionConstraint || 'latest',
    existingSpec,
    lockfileSpec,
    conflicts,
    safeToProceed: !conflicts.some((c) => c.type === 'duplicate_manager'),
  };
}

export interface ManagedPackageActionResult {
  success: boolean;
  status: 'completed' | 'confirmation_required' | 'tool_unavailable' | 'conflict' | 'failed';
  manager: SupportedPackageManager;
  action: 'install' | 'update' | 'remove';
  packageName: string;
  version?: string;
  requiresConfirmation?: boolean;
  confirmationToken?: string;
  expiresAt?: number;
  confirmationAction?: string;
  confirmationTargetId?: string;
  conflictReport?: DependencyConflictReport;
  verifiedInstalled?: boolean;
  logs: string[];
  error?: string;
}

function recordPythonRequirement(wsRoot: string, baseName: string, version?: string): void {
  const reqPath = path.join(wsRoot, 'requirements.txt');
  const existingLines = fs.existsSync(reqPath)
    ? fs.readFileSync(reqPath, 'utf-8').split(/\r?\n/).filter(Boolean)
    : [];
  const filtered = existingLines.filter((l) => !l.trim().toLowerCase().startsWith(baseName.toLowerCase()));
  filtered.push(version && version !== 'installed' ? `${baseName}==${version}` : baseName);
  fs.writeFileSync(reqPath, filtered.join('\n') + '\n', 'utf-8');
}

function removePythonRequirement(wsRoot: string, baseName: string): void {
  const reqPath = path.join(wsRoot, 'requirements.txt');
  if (!fs.existsSync(reqPath)) return;
  const existingLines = fs.readFileSync(reqPath, 'utf-8').split(/\r?\n/).filter(Boolean);
  const filtered = existingLines.filter((l) => !l.trim().toLowerCase().startsWith(baseName.toLowerCase()));
  fs.writeFileSync(reqPath, filtered.join('\n') + (filtered.length ? '\n' : ''), 'utf-8');
}

export async function verifyPackageInstallation(
  uid: string,
  workspaceId: string,
  packageName: string,
  manager: SupportedPackageManager
): Promise<{ verified: boolean; version?: string; lockfileSynced: boolean }> {
  const parsed = parsePackageSpec(packageName);
  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);

  if (manager === 'npm' || manager === 'pnpm') {
    const pkgJsonPath = path.join(wsRoot, 'package.json');
    let pkgVer: string | undefined;
    if (fs.existsSync(pkgJsonPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf-8'));
        pkgVer = pkg?.dependencies?.[parsed.baseName] || pkg?.devDependencies?.[parsed.baseName];
      } catch {}
    }
    const modDirExists = fs.existsSync(path.join(wsRoot, 'node_modules', ...parsed.baseName.split('/')));
    const locks = inspectWorkspaceLockfiles(uid, workspaceId);
    const lockHit = locks.lockfiles.some((l) => l.entries.some((e) => e.name === parsed.baseName));
    return {
      verified: Boolean(pkgVer || modDirExists),
      version: pkgVer,
      lockfileSynced: lockHit,
    };
  }

  const pyTargetExists = fs.existsSync(path.join(wsRoot, '.py_packages'));
  const reqPath = path.join(wsRoot, 'requirements.txt');
  let reqVer: string | undefined;
  if (fs.existsSync(reqPath)) {
    const lines = fs.readFileSync(reqPath, 'utf-8').split(/\r?\n/);
    const match = lines.find((l) => l.trim().toLowerCase().startsWith(parsed.baseName.toLowerCase()));
    if (match) reqVer = match.split('==')[1] || '*';
  }
  return {
    verified: Boolean(reqVer || pyTargetExists),
    version: reqVer,
    lockfileSynced: Boolean(reqVer),
  };
}

export async function executeManagedPackageOperation(params: {
  uid: string;
  workspaceId?: string;
  action: 'install' | 'update' | 'remove';
  packageName: string;
  manager?: SupportedPackageManager;
  confirmationToken?: string;
  allowScripts?: boolean;
  ignoreConflicts?: boolean;
}): Promise<ManagedPackageActionResult> {
  const {
    uid,
    workspaceId = 'default',
    action,
    packageName,
    manager = 'npm',
    confirmationToken,
    allowScripts = false,
    ignoreConflicts = false,
  } = params;

  const parsed = parsePackageSpec(packageName);
  const logs: string[] = [];
  if (!parsed.valid) {
    return {
      success: false,
      status: 'failed',
      manager,
      action,
      packageName,
      logs: ['[Validation] Package specification contains invalid characters.'],
      error: 'Invalid package name format.',
    };
  }

  const perm = checkOperationPermission(uid, 'package_installation', {
    workspaceId,
    approved: Boolean(confirmationToken),
  });
  if (!perm.allowed && !perm.requiresApproval) {
    return {
      success: false,
      status: 'failed',
      manager,
      action,
      packageName,
      logs: [`[Security] ${perm.reason || 'Package operations denied by user permission settings.'}`],
      error: perm.reason || 'Permission denied.',
    };
  }

  const targetId = `${workspaceId}:${manager}:${action}:${parsed.baseName}`;
  const confirmationAction = `package.${action}${allowScripts ? '.with_scripts' : ''}`;

  // Confirmation gate required for all mutating full installs, updates, removals, and script-enabled runs
  if (!confirmationToken) {
    const issued = createSensitiveConfirmationToken({
      uid,
      action: confirmationAction,
      targetId,
      ttlMs: 5 * 60 * 1000,
    });
    const conflictReport =
      action !== 'remove'
        ? detectDependencyConflicts(uid, workspaceId, packageName, manager)
        : undefined;
    return {
      success: false,
      status: 'confirmation_required',
      manager,
      action,
      packageName,
      requiresConfirmation: true,
      confirmationToken: issued.token,
      expiresAt: issued.expiresAt,
      confirmationAction,
      confirmationTargetId: targetId,
      conflictReport,
      logs: [
        `[Gate] Confirmation required before ${action} "${packageName}" via ${manager}${allowScripts ? ' (lifecycle scripts enabled)' : ''}.`,
      ],
    };
  }

  const verifiedToken = verifyAndConsumeConfirmationToken({
    uid,
    token: confirmationToken,
    action: confirmationAction,
    targetId,
  });
  if (!verifiedToken.valid) {
    return {
      success: false,
      status: 'failed',
      manager,
      action,
      packageName,
      logs: [`[Gate] ${verifiedToken.reason || 'Confirmation token invalid.'}`],
      error: verifiedToken.reason || 'Invalid confirmation token.',
    };
  }

  if (action === 'install' && !ignoreConflicts) {
    const conflictReport = detectDependencyConflicts(uid, workspaceId, packageName, manager);
    if (conflictReport.hasConflicts && !conflictReport.safeToProceed) {
      return {
        success: false,
        status: 'conflict',
        manager,
        action,
        packageName,
        conflictReport,
        logs: conflictReport.conflicts.map((c) => `[Conflict] ${c.detail}`),
        error: conflictReport.conflicts[0]?.detail || 'Dependency conflict detected.',
      };
    }
  }

  const avail = await detectAvailablePackageManagers();
  let bin: string = manager;
  let baseArgs: string[] = [];

  if (manager === 'pnpm' && !avail.pnpm) {
    return {
      success: false,
      status: 'tool_unavailable',
      manager,
      action,
      packageName,
      logs: ['[Tooling] pnpm binary is not installed in the container environment.'],
      error: 'Package manager "pnpm" is unavailable on this host.',
    };
  }
  if ((manager === 'pip' || manager === 'pip3') && !avail.pip) {
    return {
      success: false,
      status: 'tool_unavailable',
      manager,
      action,
      packageName,
      logs: ['[Tooling] pip / pip3 is not installed in the container environment.'],
      error: 'Python package manager (pip/pip3) is unavailable on this host.',
    };
  }
  if (manager === 'npm' && !avail.npm) {
    return {
      success: false,
      status: 'tool_unavailable',
      manager,
      action,
      packageName,
      logs: ['[Tooling] npm binary is not installed in the container environment.'],
      error: 'Package manager "npm" is unavailable on this host.',
    };
  }

  const wsRoot = getWorkspaceRootForUser(uid, workspaceId);

  if (manager === 'npm') {
    const pkgPath = path.join(wsRoot, 'package.json');
    if (!fs.existsSync(pkgPath) && action !== 'remove') {
      fs.writeFileSync(
        pkgPath,
        JSON.stringify({ name: `infra-ws-${workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_')}`, private: true, version: '1.0.0' }, null, 2),
        'utf-8'
      );
    }
    const scriptFlag = allowScripts ? [] : ['--ignore-scripts'];
    if (action === 'install') baseArgs = ['install', '--no-audit', '--no-fund', ...scriptFlag, packageName.trim()];
    else if (action === 'update') baseArgs = ['update', '--no-audit', '--no-fund', ...scriptFlag, parsed.baseName];
    else baseArgs = ['uninstall', ...scriptFlag, parsed.baseName];
  } else if (manager === 'pnpm') {
    const pkgPath = path.join(wsRoot, 'package.json');
    if (!fs.existsSync(pkgPath) && action !== 'remove') {
      fs.writeFileSync(
        pkgPath,
        JSON.stringify({ name: `infra-ws-${workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_')}`, private: true, version: '1.0.0' }, null, 2),
        'utf-8'
      );
    }
    const scriptFlag = allowScripts ? [] : ['--ignore-scripts'];
    if (action === 'install') baseArgs = ['add', ...scriptFlag, packageName.trim()];
    else if (action === 'update') baseArgs = ['update', ...scriptFlag, parsed.baseName];
    else baseArgs = ['remove', ...scriptFlag, parsed.baseName];
  } else {
    const targetDir = path.join(wsRoot, '.py_packages');
    if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
    if (avail.pythonPipModule) {
      bin = 'python3';
      baseArgs = ['-m', 'pip'];
    } else {
      bin = (await checkBinaryAvailable('pip3')) ? 'pip3' : 'pip';
      baseArgs = [];
    }
    if (action === 'install') baseArgs.push('install', '--target', targetDir, packageName.trim());
    else if (action === 'update') baseArgs.push('install', '--upgrade', '--target', targetDir, parsed.baseName);
    else baseArgs.push('uninstall', '-y', parsed.baseName);
  }

  logs.push(`[Sandbox] Running ${bin} ${baseArgs.join(' ')} inside isolated workspace (${workspaceId})...`);

  try {
    const { stdout, stderr } = await execFileAsync(bin, baseArgs, {
      cwd: wsRoot,
      timeout: 60_000,
      maxBuffer: 2 * 1024 * 1024,
      env: buildSanitizedChildEnv(),
    });
    if (stdout) logs.push(stdout.trim().slice(0, 1200));
    if (stderr) logs.push(stderr.trim().slice(0, 800));

    if (manager === 'pip' || manager === 'pip3') {
      if (action === 'remove') removePythonRequirement(wsRoot, parsed.baseName);
      else recordPythonRequirement(wsRoot, parsed.baseName, parsed.versionConstraint);
    }

    const verification = await verifyPackageInstallation(uid, workspaceId, packageName, manager);
    const version = verification.version || parsed.versionConstraint || (action === 'remove' ? undefined : 'installed');

    // Update packages.json manifest consistently
    const manifestPath = path.join(wsRoot, 'packages.json');
    const existing = listWorkspacePackages(uid, workspaceId).filter((p) => p.name !== parsed.baseName && p.name !== packageName.trim());
    if (action !== 'remove') {
      existing.unshift({
        name: parsed.baseName,
        version: version || 'installed',
        manager: manager === 'pip' || manager === 'pip3' ? 'pip' : 'npm',
        installedAt: new Date().toISOString(),
        workspaceId,
      });
    }
    fs.writeFileSync(manifestPath, JSON.stringify(existing.slice(0, 100), null, 2), 'utf-8');

    void infraEventBus
      .publish({
        domain: 'workspace.package',
        eventType: `workspace.package.${action}`,
        uid,
        workspaceId,
        payload: { manager, packageName: parsed.baseName, version, lockfileSynced: verification.lockfileSynced },
      })
      .catch(() => {});

    return {
      success: true,
      status: 'completed',
      manager,
      action,
      packageName: parsed.baseName,
      version,
      verifiedInstalled: action === 'remove' ? !verification.verified : verification.verified,
      logs,
    };
  } catch (err: any) {
    const errText = String(err?.stderr || err?.message || `Failed to ${action} ${packageName}`);
    logs.push(`[Error] ${errText}`);
    return {
      success: false,
      status: 'failed',
      manager,
      action,
      packageName: parsed.baseName,
      logs,
      error: errText,
    };
  }
}
