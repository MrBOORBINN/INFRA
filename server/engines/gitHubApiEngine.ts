import { getUserIntegrationAccessToken } from '../integrationsHub';
import { redactSecrets } from '../safetyEngine';
import { classifyRuntimeError, parseMultiLanguageStackTrace } from './debuggerEngine';

export interface GitHubAuthContext {
  token: string | null;
  source: 'user_oauth' | 'server_env' | 'none';
  readOnly: boolean;
}

export interface GitHubFileCommitInput {
  path: string;
  content: string;
}

function getGitHubApiBase(): string {
  const override = process.env.INFRA_GITHUB_API_BASE?.trim();
  if (override) {
    try {
      const u = new URL(override);
      if (
        u.origin === 'https://api.github.com' ||
        (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost'))
      ) {
        return override.replace(/\/+$/, '');
      }
    } catch {}
  }
  return 'https://api.github.com';
}

export function resolveGitHubAuthContext(uid?: string): GitHubAuthContext {
  if (uid) {
    const userToken = getUserIntegrationAccessToken(uid, 'github');
    if (userToken?.accessToken) {
      return {
        token: userToken.accessToken,
        source: 'user_oauth',
        readOnly: userToken.readOnly,
      };
    }
  }
  const envToken = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
  if (envToken && !/^(your_|placeholder|changeme)/i.test(envToken) && !/^INFRA@/i.test(envToken)) {
    return {
      token: envToken,
      source: 'server_env',
      readOnly: false,
    };
  }
  return { token: null, source: 'none', readOnly: true };
}

export function parseGitHubRepoSlug(input: string): { owner: string; repo: string } {
  const clean = (input || '').trim();
  const urlMatch = /^https?:\/\/github\.com\/([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i.exec(clean);
  if (urlMatch) {
    return { owner: urlMatch[1], repo: urlMatch[2] };
  }
  const slugMatch = /^([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+)$/.exec(clean);
  if (slugMatch) {
    return { owner: slugMatch[1], repo: slugMatch[2] };
  }
  throw new Error('Invalid GitHub repository reference. Provide "owner/repo" or "https://github.com/owner/repo".');
}

function assertSafeRepoRelativePath(rawPath: string): string {
  const clean = (rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!clean || clean.includes('..') || clean.includes('\0') || clean.startsWith('.git/')) {
    throw new Error(`Invalid repository file path "${rawPath}".`);
  }
  return clean;
}

function assertSafeBranchName(branch: string): string {
  const clean = (branch || '').trim();
  if (!clean || !/^[a-zA-Z0-9/_.-]{1,120}$/.test(clean) || clean.includes('..') || clean.startsWith('-')) {
    throw new Error(`Invalid branch name "${branch}".`);
  }
  return clean;
}

async function githubRequest<T = any>(params: {
  uid?: string;
  endpointPath: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: any;
  requireWrite?: boolean;
  acceptRaw?: boolean;
  timeoutMs?: number;
}): Promise<{ ok: boolean; status: number; data: T | null; rawText?: string; error?: string; errorCode?: string }> {
  const auth = resolveGitHubAuthContext(params.uid);
  if (params.requireWrite) {
    if (!auth.token) {
      return {
        ok: false,
        status: 401,
        data: null,
        errorCode: 'GITHUB_AUTH_REQUIRED',
        error: 'GitHub authentication is required for write operations. Connect GitHub in Settings or configure GITHUB_TOKEN.',
      };
    }
    if (auth.readOnly && auth.source === 'user_oauth') {
      return {
        ok: false,
        status: 403,
        data: null,
        errorCode: 'GITHUB_READ_ONLY',
        error: 'Your GitHub integration is currently set to Read-Only in Settings. Disable Read-Only to commit or open PRs.',
      };
    }
  }

  const headers: Record<string, string> = {
    Accept: params.acceptRaw ? 'text/plain' : 'application/vnd.github+json',
    'User-Agent': 'INFRA-Engineering-Agent/2.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (auth.token) {
    headers.Authorization = `Bearer ${auth.token}`;
  }
  if (params.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const base = getGitHubApiBase();
  const url = `${base}${params.endpointPath.startsWith('/') ? '' : '/'}${params.endpointPath}`;

  try {
    const res = await fetch(url, {
      method: params.method || 'GET',
      headers,
      body: params.body !== undefined ? JSON.stringify(params.body) : undefined,
      signal: AbortSignal.timeout(params.timeoutMs ?? 9000),
    });

    if (params.acceptRaw) {
      const text = await res.text();
      if (!res.ok) {
        return {
          ok: false,
          status: res.status,
          data: null,
          rawText: text,
          error: `GitHub API HTTP ${res.status}: ${text.slice(0, 240)}`,
        };
      }
      return { ok: true, status: res.status, data: null, rawText: text };
    }

    const data: any = await res.json().catch(() => null);
    if (!res.ok) {
      const ghMsg = data?.message || res.statusText || 'GitHub request failed';
      return {
        ok: false,
        status: res.status,
        data,
        error: `GitHub API (${res.status}): ${redactSecrets(String(ghMsg))}`,
        errorCode: res.status === 401 ? 'GITHUB_UNAUTHORIZED' : res.status === 403 ? 'GITHUB_FORBIDDEN' : 'GITHUB_API_ERROR',
      };
    }
    return { ok: true, status: res.status, data };
  } catch (err: any) {
    return {
      ok: false,
      status: 504,
      data: null,
      errorCode: 'GITHUB_NETWORK_ERROR',
      error: `GitHub API request failed: ${redactSecrets(String(err?.message || 'network timeout'))}`,
    };
  }
}

export async function inspectGitHubRepository(params: {
  uid?: string;
  repo: string;
  ref?: string;
}): Promise<{
  ok: boolean;
  error?: string;
  status?: number;
  repo?: {
    fullName: string;
    description: string;
    private: boolean;
    stars: number;
    forks: number;
    defaultBranch: string;
    language: string;
    languages: string[];
    frameworks: string[];
    files: string[];
    treeSample: Array<{ path: string; type: 'blob' | 'tree'; size?: number }>;
    authenticated: boolean;
  };
}> {
  const { owner, repo } = parseGitHubRepoSlug(params.repo);
  const auth = resolveGitHubAuthContext(params.uid);

  const metaRes = await githubRequest<any>({
    uid: params.uid,
    endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
  });
  if (!metaRes.ok || !metaRes.data) {
    return { ok: false, status: metaRes.status, error: metaRes.error || 'Repository not found or inaccessible.' };
  }
  const meta = metaRes.data;
  const targetRef = params.ref ? assertSafeBranchName(params.ref) : String(meta.default_branch || 'main');

  const [treeRes, langsRes] = await Promise.all([
    githubRequest<any>({
      uid: params.uid,
      endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(targetRef)}?recursive=1`,
    }),
    githubRequest<Record<string, number>>({
      uid: params.uid,
      endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/languages`,
    }),
  ]);

  let treeItems: Array<{ path: string; type: 'blob' | 'tree'; size?: number }> = [];
  if (treeRes.ok && Array.isArray(treeRes.data?.tree)) {
    treeItems = treeRes.data.tree
      .slice(0, 200)
      .map((item: any) => ({
        path: String(item.path || ''),
        type: item.type === 'tree' ? 'tree' : 'blob',
        size: typeof item.size === 'number' ? item.size : undefined,
      }));
  } else {
    const contentsRes = await githubRequest<any[]>({
      uid: params.uid,
      endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents?ref=${encodeURIComponent(targetRef)}`,
    });
    if (contentsRes.ok && Array.isArray(contentsRes.data)) {
      treeItems = contentsRes.data.map((f: any) => ({
        path: String(f.path || f.name || ''),
        type: f.type === 'dir' ? 'tree' : 'blob',
        size: typeof f.size === 'number' ? f.size : undefined,
      }));
    }
  }

  const allPaths = treeItems.map((t) => t.path);
  const topLevel = allPaths.filter((p) => !p.includes('/')).slice(0, 40);
  const frameworks = new Set<string>();

  if (allPaths.some((p) => p.endsWith('project.godot'))) frameworks.add('Godot 4');
  if (allPaths.some((p) => p.endsWith('package.json'))) frameworks.add('Node.js');
  if (allPaths.some((p) => /(?:^|\/)(?:requirements\.txt|pyproject\.toml)$/.test(p))) frameworks.add('Python');
  if (allPaths.some((p) => p.endsWith('Cargo.toml'))) frameworks.add('Rust');
  if (allPaths.some((p) => p.endsWith('go.mod'))) frameworks.add('Go');
  if (allPaths.some((p) => p.endsWith('.csproj') || p.endsWith('.sln'))) frameworks.add('C# / .NET');
  if (allPaths.some((p) => p.endsWith('pom.xml') || p.endsWith('build.gradle'))) frameworks.add('Java');

  const languages = langsRes.ok && langsRes.data ? Object.keys(langsRes.data) : meta.language ? [meta.language] : [];

  return {
    ok: true,
    repo: {
      fullName: meta.full_name || `${owner}/${repo}`,
      description: meta.description || 'No description provided.',
      private: Boolean(meta.private),
      stars: Number(meta.stargazers_count || 0),
      forks: Number(meta.forks_count || 0),
      defaultBranch: String(meta.default_branch || 'main'),
      language: meta.language || languages[0] || 'Multi-language',
      languages,
      frameworks: Array.from(frameworks),
      files: topLevel.length > 0 ? topLevel : allPaths.slice(0, 30),
      treeSample: treeItems,
      authenticated: Boolean(auth.token),
    },
  };
}

export async function listGitHubBranches(params: { uid?: string; repo: string }): Promise<{
  ok: boolean;
  branches: Array<{ name: string; sha: string; protected: boolean }>;
  error?: string;
}> {
  const { owner, repo } = parseGitHubRepoSlug(params.repo);
  const res = await githubRequest<any[]>({
    uid: params.uid,
    endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=50`,
  });
  if (!res.ok || !Array.isArray(res.data)) {
    return { ok: false, branches: [], error: res.error || 'Unable to list branches.' };
  }
  return {
    ok: true,
    branches: res.data.map((b: any) => ({
      name: String(b.name || ''),
      sha: String(b.commit?.sha || ''),
      protected: Boolean(b.protected),
    })),
  };
}

export async function readGitHubFile(params: {
  uid?: string;
  repo: string;
  filePath: string;
  ref?: string;
}): Promise<{ ok: boolean; path: string; sha?: string; size?: number; content?: string; error?: string }> {
  const { owner, repo } = parseGitHubRepoSlug(params.repo);
  const cleanPath = assertSafeRepoRelativePath(params.filePath);
  const encodedPath = cleanPath.split('/').map(encodeURIComponent).join('/');
  const query = params.ref ? `?ref=${encodeURIComponent(assertSafeBranchName(params.ref))}` : '';

  const res = await githubRequest<any>({
    uid: params.uid,
    endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}${query}`,
  });
  if (!res.ok || !res.data) {
    return { ok: false, path: cleanPath, error: res.error || 'File not found.' };
  }
  if (Array.isArray(res.data)) {
    return { ok: false, path: cleanPath, error: 'Target path is a directory, not a file.' };
  }
  const encoding = String(res.data.encoding || 'base64');
  const rawContent = String(res.data.content || '');
  const content =
    encoding === 'base64' ? Buffer.from(rawContent.replace(/\s+/g, ''), 'base64').toString('utf-8') : rawContent;

  return {
    ok: true,
    path: String(res.data.path || cleanPath),
    sha: String(res.data.sha || ''),
    size: Number(res.data.size || Buffer.byteLength(content, 'utf-8')),
    content,
  };
}

export async function searchGitHubCode(params: {
  uid?: string;
  repo: string;
  query: string;
  limit?: number;
}): Promise<{
  ok: boolean;
  items: Array<{ path: string; name: string; htmlUrl: string }>;
  error?: string;
}> {
  const { owner, repo } = parseGitHubRepoSlug(params.repo);
  const cleanQuery = (params.query || '').trim().slice(0, 200);
  if (!cleanQuery) {
    return { ok: false, items: [], error: 'Search query is required.' };
  }
  const perPage = Math.min(20, Math.max(1, params.limit ?? 10));
  const fullQ = `${cleanQuery} repo:${owner}/${repo}`;
  const res = await githubRequest<any>({
    uid: params.uid,
    endpointPath: `/search/code?q=${encodeURIComponent(fullQ)}&per_page=${perPage}`,
  });
  if (!res.ok || !res.data) {
    return { ok: false, items: [], error: res.error || 'GitHub code search failed.' };
  }
  const items = Array.isArray(res.data.items)
    ? res.data.items.map((it: any) => ({
        path: String(it.path || ''),
        name: String(it.name || ''),
        htmlUrl: String(it.html_url || ''),
      }))
    : [];
  return { ok: true, items };
}

export async function createGitHubBranch(params: {
  uid?: string;
  repo: string;
  newBranch: string;
  fromBranch?: string;
}): Promise<{ ok: boolean; branch: string; baseSha?: string; error?: string; errorCode?: string }> {
  const { owner, repo } = parseGitHubRepoSlug(params.repo);
  const newBranch = assertSafeBranchName(params.newBranch);

  let baseBranch = params.fromBranch ? assertSafeBranchName(params.fromBranch) : '';
  if (!baseBranch) {
    const repoMeta = await githubRequest<any>({
      uid: params.uid,
      endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    });
    if (!repoMeta.ok || !repoMeta.data) {
      return { ok: false, branch: newBranch, error: repoMeta.error, errorCode: repoMeta.errorCode };
    }
    baseBranch = String(repoMeta.data.default_branch || 'main');
  }

  const refRes = await githubRequest<any>({
    uid: params.uid,
    endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${baseBranch.split('/').map(encodeURIComponent).join('/')}`,
  });
  const baseSha = refRes.data?.object?.sha;
  if (!refRes.ok || !baseSha) {
    return { ok: false, branch: newBranch, error: refRes.error || `Base branch "${baseBranch}" not found.`, errorCode: refRes.errorCode };
  }

  const createRes = await githubRequest<any>({
    uid: params.uid,
    endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
    method: 'POST',
    requireWrite: true,
    body: {
      ref: `refs/heads/${newBranch}`,
      sha: baseSha,
    },
  });
  if (!createRes.ok) {
    return { ok: false, branch: newBranch, error: createRes.error, errorCode: createRes.errorCode };
  }
  return { ok: true, branch: newBranch, baseSha };
}

export async function commitGitHubFiles(params: {
  uid?: string;
  repo: string;
  branch: string;
  message: string;
  files: GitHubFileCommitInput[];
}): Promise<{
  ok: boolean;
  commitSha?: string;
  branch: string;
  committedPaths: string[];
  error?: string;
  errorCode?: string;
}> {
  const { owner, repo } = parseGitHubRepoSlug(params.repo);
  const branch = assertSafeBranchName(params.branch);
  const commitMsg = (params.message || '').trim().slice(0, 500);
  if (!commitMsg) {
    return { ok: false, branch, committedPaths: [], error: 'Commit message is required.' };
  }
  if (!Array.isArray(params.files) || params.files.length === 0) {
    return { ok: false, branch, committedPaths: [], error: 'At least one file is required to commit.' };
  }
  if (params.files.length > 30) {
    return { ok: false, branch, committedPaths: [], error: 'Maximum 30 files per atomic commit.' };
  }

  const normalizedFiles = params.files.map((f) => ({
    path: assertSafeRepoRelativePath(f.path),
    content: typeof f.content === 'string' ? f.content : String(f.content ?? ''),
  }));

  const refPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`;
  const headRef = await githubRequest<any>({
    uid: params.uid,
    endpointPath: refPath,
    requireWrite: true,
  });
  if (!headRef.ok || !headRef.data?.object?.sha) {
    return { ok: false, branch, committedPaths: [], error: headRef.error || `Branch "${branch}" not found.`, errorCode: headRef.errorCode };
  }
  const headCommitSha = String(headRef.data.object.sha);

  const commitMeta = await githubRequest<any>({
    uid: params.uid,
    endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits/${headCommitSha}`,
    requireWrite: true,
  });
  if (!commitMeta.ok || !commitMeta.data?.tree?.sha) {
    return { ok: false, branch, committedPaths: [], error: commitMeta.error || 'Could not resolve base tree.' };
  }
  const baseTreeSha = String(commitMeta.data.tree.sha);

  const treeEntries: Array<{ path: string; mode: string; type: 'blob'; sha: string }> = [];
  for (const file of normalizedFiles) {
    const blobRes = await githubRequest<any>({
      uid: params.uid,
      endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/blobs`,
      method: 'POST',
      requireWrite: true,
      body: {
        content: file.content,
        encoding: 'utf-8',
      },
    });
    if (!blobRes.ok || !blobRes.data?.sha) {
      return { ok: false, branch, committedPaths: [], error: blobRes.error || `Failed creating blob for ${file.path}` };
    }
    treeEntries.push({
      path: file.path,
      mode: '100644',
      type: 'blob',
      sha: String(blobRes.data.sha),
    });
  }

  const newTreeRes = await githubRequest<any>({
    uid: params.uid,
    endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees`,
    method: 'POST',
    requireWrite: true,
    body: {
      base_tree: baseTreeSha,
      tree: treeEntries,
    },
  });
  if (!newTreeRes.ok || !newTreeRes.data?.sha) {
    return { ok: false, branch, committedPaths: [], error: newTreeRes.error || 'Failed creating Git tree.' };
  }

  const newCommitRes = await githubRequest<any>({
    uid: params.uid,
    endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/commits`,
    method: 'POST',
    requireWrite: true,
    body: {
      message: commitMsg,
      tree: String(newTreeRes.data.sha),
      parents: [headCommitSha],
    },
  });
  if (!newCommitRes.ok || !newCommitRes.data?.sha) {
    return { ok: false, branch, committedPaths: [], error: newCommitRes.error || 'Failed creating Git commit.' };
  }
  const newCommitSha = String(newCommitRes.data.sha);

  const updateRefRes = await githubRequest<any>({
    uid: params.uid,
    endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`,
    method: 'PATCH',
    requireWrite: true,
    body: { sha: newCommitSha, force: false },
  });
  if (!updateRefRes.ok) {
    return { ok: false, branch, committedPaths: [], error: updateRefRes.error || 'Failed updating branch head.' };
  }

  return {
    ok: true,
    commitSha: newCommitSha,
    branch,
    committedPaths: normalizedFiles.map((f) => f.path),
  };
}

export async function createGitHubPullRequest(params: {
  uid?: string;
  repo: string;
  title: string;
  body?: string;
  head: string;
  base: string;
  draft?: boolean;
}): Promise<{
  ok: boolean;
  number?: number;
  url?: string;
  error?: string;
  errorCode?: string;
}> {
  const { owner, repo } = parseGitHubRepoSlug(params.repo);
  const title = (params.title || '').trim().slice(0, 240);
  if (!title) {
    return { ok: false, error: 'Pull request title is required.' };
  }
  const head = assertSafeBranchName(params.head);
  const base = assertSafeBranchName(params.base);

  const res = await githubRequest<any>({
    uid: params.uid,
    endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
    method: 'POST',
    requireWrite: true,
    body: {
      title,
      body: (params.body || '').slice(0, 8000),
      head,
      base,
      draft: Boolean(params.draft),
    },
  });
  if (!res.ok || !res.data) {
    return { ok: false, error: res.error || 'Failed creating pull request.', errorCode: res.errorCode };
  }
  return {
    ok: true,
    number: Number(res.data.number),
    url: String(res.data.html_url || ''),
  };
}

export async function listGitHubWorkflowRuns(params: {
  uid?: string;
  repo: string;
  branch?: string;
  limit?: number;
}): Promise<{
  ok: boolean;
  runs: Array<{
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    branch: string;
    htmlUrl: string;
    createdAt: string;
  }>;
  error?: string;
}> {
  const { owner, repo } = parseGitHubRepoSlug(params.repo);
  const perPage = Math.min(25, Math.max(1, params.limit ?? 10));
  const query = new URLSearchParams({ per_page: String(perPage) });
  if (params.branch) query.set('branch', assertSafeBranchName(params.branch));

  const res = await githubRequest<any>({
    uid: params.uid,
    endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs?${query}`,
  });
  if (!res.ok || !res.data) {
    return { ok: false, runs: [], error: res.error || 'Failed fetching GitHub Actions runs.' };
  }
  const runs = Array.isArray(res.data.workflow_runs)
    ? res.data.workflow_runs.map((r: any) => ({
        id: Number(r.id),
        name: String(r.name || 'CI'),
        status: String(r.status || 'unknown'),
        conclusion: r.conclusion ?? null,
        branch: String(r.head_branch || ''),
        htmlUrl: String(r.html_url || ''),
        createdAt: String(r.created_at || ''),
      }))
    : [];
  return { ok: true, runs };
}

export async function inspectGitHubFailedRunLogs(params: {
  uid?: string;
  repo: string;
  runId: number | string;
}): Promise<{
  ok: boolean;
  runId: number;
  failedJobs: Array<{
    jobId: number;
    name: string;
    conclusion: string | null;
    failedSteps: string[];
    logExcerpt?: string;
    classification?: ReturnType<typeof classifyRuntimeError>;
    parsedTrace?: ReturnType<typeof parseMultiLanguageStackTrace>;
  }>;
  error?: string;
}> {
  const { owner, repo } = parseGitHubRepoSlug(params.repo);
  const runId = Number(params.runId);
  if (!Number.isFinite(runId) || runId <= 0) {
    return { ok: false, runId: 0, failedJobs: [], error: 'Valid numeric runId is required.' };
  }

  const jobsRes = await githubRequest<any>({
    uid: params.uid,
    endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${runId}/jobs?per_page=30`,
  });
  if (!jobsRes.ok || !jobsRes.data) {
    return { ok: false, runId, failedJobs: [], error: jobsRes.error || 'Failed loading workflow run jobs.' };
  }

  const allJobs: any[] = Array.isArray(jobsRes.data.jobs) ? jobsRes.data.jobs : [];
  const targetJobs = allJobs.filter((j) => j.conclusion === 'failure' || j.conclusion === 'timed_out' || j.conclusion === 'cancelled');
  const inspectList = (targetJobs.length > 0 ? targetJobs : allJobs).slice(0, 5);

  const failedJobs = [];
  for (const job of inspectList) {
    const failedSteps = Array.isArray(job.steps)
      ? job.steps.filter((s: any) => s.conclusion === 'failure').map((s: any) => String(s.name || 'step'))
      : [];

    const logRes = await githubRequest<any>({
      uid: params.uid,
      endpointPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/jobs/${job.id}/logs`,
      acceptRaw: true,
      timeoutMs: 9000,
    });
    const rawLog = redactSecrets(logRes.rawText || '');
    const excerpt = rawLog.length > 4000 ? rawLog.slice(-4000) : rawLog;

    failedJobs.push({
      jobId: Number(job.id),
      name: String(job.name || 'job'),
      conclusion: job.conclusion ?? null,
      failedSteps,
      logExcerpt: excerpt || undefined,
      classification: excerpt ? classifyRuntimeError(excerpt) : undefined,
      parsedTrace: excerpt ? parseMultiLanguageStackTrace(excerpt) : undefined,
    });
  }

  return {
    ok: true,
    runId,
    failedJobs,
  };
}
