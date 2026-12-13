import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let cachedWritableBase: string | null = null;

export function isServerlessRuntime(): boolean {
  return Boolean(
    process.env.NETLIFY ||
      process.env.NETLIFY_IMAGES_CDN_DOMAIN ||
      process.env.AWS_LAMBDA_FUNCTION_NAME ||
      process.env.AWS_EXECUTION_ENV ||
      process.env.LAMBDA_TASK_ROOT ||
      process.env.VERCEL ||
      process.env.VERCEL_ENV
  );
}

function canWriteDirectory(dirPath: string): boolean {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    const probeFile = path.join(dirPath, `.infra_probe_${process.pid}`);
    fs.writeFileSync(probeFile, '1', 'utf8');
    fs.unlinkSync(probeFile);
    return true;
  } catch {
    return false;
  }
}

export function getWritableRuntimeRoot(): string {
  if (cachedWritableBase) return cachedWritableBase;

  const explicit = process.env.INFRA_RUNTIME_DIR?.trim();
  if (explicit) {
    const resolvedExplicit = path.resolve(explicit);
    try {
      fs.mkdirSync(resolvedExplicit, { recursive: true });
      cachedWritableBase = resolvedExplicit;
      return cachedWritableBase;
    } catch {
      // Fall through to tmpdir if explicit path isn't writable
    }
  }

  if (!isServerlessRuntime()) {
    const cwdRoot = process.cwd();
    const candidateData = path.join(cwdRoot, 'data');
    if (canWriteDirectory(candidateData)) {
      cachedWritableBase = cwdRoot;
      return cachedWritableBase;
    }
  }

  const tmpBase = path.join(os.tmpdir(), 'infra-runtime');
  try {
    fs.mkdirSync(tmpBase, { recursive: true });
  } catch {
    // Even if tmpdir creation hits a race, path remains usable lazily
  }
  cachedWritableBase = tmpBase;
  return cachedWritableBase;
}

export function ensureDirSafe(dirPath: string): string {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
    return dirPath;
  } catch {
    const relHint = path.basename(dirPath) || 'runtime';
    const fallback = path.join(os.tmpdir(), 'infra-runtime', relHint);
    try {
      if (!fs.existsSync(fallback)) {
        fs.mkdirSync(fallback, { recursive: true });
      }
    } catch {
      // Ignore secondary failure on read-only fallback probes
    }
    return fallback;
  }
}

export function resolveDataDir(...subSegments: string[]): string {
  const base = getWritableRuntimeRoot();
  const target = path.join(base, 'data', ...subSegments);
  return ensureDirSafe(target);
}

export function resolveDataFile(...segments: string[]): string {
  if (segments.length === 0) {
    return resolveDataDir();
  }
  const dirSegments = segments.slice(0, -1);
  const fileName = segments[segments.length - 1];
  return path.join(resolveDataDir(...dirSegments), fileName);
}

export function resolveWorkspacesRoot(): string {
  const base = getWritableRuntimeRoot();
  const target = path.join(base, 'workspaces');
  return ensureDirSafe(target);
}

export function resetRuntimePathsCacheForTests(): void {
  cachedWritableBase = null;
}
