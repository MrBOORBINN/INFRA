import crypto from 'node:crypto';

export interface HistoryTurnLike {
  role: 'user' | 'assistant' | 'model' | string;
  content: string;
}

export interface MemorySnippetLike {
  id?: string;
  title?: string;
  content: string;
  relevanceBoost?: number;
  tags?: string[];
}

export interface ContextOptimizationStats {
  originalEstimatedTokens: number;
  optimizedEstimatedTokens: number;
  tokensSaved: number;
  summarizedTurnsCount: number;
  keptRecentTurnsCount: number;
  selectedMemoriesCount: number;
}

export interface OptimizedContextResult {
  optimizedHistory: Array<{ role: 'user' | 'assistant'; content: string }>;
  summaryPrefix: string;
  selectedMemories: MemorySnippetLike[];
  compressedExtraSections: string[];
  stats: ContextOptimizationStats;
}

interface ReadOnlyCacheEntry {
  uid: string;
  key: string;
  reply: string;
  provider?: string;
  model?: string;
  createdAt: number;
  expiresAt: number;
  hits: number;
}

const READ_ONLY_CACHE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 250;
const readOnlyCache = new Map<string, ReadOnlyCacheEntry>();

let cumulativeTokensSaved = 0;
let totalOptimizationsRun = 0;
let cacheHitsTotal = 0;

/**
 * Deterministic token estimator calibrated for mixed prose/code payloads.
 * Code tends to tokenize at ~3.2 chars/token; natural prose at ~4.0 chars/token.
 */
export function estimateTokenCount(text: string): number {
  if (!text) return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  const codeIndicators = (trimmed.match(/[{}();=><[\]/\\]/g) || []).length;
  const density = codeIndicators / Math.max(1, trimmed.length);
  const charsPerToken = density > 0.06 ? 3.2 : 3.9;
  return Math.max(1, Math.ceil(trimmed.length / charsPerToken));
}

function tokenizeKeywords(text: string): Set<string> {
  const tokens = (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  return new Set(tokens);
}

function computeKeywordOverlap(queryKeywords: Set<string>, targetText: string): number {
  if (queryKeywords.size === 0 || !targetText) return 0;
  const targetTokens = tokenizeKeywords(targetText);
  let matches = 0;
  for (const kw of queryKeywords) {
    if (targetTokens.has(kw)) matches += 1;
  }
  return matches / Math.max(1, Math.min(queryKeywords.size, 8));
}

/**
 * Compresses verbose tool results while retaining essential paths, error lines,
 * identifiers, URLs, numeric metrics, and structural JSON keys.
 */
export function compressToolOutput(
  toolName: string,
  rawText: string,
  maxChars: number = 3200
): { compressed: string; originalTokens: number; optimizedTokens: number; savedTokens: number } {
  const original = String(rawText || '').trim();
  const originalTokens = estimateTokenCount(original);
  if (!original || original.length <= maxChars) {
    return {
      compressed: original,
      originalTokens,
      optimizedTokens: originalTokens,
      savedTokens: 0,
    };
  }

  const lines = original.split(/\r?\n/);
  const highSignalLines: string[] = [];
  const secondaryLines: string[] = [];
  const seenNormalized = new Set<string>();

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    const compact = line.trim();
    if (!compact) continue;
    const dedupKey = compact.toLowerCase().slice(0, 120);
    if (seenNormalized.has(dedupKey)) continue;
    seenNormalized.add(dedupKey);

    const isSignal =
      /(?:error|warn|fail|passed|exception|stack|at\s+|file:|path:|https?:\/\/|^\s*#{1,4}\s|\b\d+(?:ms|%|kb|mb|bytes|tokens)\b|"[a-zA-Z0-9_-]+"\s*:)/i.test(
        compact
      );
    if (isSignal) {
      highSignalLines.push(compact.slice(0, 320));
    } else {
      secondaryLines.push(compact.slice(0, 240));
    }
  }

  const head = highSignalLines.slice(0, 35);
  let assembled = `[COMPRESSED TOOL OUTPUT: ${toolName}]\n${head.join('\n')}`;
  for (const extra of secondaryLines) {
    if (assembled.length + extra.length + 2 > maxChars - 80) break;
    assembled += `\n${extra}`;
  }
  if (assembled.length < maxChars - 120 && highSignalLines.length > head.length) {
    for (const extra of highSignalLines.slice(head.length)) {
      if (assembled.length + extra.length + 2 > maxChars - 60) break;
      assembled += `\n${extra}`;
    }
  }

  const omittedCount = Math.max(0, lines.length - (head.length + secondaryLines.length));
  if (assembled.length >= maxChars - 120 || omittedCount > 0) {
    assembled = assembled.slice(0, maxChars - 70) + `\n... [trimmed ${Math.max(1, original.length - assembled.length)} chars]`;
  }

  const optimizedTokens = estimateTokenCount(assembled);
  const savedTokens = Math.max(0, originalTokens - optimizedTokens);
  cumulativeTokensSaved += savedTokens;
  return {
    compressed: assembled,
    originalTokens,
    optimizedTokens,
    savedTokens,
  };
}

/**
 * Summarizes dropped older conversation turns deterministically (zero LLM overhead),
 * preserving user goals, technical identifiers, decisions, and code references.
 */
function buildExtractiveHistorySummary(droppedTurns: HistoryTurnLike[], maxSummaryChars = 1400): string {
  if (!droppedTurns || droppedTurns.length === 0) return '';
  const bullets: string[] = [];
  for (const turn of droppedTurns.slice(-16)) {
    const roleLabel = turn.role === 'user' ? 'User' : 'INFRA';
    const clean = String(turn.content || '')
      .replace(/```[\s\S]*?```/g, '[code block]')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) continue;
    bullets.push(`- ${roleLabel}: ${clean.slice(0, 150)}${clean.length > 150 ? '…' : ''}`);
  }
  if (bullets.length === 0) return '';
  let body = `[EARLIER CONVERSATION SUMMARY (${droppedTurns.length} turns condensed)]\n${bullets.join('\n')}`;
  if (body.length > maxSummaryChars) {
    body = body.slice(0, maxSummaryChars - 16) + '\n… [condensed]';
  }
  return body;
}

export function optimizeConversationContext(params: {
  message: string;
  history: HistoryTurnLike[];
  memories?: MemorySnippetLike[];
  extraSections?: string[];
  maxRecentTurns?: number;
  maxHistoryTokens?: number;
  maxMemoryItems?: number;
  maxSectionChars?: number;
}): OptimizedContextResult {
  const maxRecentTurns = Math.max(2, Math.min(20, params.maxRecentTurns ?? 8));
  const maxHistoryTokens = Math.max(600, params.maxHistoryTokens ?? 6000);
  const maxMemoryItems = Math.max(0, Math.min(12, params.maxMemoryItems ?? 5));
  const maxSectionChars = Math.max(400, params.maxSectionChars ?? 3600);

  const normalizedHistory: Array<{ role: 'user' | 'assistant'; content: string }> = (params.history || [])
    .filter((h) => h && typeof h.content === 'string' && h.content.trim().length > 0)
    .map((h) => ({
      role: h.role === 'user' ? 'user' : 'assistant',
      content: h.content.trim(),
    }));

  const rawHistoryTokens = normalizedHistory.reduce((acc, h) => acc + estimateTokenCount(h.content), 0);
  const rawMemoryTokens = (params.memories || []).reduce((acc, m) => acc + estimateTokenCount(m.content), 0);
  const rawSectionTokens = (params.extraSections || []).reduce((acc, s) => acc + estimateTokenCount(s), 0);
  const originalEstimatedTokens = estimateTokenCount(params.message) + rawHistoryTokens + rawMemoryTokens + rawSectionTokens;

  // Keep recent window within both turn cap and token budget
  const recentCandidate = normalizedHistory.slice(-maxRecentTurns);
  const droppedCandidate = normalizedHistory.slice(0, Math.max(0, normalizedHistory.length - recentCandidate.length));

  const keptReverse: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  let accumulatedTokens = 0;
  const overflowFromRecent: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  for (let i = recentCandidate.length - 1; i >= 0; i--) {
    const turn = recentCandidate[i];
    const trimmedTurnContent =
      turn.content.length > 3500 ? `${turn.content.slice(0, 3450)}… [trimmed]` : turn.content;
    const tok = estimateTokenCount(trimmedTurnContent);
    if (keptReverse.length >= 2 && accumulatedTokens + tok > maxHistoryTokens) {
      overflowFromRecent.unshift(turn);
      continue;
    }
    keptReverse.push({ role: turn.role, content: trimmedTurnContent });
    accumulatedTokens += tok;
  }

  const optimizedHistory = keptReverse.reverse();
  const allDropped = [...droppedCandidate, ...overflowFromRecent];
  const summaryPrefix = buildExtractiveHistorySummary(allDropped);

  // Relevance-rank memories against active user prompt so irrelevant chunks don't bloat tokens
  const queryKeywords = tokenizeKeywords(`${params.message} ${optimizedHistory.slice(-2).map((m) => m.content).join(' ')}`);
  const rankedMemories = (params.memories || [])
    .map((mem) => {
      const overlap = computeKeywordOverlap(queryKeywords, `${mem.title || ''} ${mem.content} ${(mem.tags || []).join(' ')}`);
      const boost = typeof mem.relevanceBoost === 'number' ? mem.relevanceBoost : 0;
      return { mem, score: overlap * 10 + boost };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, maxMemoryItems)
    .map((x) => ({
      ...x.mem,
      content: x.mem.content.length > 600 ? `${x.mem.content.slice(0, 580)}…` : x.mem.content,
    }));

  const compressedExtraSections = (params.extraSections || [])
    .filter((s) => typeof s === 'string' && s.trim().length > 0)
    .map((sec) => {
      if (sec.length <= maxSectionChars) return sec;
      return compressToolOutput('context_section', sec, maxSectionChars).compressed;
    });

  const optimizedTokens =
    estimateTokenCount(params.message) +
    estimateTokenCount(summaryPrefix) +
    optimizedHistory.reduce((acc, h) => acc + estimateTokenCount(h.content), 0) +
    rankedMemories.reduce((acc, m) => acc + estimateTokenCount(m.content), 0) +
    compressedExtraSections.reduce((acc, s) => acc + estimateTokenCount(s), 0);

  const tokensSaved = Math.max(0, originalEstimatedTokens - optimizedTokens);
  cumulativeTokensSaved += tokensSaved;
  totalOptimizationsRun += 1;

  return {
    optimizedHistory,
    summaryPrefix,
    selectedMemories: rankedMemories,
    compressedExtraSections,
    stats: {
      originalEstimatedTokens,
      optimizedEstimatedTokens: optimizedTokens,
      tokensSaved,
      summarizedTurnsCount: allDropped.length,
      keptRecentTurnsCount: optimizedHistory.length,
      selectedMemoriesCount: rankedMemories.length,
    },
  };
}

export function buildReadOnlyResponseCacheKey(params: {
  uid: string;
  prompt: string;
  modelTier: string;
  botId?: string;
}): string {
  const normalized = `${params.uid}|${params.modelTier}|${params.botId || 'default'}|${params.prompt.trim().toLowerCase().replace(/\s+/g, ' ')}`;
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

/**
 * Only caches strictly read-only, deterministic-eligible single-turn queries scoped by UID.
 */
export function getCachedReadOnlyResponse(uid: string, key: string): ReadOnlyCacheEntry | null {
  const entry = readOnlyCache.get(key);
  if (!entry) return null;
  if (entry.uid !== uid) return null;
  if (Date.now() > entry.expiresAt) {
    readOnlyCache.delete(key);
    return null;
  }
  entry.hits += 1;
  cacheHitsTotal += 1;
  return entry;
}

export function setCachedReadOnlyResponse(params: {
  uid: string;
  key: string;
  reply: string;
  provider?: string;
  model?: string;
  ttlMs?: number;
}): void {
  if (!params.reply || params.reply.length < 4 || params.reply.length > 24_000) return;
  const now = Date.now();
  const ttlMs = Math.max(2_000, Math.min(120_000, params.ttlMs ?? READ_ONLY_CACHE_TTL_MS));
  readOnlyCache.set(params.key, {
    uid: params.uid,
    key: params.key,
    reply: params.reply,
    provider: params.provider,
    model: params.model,
    createdAt: now,
    expiresAt: now + ttlMs,
    hits: 0,
  });
  if (readOnlyCache.size > MAX_CACHE_ENTRIES) {
    const oldest = readOnlyCache.keys().next().value;
    if (oldest) readOnlyCache.delete(oldest);
  }
}

export function clearTokenOptimizerCache(uid?: string): void {
  if (!uid) {
    readOnlyCache.clear();
    return;
  }
  for (const [k, v] of readOnlyCache.entries()) {
    if (v.uid === uid) readOnlyCache.delete(k);
  }
}

export function buildCompactProjectDiffContext(params: {
  goal: string;
  architecture?: string;
  changedFiles: Array<{ path: string; diffOrSnippet: string }>;
  maxChars?: number;
}): { context: string; estimatedTokens: number } {
  const maxChars = Math.max(800, Math.min(12_000, params.maxChars ?? 3600));
  const lines: string[] = [];
  lines.push(`[GOAL] ${params.goal.trim().slice(0, 400)}`);
  if (params.architecture?.trim()) {
    lines.push(`[ARCH] ${params.architecture.trim().slice(0, 600)}`);
  }
  lines.push('[CHANGED_FILES]');
  let used = lines.join('\n').length;
  for (const file of params.changedFiles || []) {
    const cleanPath = String(file.path || '').trim();
    const snippet = String(file.diffOrSnippet || '').trim().slice(0, 900);
    if (!cleanPath || !snippet) continue;
    const block = `--- ${cleanPath} ---\n${snippet}`;
    if (used + block.length + 2 > maxChars) break;
    lines.push(block);
    used += block.length + 2;
  }
  const context = lines.join('\n');
  return {
    context,
    estimatedTokens: estimateTokenCount(context),
  };
}

export function getTokenOptimizerMetrics() {
  return {
    totalOptimizationsRun,
    cumulativeTokensSaved,
    cacheHitsTotal,
    activeCacheEntries: readOnlyCache.size,
  };
}
