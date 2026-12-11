import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { infraEventBus } from '../core/eventBus';
import {
  CodeChunkEntity,
  EmbeddingRecordEntity,
  FileMetadataEntity,
  MemoryRecordEntity,
  MemoryVersionEntity,
  workspaceDb,
} from '../core/workspaceSchema';
import {
  detectWorkspaceProject,
  isPathIgnoredByRules,
  listWorkspaceFiles,
  loadWorkspaceIgnoreRules,
  resolveSafeWorkspacePath,
} from '../executionEngine';
import { redactSecrets } from '../safetyEngine';

const EMBEDDING_DIM = 64;

function normalizeVector(vec: number[]): { vector: number[]; norm: number } {
  let sumSq = 0;
  for (const v of vec) sumSq += v * v;
  const norm = Math.sqrt(sumSq) || 1;
  return {
    vector: vec.map((v) => Number((v / norm).toFixed(6))),
    norm,
  };
}

export function tokenizeCodeAndText(raw: string): string[] {
  return (raw || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 2 && t.length <= 48);
}

/**
 * Deterministic lightweight 64-d hashed random-projection + character bigram semantic embedding.
 * Requires zero external API round-trips and supports instant cosine similarity ranking.
 */
export function computeTextEmbedding(text: string): { vector: number[]; norm: number } {
  const vec = new Array<number>(EMBEDDING_DIM).fill(0);
  const tokens = tokenizeCodeAndText(text);
  for (const tok of tokens) {
    const h = crypto.createHash('sha256').update(tok).digest();
    const bucket1 = h[0] % EMBEDDING_DIM;
    const bucket2 = h[1] % EMBEDDING_DIM;
    const sign1 = (h[2] & 1) === 0 ? 1 : -1;
    const sign2 = (h[3] & 1) === 0 ? 1 : -1;
    vec[bucket1] += sign1 * 1.25;
    vec[bucket2] += sign2 * 0.75;
  }
  return normalizeVector(vec);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  for (let i = 0; i < len; i++) dot += a[i] * b[i];
  return Number(dot.toFixed(6));
}

function detectLanguage(relPath: string): string {
  const ext = path.extname(relPath).toLowerCase();
  const map: Record<string, string> = {
    '.ts': 'typescript',
    '.tsx': 'typescript',
    '.js': 'javascript',
    '.jsx': 'javascript',
    '.py': 'python',
    '.rs': 'rust',
    '.go': 'go',
    '.java': 'java',
    '.sql': 'sql',
    '.json': 'json',
    '.md': 'markdown',
    '.yml': 'yaml',
    '.yaml': 'yaml',
  };
  return map[ext] || 'text';
}

export function extractAstChunks(relPath: string, content: string): Array<{
  symbolName?: string;
  symbolKind: CodeChunkEntity['symbolKind'];
  startLine: number;
  endLine: number;
  content: string;
}> {
  const lang = detectLanguage(relPath);
  const lines = content.split(/\r?\n/);
  const chunks: Array<{
    symbolName?: string;
    symbolKind: CodeChunkEntity['symbolKind'];
    startLine: number;
    endLine: number;
    content: string;
  }> = [];

  if (lang === 'typescript' || lang === 'javascript') {
    try {
      const sourceFile = ts.createSourceFile(
        relPath,
        content,
        ts.ScriptTarget.Latest,
        true,
        relPath.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
      );
      const visit = (node: ts.Node) => {
        let kind: CodeChunkEntity['symbolKind'] | null = null;
        let symbolName: string | undefined;
        if (ts.isFunctionDeclaration(node) && node.name) {
          kind = 'function';
          symbolName = node.name.text;
        } else if (ts.isClassDeclaration(node) && node.name) {
          kind = 'class';
          symbolName = node.name.text;
        } else if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
          kind = 'interface';
          symbolName = node.name?.text;
        } else if (ts.isVariableStatement(node)) {
          const decl = node.declarationList.declarations[0];
          if (decl && ts.isIdentifier(decl.name) && decl.initializer && ts.isArrowFunction(decl.initializer)) {
            kind = 'function';
            symbolName = decl.name.text;
          }
        }
        if (kind) {
          const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
          const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
          const snippet = lines.slice(Math.max(0, start - 1), Math.min(lines.length, end)).join('\n');
          if (snippet.trim()) {
            chunks.push({
              symbolName,
              symbolKind: kind,
              startLine: start,
              endLine: end,
              content: redactSecrets(snippet).slice(0, 4000),
            });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    } catch {}
  } else if (lang === 'python' || lang === 'rust' || lang === 'go' || lang === 'java') {
    const defPattern =
      lang === 'python'
        ? /^\s*(?:async\s+)?(def|class)\s+([a-zA-Z_][a-zA-Z0-9_]*)/
        : lang === 'rust'
        ? /^\s*(?:pub\s+)?(?:async\s+)?(fn|struct|impl|enum)\s+([a-zA-Z_][a-zA-Z0-9_]*)/
        : lang === 'go'
        ? /^\s*(?:func|type)\s+(?:\([^)]+\)\s*)?([a-zA-Z_][a-zA-Z0-9_]*)/
        : /^\s*(?:public|private|protected)?\s*(?:class|interface|void|[A-Z]\w*)\s+([a-zA-Z_][a-zA-Z0-9_]*)/;

    for (let i = 0; i < lines.length; i++) {
      const m = defPattern.exec(lines[i]);
      if (m) {
        const endLine = Math.min(lines.length, i + 45);
        chunks.push({
          symbolName: m[m.length - 1],
          symbolKind: /class|struct|interface/i.test(lines[i]) ? 'class' : 'function',
          startLine: i + 1,
          endLine,
          content: redactSecrets(lines.slice(i, endLine).join('\n')).slice(0, 4000),
        });
      }
    }
  }

  if (chunks.length === 0) {
    // Fallback fixed-overlap block chunking
    const windowSize = 60;
    for (let i = 0; i < lines.length; i += 45) {
      const slice = lines.slice(i, Math.min(lines.length, i + windowSize)).join('\n');
      if (slice.trim()) {
        chunks.push({
          symbolName: path.basename(relPath),
          symbolKind: 'module',
          startLine: i + 1,
          endLine: Math.min(lines.length, i + windowSize),
          content: redactSecrets(slice).slice(0, 4000),
        });
      }
      if (chunks.length >= 25) break;
    }
  }
  return chunks.slice(0, 40);
}

export async function syncWorkspaceProjectIndex(params: {
  uid: string;
  workspaceId?: string;
  forceReindex?: boolean;
}): Promise<{
  filesScanned: number;
  filesIndexed: number;
  chunksStored: number;
  skippedIgnored: number;
}> {
  const workspaceId = params.workspaceId || 'default';
  const projInfo = await detectWorkspaceProject(params.uid, workspaceId);
  const { workspace } = workspaceDb.ensureProjectAndWorkspace(params.uid, workspaceId, projInfo.projectTypes);
  const ignoreRules = loadWorkspaceIgnoreRules(params.uid, workspaceId);
  const entries = listWorkspaceFiles(params.uid, workspaceId).filter((e) => !e.isDirectory);

  let filesIndexed = 0;
  let chunksStored = 0;
  let skippedIgnored = 0;
  let totalBytes = 0;

  for (const entry of entries) {
    if (isPathIgnoredByRules(entry.path, ignoreRules)) {
      skippedIgnored += 1;
      continue;
    }
    if (entry.size > 512 * 1024) continue;
    totalBytes += entry.size;

    const full = resolveSafeWorkspacePath(params.uid, workspaceId, entry.path);
    let raw = '';
    try {
      raw = fs.readFileSync(full, 'utf-8');
    } catch {
      continue;
    }
    if (raw.includes('\0')) continue; // skip binary blobs

    const sha256 = crypto.createHash('sha256').update(raw, 'utf-8').digest('hex');
    const fileId = `fmeta_${crypto
      .createHash('sha256')
      .update(`${params.uid}:${workspaceId}:${entry.path}`)
      .digest('hex')
      .slice(0, 20)}`;

    const prevMeta = workspaceDb.fileMetadata.get(fileId);
    if (!params.forceReindex && prevMeta && prevMeta.sha256 === sha256) {
      continue;
    }

    const now = new Date().toISOString();
    const meta: FileMetadataEntity = {
      id: fileId,
      uid: params.uid,
      workspaceId,
      relativePath: entry.path,
      sha256,
      sizeBytes: entry.size,
      language: detectLanguage(entry.path),
      lineCount: raw.split(/\r?\n/).length,
      lastModifiedAt: entry.modifiedAt,
      indexedAt: now,
    };
    workspaceDb.fileMetadata.set(fileId, meta);
    filesIndexed += 1;

    // Remove stale chunks & embeddings for this file
    for (const oldChunk of workspaceDb.listByWorkspace(workspaceDb.codeChunks, params.uid, workspaceId, 2000)) {
      if (oldChunk.fileId === fileId) {
        workspaceDb.codeChunks.delete(oldChunk.id);
        workspaceDb.embeddings.delete(`emb_${oldChunk.id}`);
      }
    }

    const astChunks = extractAstChunks(entry.path, raw);
    for (let idx = 0; idx < astChunks.length; idx++) {
      const c = astChunks[idx];
      const chunkHash = crypto.createHash('sha256').update(`${entry.path}:${c.startLine}:${c.content}`).digest('hex');
      const chunkId = `chk_${fileId}_${idx}_${chunkHash.slice(0, 8)}`;
      const chunkEntity: CodeChunkEntity = {
        id: chunkId,
        uid: params.uid,
        workspaceId,
        fileId,
        relativePath: entry.path,
        symbolName: c.symbolName,
        symbolKind: c.symbolKind,
        startLine: c.startLine,
        endLine: c.endLine,
        content: c.content,
        chunkHash,
        updatedAt: now,
      };
      workspaceDb.codeChunks.set(chunkId, chunkEntity);

      const { vector, norm } = computeTextEmbedding(`${entry.path} ${c.symbolName || ''} ${c.content}`);
      const embEntity: EmbeddingRecordEntity = {
        id: `emb_${chunkId}`,
        uid: params.uid,
        workspaceId,
        chunkId,
        dimensions: EMBEDDING_DIM,
        vector,
        norm,
        model: 'infra-hashproj-64d-v1',
        updatedAt: now,
      };
      workspaceDb.embeddings.set(embEntity.id, embEntity);
      chunksStored += 1;
    }
  }

  workspace.fileCount = entries.length - skippedIgnored;
  workspace.totalBytes = totalBytes;
  workspace.lastIndexedAt = new Date().toISOString();
  workspace.updatedAt = workspace.lastIndexedAt;
  workspaceDb.workspaces.set(workspace.id, workspace);

  await infraEventBus.publish({
    domain: 'memory.vault',
    eventType: 'memory.vault.indexed',
    uid: params.uid,
    workspaceId,
    payload: { filesScanned: entries.length, filesIndexed, chunksStored, skippedIgnored },
  });

  return { filesScanned: entries.length, filesIndexed, chunksStored, skippedIgnored };
}

export function upsertProjectMemoryRecord(params: {
  uid: string;
  workspaceId?: string;
  scope: MemoryRecordEntity['scope'];
  title: string;
  content: string;
  tags?: string[];
  relevanceBoost?: number;
  ttlDays?: number;
}): { record: MemoryRecordEntity; deduplicated: boolean } {
  const workspaceId = params.workspaceId || 'default';
  const { project } = workspaceDb.ensureProjectAndWorkspace(params.uid, workspaceId);
  const redactedContent = redactSecrets(params.content).trim().slice(0, 8000);
  const redactedTitle = redactSecrets(params.title).trim().slice(0, 160);
  const contentHash = crypto.createHash('sha256').update(`${params.scope}:${redactedContent.toLowerCase()}`).digest('hex');

  const existing = workspaceDb.listByWorkspace(workspaceDb.memoryRecords, params.uid, workspaceId, 1000);
  const duplicate = existing.find((m) => m.contentHash === contentHash);
  const now = new Date().toISOString();

  if (duplicate) {
    duplicate.updatedAt = now;
    duplicate.relevanceBoost = Math.min(5, (duplicate.relevanceBoost || 1) + 0.25);
    workspaceDb.memoryRecords.set(duplicate.id, duplicate);
    return { record: duplicate, deduplicated: true };
  }

  // Update if title+scope matches existing memory (creates version snapshot)
  const sameKey = existing.find((m) => m.scope === params.scope && m.title.toLowerCase() === redactedTitle.toLowerCase());
  if (sameKey) {
    const prevVersion: MemoryVersionEntity = {
      id: `mver_${sameKey.id}_v${sameKey.version}`,
      uid: params.uid,
      memoryId: sameKey.id,
      version: sameKey.version,
      contentHash: sameKey.contentHash,
      content: sameKey.content,
      savedAt: sameKey.updatedAt,
    };
    workspaceDb.memoryVersions.set(prevVersion.id, prevVersion);

    sameKey.content = redactedContent;
    sameKey.contentHash = contentHash;
    sameKey.version += 1;
    sameKey.tags = Array.isArray(params.tags) ? params.tags.slice(0, 12) : sameKey.tags;
    sameKey.updatedAt = now;
    workspaceDb.memoryRecords.set(sameKey.id, sameKey);
    return { record: sameKey, deduplicated: false };
  }

  const expiresAt = params.ttlDays
    ? new Date(Date.now() + Math.max(1, params.ttlDays) * 86_400_000).toISOString()
    : undefined;

  const created: MemoryRecordEntity = {
    id: `mem_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
    uid: params.uid,
    workspaceId,
    projectId: project.id,
    scope: params.scope,
    title: redactedTitle || 'Project Note',
    content: redactedContent,
    contentHash,
    tags: Array.isArray(params.tags) ? params.tags.slice(0, 12) : [],
    version: 1,
    relevanceBoost: params.relevanceBoost ?? 1,
    createdAt: now,
    updatedAt: now,
    expiresAt,
  };
  workspaceDb.memoryRecords.set(created.id, created);
  return { record: created, deduplicated: false };
}

export function retrieveSemanticProjectContext(params: {
  uid: string;
  workspaceId?: string;
  query: string;
  limit?: number;
}): {
  memories: Array<MemoryRecordEntity & { score: number }>;
  codeChunks: Array<CodeChunkEntity & { score: number }>;
} {
  const workspaceId = params.workspaceId || 'default';
  const limit = Math.min(25, Math.max(1, params.limit ?? 8));
  const queryVec = computeTextEmbedding(params.query).vector;
  const queryTerms = tokenizeCodeAndText(params.query);
  const nowMs = Date.now();

  const memoriesRaw = workspaceDb
    .listByWorkspace(workspaceDb.memoryRecords, params.uid, workspaceId, 500)
    .filter((m) => !m.expiresAt || new Date(m.expiresAt).getTime() > nowMs);

  const scoredMemories = memoriesRaw
    .map((m) => {
      const mVec = computeTextEmbedding(`${m.title} ${m.content} ${m.tags.join(' ')}`).vector;
      const cos = cosineSimilarity(queryVec, mVec);
      const lower = `${m.title} ${m.content}`.toLowerCase();
      const lexHits = queryTerms.filter((t) => lower.includes(t)).length;
      const score = Number((cos * 0.6 + Math.min(1, lexHits * 0.25) + (m.relevanceBoost || 1) * 0.1).toFixed(4));
      return { ...m, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  const chunksRaw = workspaceDb.listByWorkspace(workspaceDb.codeChunks, params.uid, workspaceId, 1500);
  const scoredChunks = chunksRaw
    .map((c) => {
      const emb = workspaceDb.embeddings.get(`emb_${c.id}`);
      const vec = emb?.vector || computeTextEmbedding(c.content).vector;
      const cos = cosineSimilarity(queryVec, vec);
      const symbolMatch =
        c.symbolName && queryTerms.some((t) => c.symbolName!.toLowerCase().includes(t)) ? 0.35 : 0;
      const pathMatch = queryTerms.some((t) => c.relativePath.toLowerCase().includes(t)) ? 0.2 : 0;
      const score = Number((cos * 0.65 + symbolMatch + pathMatch).toFixed(4));
      return { ...c, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return { memories: scoredMemories, codeChunks: scoredChunks };
}

export function pruneProjectMemory(params: {
  uid: string;
  workspaceId?: string;
  maxRecords?: number;
}): { prunedCount: number; remainingCount: number } {
  const workspaceId = params.workspaceId || 'default';
  const maxRecords = Math.max(10, params.maxRecords ?? 250);
  const all = workspaceDb.listByWorkspace(workspaceDb.memoryRecords, params.uid, workspaceId, 2000);
  const nowMs = Date.now();
  let prunedCount = 0;

  const active: MemoryRecordEntity[] = [];
  for (const m of all) {
    if (m.expiresAt && new Date(m.expiresAt).getTime() <= nowMs) {
      workspaceDb.memoryRecords.delete(m.id);
      prunedCount += 1;
    } else {
      active.push(m);
    }
  }

  if (active.length > maxRecords) {
    active.sort((a, b) => {
      const aScore = new Date(a.updatedAt).getTime() + (a.relevanceBoost || 1) * 86_400_000;
      const bScore = new Date(b.updatedAt).getTime() + (b.relevanceBoost || 1) * 86_400_000;
      return bScore - aScore;
    });
    for (const excess of active.slice(maxRecords)) {
      workspaceDb.memoryRecords.delete(excess.id);
      prunedCount += 1;
    }
  }

  return {
    prunedCount,
    remainingCount: Math.min(active.length, maxRecords),
  };
}

// Keep memory vault incrementally updated on file edits (debounced per workspace to batch rapid saves cleanly)
const pendingVaultSyncTimers = new Map<string, ReturnType<typeof setTimeout>>();
infraEventBus.subscribe('workspace.file.*', 'memory-vault-incremental-sync', (evt) => {
  if (!evt.uid || !evt.workspaceId) return;
  const key = `${evt.uid}:${evt.workspaceId}`;
  const existingTimer = pendingVaultSyncTimers.get(key);
  if (existingTimer) clearTimeout(existingTimer);
  const timer = setTimeout(() => {
    pendingVaultSyncTimers.delete(key);
    void syncWorkspaceProjectIndex({ uid: evt.uid, workspaceId: evt.workspaceId }).catch(() => {});
  }, 50);
  if (typeof timer.unref === 'function') timer.unref();
  pendingVaultSyncTimers.set(key, timer);
});
