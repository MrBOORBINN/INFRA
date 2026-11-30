import zlib from 'zlib';
import { runSandboxedJavaScript } from './executionEngine';
import { sanitizeUntrustedContext } from './safetyEngine';

export interface AgentIntentAnalysis {
  normalizedPrompt: string;
  language: 'english' | 'hindi' | 'hinglish' | 'gujarati';
  hinglishGloss: string | null;
  isPureGreeting: boolean;
  isMultiStep: boolean;
  isComparison: boolean;
  isCodingOrDebug: boolean;
  needsWebSearch: boolean;
  needsDeepResearch: boolean;
  urls: string[];
  mathExpressions: Array<{ label: string; expression: string; result: string }>;
  sandboxCodeCheck: { code: string; stdout: string; result: string; error?: string } | null;
}

export interface ProcessedAttachmentResult {
  docContexts: string[];
  hasDataAttachment: boolean;
  hasDocumentAttachment: boolean;
  pdfAttachmentsRaw: Array<{ name: string; mimeType: string; data: string }>;
  warnings: string[];
}

const PURE_GREETING_RE =
  /^(hi+|hii+|hello+|hey+|heyy+|namaste|namaskar|kem\s*chho|hola|yo|sup|good\s+(morning|afternoon|evening|night)|thanks|thank\s+you|shukriya|dhanyavaad|aabhar|bye|goodbye)[\s!?.😊👋🙏]*$/i;

const HINGLISH_CUE_RE =
  /\b(muje|mujhe|banana|banani|banao|karna|karo|krna|kro|kaise|kya|kyu|kyon|chahiye|batao|bata|samjhao|smjhao|mera|meri|tera|teri|hai|hain|hoon|hu|nahi|nhi|haan|hn|sakta|sakti|kaunsa|kaunsi|konsa|konsi|yaar|bhai|aaj|kal|mausam|khabar|likho|do|de|bhej|bhejo)\b/i;

const GUJARATI_SCRIPT_RE = /[\u0A80-\u0AFF]/;
const GUJARATI_ROMAN_CUE_RE =
  /\b(kem\s*chho|majama|tamne|mane|shun|shu|karvu|karo\s+ne|lakho|banavo|gujarati|chhe|nathi|tamaro|maro|madad|khabar\s*chhe|aavjo)\b/i;

const DEVANAGARI_RE = /[\u0900-\u097F]/;

/**
 * Extracts up to `max` distinct HTTP(S) URLs from a user message cleanly.
 */
export function extractAllUrls(text: string, max: number = 3): string[] {
  if (!text) return [];
  const matches = text.match(/https?:\/\/[^\s<>"')\]}]+/gi) || [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of matches) {
    const clean = raw.replace(/[.,;!?]+$/, '');
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
      if (out.length >= max) break;
    }
  }
  return out;
}

/**
 * Cleans natural language filler around search requests so search backends receive crisp keywords.
 */
export function cleanSearchQuery(rawQuery: string): string {
  const withoutUrls = (rawQuery || '').replace(/https?:\/\/\S+/gi, ' ').trim();
  const stripped = withoutUrls
    .replace(/^(please\s+|can you\s+|could you\s+)?(search\s+(the\s+)?(web|internet|google|online)\s+(for|about)?|look\s+up\s+(online\s+)?(for|about)?|search\s+online\s+(for|about)?|browse\s+(the\s+)?web\s+(for|about)?|google\s+karo|internet\s+(pe|par)\s+(search|dekho|batao)\s*)/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (stripped || withoutUrls || rawQuery).slice(0, 180);
}

/**
 * Pure TypeScript recursive-descent arithmetic & scientific math evaluator.
 * Evaluates expressions with zero `vm` or `eval` usage.
 */
type MathToken =
  | { type: 'num'; value: number }
  | { type: 'ident'; value: string }
  | { type: 'op'; value: string }
  | { type: 'paren'; value: '(' | ')' };

function tokenizeMath(expr: string): MathToken[] | null {
  const tokens: MathToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      let dotSeen = false;
      while (i < expr.length && (/[0-9]/.test(expr[i]) || (expr[i] === '.' && !dotSeen))) {
        if (expr[i] === '.') dotSeen = true;
        numStr += expr[i++];
      }
      const n = Number(numStr);
      if (!Number.isFinite(n)) return null;
      tokens.push({ type: 'num', value: n });
      continue;
    }
    if (/[a-zA-Z]/.test(ch)) {
      let id = '';
      while (i < expr.length && /[a-zA-Z0-9]/.test(expr[i])) {
        id += expr[i++];
      }
      tokens.push({ type: 'ident', value: id.toLowerCase() });
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i++;
      continue;
    }
    if ('+-*/^%'.includes(ch)) {
      if (ch === '*' && expr[i + 1] === '*') {
        tokens.push({ type: 'op', value: '^' });
        i += 2;
      } else {
        tokens.push({ type: 'op', value: ch });
        i++;
      }
      continue;
    }
    return null;
  }
  return tokens;
}

export function evaluateMathExpressionPureTs(expr: string): number | null {
  const tokens = tokenizeMath(expr);
  if (!tokens || tokens.length === 0 || tokens.length > 120) return null;

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const applyFunc = (name: string, arg: number): number | null => {
    switch (name) {
      case 'sqrt': return arg >= 0 ? Math.sqrt(arg) : null;
      case 'cbrt': return Math.cbrt(arg);
      case 'abs': return Math.abs(arg);
      case 'sin': return Math.sin(arg);
      case 'cos': return Math.cos(arg);
      case 'tan': return Math.tan(arg);
      case 'log':
      case 'log10': return arg > 0 ? Math.log10(arg) : null;
      case 'ln': return arg > 0 ? Math.log(arg) : null;
      case 'round': return Math.round(arg);
      case 'floor': return Math.floor(arg);
      case 'ceil': return Math.ceil(arg);
      default: return null;
    }
  };

  function parseExpression(): number | null {
    let left = parseTerm();
    if (left === null) return null;
    while (peek()?.type === 'op' && (peek()!.value === '+' || peek()!.value === '-')) {
      const op = (consume() as { type: 'op'; value: string }).value;
      const right = parseTerm();
      if (right === null) return null;
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseTerm(): number | null {
    let left = parsePower();
    if (left === null) return null;
    while (peek()?.type === 'op' && (peek()!.value === '*' || peek()!.value === '/' || peek()!.value === '%')) {
      const op = (consume() as { type: 'op'; value: string }).value;
      const right = parsePower();
      if (right === null) return null;
      if (op === '*') left = left * right;
      else if (op === '/') {
        if (right === 0) return null;
        left = left / right;
      } else {
        if (right === 0) return null;
        left = left % right;
      }
    }
    return left;
  }

  function parsePower(): number | null {
    const base = parseUnary();
    if (base === null) return null;
    if (peek()?.type === 'op' && peek()!.value === '^') {
      consume();
      const exp = parsePower();
      if (exp === null) return null;
      return Math.pow(base, exp);
    }
    return base;
  }

  function parseUnary(): number | null {
    if (peek()?.type === 'op' && (peek()!.value === '+' || peek()!.value === '-')) {
      const op = (consume() as { type: 'op'; value: string }).value;
      const val = parseUnary();
      if (val === null) return null;
      return op === '-' ? -val : val;
    }
    return parsePrimary();
  }

  function parsePrimary(): number | null {
    const tok = peek();
    if (!tok) return null;
    if (tok.type === 'num') {
      consume();
      return tok.value;
    }
    if (tok.type === 'ident') {
      consume();
      if (tok.value === 'pi') return Math.PI;
      if (tok.value === 'e') return Math.E;
      if (peek()?.type === 'paren' && peek()!.value === '(') {
        consume();
        const inner = parseExpression();
        if (inner === null) return null;
        const close = consume();
        if (!close || close.type !== 'paren' || close.value !== ')') return null;
        return applyFunc(tok.value, inner);
      }
      return null;
    }
    if (tok.type === 'paren' && tok.value === '(') {
      consume();
      const inner = parseExpression();
      if (inner === null) return null;
      const close = consume();
      if (!close || close.type !== 'paren' || close.value !== ')') return null;
      return inner;
    }
    return null;
  }

  const out = parseExpression();
  if (out === null || pos !== tokens.length || !Number.isFinite(out)) return null;
  return out;
}

/**
 * Evaluates deterministic math expressions, percentages, and standard unit conversions cleanly in backend code.
 */
export function evaluateDeterministicMath(prompt: string): Array<{ label: string; expression: string; result: string }> {
  const results: Array<{ label: string; expression: string; result: string }> = [];
  const text = (prompt || '').trim();
  if (!text || text.length > 500) return results;

  // 1. Unit conversions
  const unitMatch = text.match(
    /\b(-?\d+(?:\.\d+)?)\s*(km|kilometers?|kilometres?|mi|miles?|m|meters?|cm|inch|inches|ft|feet|kg|kilograms?|g|grams?|lb|lbs|pounds?|c|celsius|f|fahrenheit|gb|mb|tb|kb|hours?|hrs?|minutes?|mins?|seconds?|secs?)\s+(?:to|in|into)\s+(km|kilometers?|kilometres?|mi|miles?|m|meters?|cm|inch|inches|ft|feet|kg|kilograms?|g|grams?|lb|lbs|pounds?|c|celsius|f|fahrenheit|gb|mb|tb|kb|hours?|hrs?|minutes?|mins?|seconds?|secs?)\b/i
  );

  if (unitMatch) {
    const val = Number(unitMatch[1]);
    const from = unitMatch[2].toLowerCase().replace(/s$/, '');
    const to = unitMatch[3].toLowerCase().replace(/s$/, '');
    if (Number.isFinite(val)) {
      let converted: number | null = null;
      const norm = (u: string) => {
        if (u === 'kilometer' || u === 'kilometre') return 'km';
        if (u === 'mile') return 'mi';
        if (u === 'meter') return 'm';
        if (u === 'inche') return 'inch';
        if (u === 'feet') return 'ft';
        if (u === 'kilogram') return 'kg';
        if (u === 'gram') return 'g';
        if (u === 'pound' || u === 'lb') return 'lb';
        if (u === 'celsius') return 'c';
        if (u === 'fahrenheit') return 'f';
        if (u === 'hour' || u === 'hr') return 'hr';
        if (u === 'minute' || u === 'min') return 'min';
        if (u === 'second' || u === 'sec') return 'sec';
        return u;
      };
      const f = norm(from);
      const t = norm(to);

      const lengthToM: Record<string, number> = { m: 1, km: 1000, cm: 0.01, inch: 0.0254, ft: 0.3048, mi: 1609.344 };
      const massToG: Record<string, number> = { g: 1, kg: 1000, lb: 453.59237 };
      const dataToKb: Record<string, number> = { kb: 1, mb: 1024, gb: 1024 * 1024, tb: 1024 * 1024 * 1024 };
      const timeToSec: Record<string, number> = { sec: 1, min: 60, hr: 3600 };

      if (f in lengthToM && t in lengthToM) {
        converted = (val * lengthToM[f]) / lengthToM[t];
      } else if (f in massToG && t in massToG) {
        converted = (val * massToG[f]) / massToG[t];
      } else if (f in dataToKb && t in dataToKb) {
        converted = (val * dataToKb[f]) / dataToKb[t];
      } else if (f in timeToSec && t in timeToSec) {
        converted = (val * timeToSec[f]) / timeToSec[t];
      } else if (f === 'c' && t === 'f') {
        converted = (val * 9) / 5 + 32;
      } else if (f === 'f' && t === 'c') {
        converted = ((val - 32) * 5) / 9;
      }

      if (converted !== null && Number.isFinite(converted)) {
        const rounded = Number.isInteger(converted) ? String(converted) : Number(converted.toFixed(6)).toString();
        results.push({
          label: 'Unit Conversion',
          expression: `${val} ${unitMatch[2]} -> ${unitMatch[3]}`,
          result: `${rounded} ${unitMatch[3]}`,
        });
      }
    }
  }

  // 2. Percentage queries
  const pctMatch = text.match(/\b(\d+(?:\.\d+)?)\s*(?:%|percent(?:age)?)\s+of\s+(\d+(?:,\d{3})*(?:\.\d+)?)\b/i);
  if (pctMatch) {
    const pct = Number(pctMatch[1]);
    const base = Number(pctMatch[2].replace(/,/g, ''));
    if (Number.isFinite(pct) && Number.isFinite(base)) {
      const val = (pct / 100) * base;
      const formatted = Number.isInteger(val) ? String(val) : Number(val.toFixed(6)).toString();
      results.push({
        label: 'Percentage Calculation',
        expression: `${pct}% of ${base}`,
        result: formatted,
      });
    }
  }

  // 3. Direct arithmetic / scientific expressions evaluated purely in TypeScript
  const sanitizedForExpr = text
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/g, ' ')
    .replace(/\bv?\d+\.\d+\.\d+\b/g, ' ')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/(\d),(?=\d{3}\b)/g, '$1');

  const candidateMatches = sanitizedForExpr.match(
    /(?:(?:sqrt|cbrt|abs|sin|cos|tan|log10|log|ln|round|floor|ceil)\s*\([^()]+\)(?:\s*[+\-*/^%]\s*(?:\(?\s*-?\d+(?:\.\d+)?\s*\)?|[a-z]+\([^()]+\)))*|(?:\(?\s*-?\d+(?:\.\d+)?\s*(?:[+\-*/^%]\s*\(?\s*-?\d+(?:\.\d+)?\s*\)?)+))/gi
  );

  if (candidateMatches) {
    for (const rawCandidate of candidateMatches.slice(0, 3)) {
      const expr = rawCandidate.trim();
      if (!/[+\-*/^%]|\b(?:sqrt|cbrt|abs|sin|cos|tan|log10|log|ln)\b/i.test(expr)) continue;
      if (!/\d/.test(expr)) continue;

      const num = evaluateMathExpressionPureTs(expr);
      if (num !== null && Number.isFinite(num)) {
        const pretty = Number.isInteger(num)
          ? String(num)
          : Number(num.toPrecision(12)).toString();
        results.push({
          label: 'Arithmetic Evaluation',
          expression: expr,
          result: pretty,
        });
      }
    }
  }

  return results;
}

/**
 * Runs Worker-sandboxed JS verification asynchronously when requested on ```js code blocks.
 */
export async function runAgentSandboxCodeCheck(
  prompt: string
): Promise<AgentIntentAnalysis['sandboxCodeCheck']> {
  const trimmed = (prompt || '').trim();
  if (!/\b(run this|verify output|what does this output|what is the output|execute this|test this code)\b/i.test(trimmed)) {
    return null;
  }
  const codeBlockMatch = /```(?:js|javascript)\s*\n([\s\S]*?)```/i.exec(trimmed);
  if (!codeBlockMatch || !codeBlockMatch[1]) return null;
  const code = codeBlockMatch[1].trim();
  if (code.length === 0 || code.length > 4000) return null;

  const res = await runSandboxedJavaScript(code, 1000);
  return {
    code,
    stdout: res.logs.join('\n'),
    result: res.result || '',
    error: res.error,
  };
}

/**
 * Synchronous intent, language, Hinglish, and deterministic math classifier.
 */
export function analyzeAgentIntent(
  prompt: string,
  options?: {
    composerMode?: string;
    hasAttachments?: boolean;
    needsWebSearch?: boolean;
  }
): AgentIntentAnalysis {
  const trimmed = (prompt || '').trim();
  const hasGujaratiScript = GUJARATI_SCRIPT_RE.test(trimmed);
  const hasGujaratiRoman = !hasGujaratiScript && GUJARATI_ROMAN_CUE_RE.test(trimmed);
  const hasDevanagari = !hasGujaratiScript && DEVANAGARI_RE.test(trimmed);
  const hasHinglish = !hasDevanagari && !hasGujaratiScript && !hasGujaratiRoman && HINGLISH_CUE_RE.test(trimmed);

  const language: AgentIntentAnalysis['language'] =
    hasGujaratiScript || hasGujaratiRoman
      ? 'gujarati'
      : hasDevanagari
      ? 'hindi'
      : hasHinglish
      ? 'hinglish'
      : 'english';

  let hinglishGloss: string | null = null;
  if (hasGujaratiRoman) {
    hinglishGloss =
      '[Language Note: User wrote Romanized Gujarati. Common cues: "kem chho"=how are you, "mane/tamne"=me/you, "shu/shun"=what, "chhe"=is, "nathi"=not, "madad"=help, "banavo"=build/create, "lakho"=write. Answer naturally and helpfully.]';
  } else if (hasHinglish) {
    hinglishGloss =
      '[Language Note: User wrote in Hinglish (Romanized Hindi + English). Common vocabulary cues: "muje/mujhe"=I/to me, "banana/banao/banani"=build/create/make, "karna/karo"=do, "kaise"=how, "kya"=what, "kyu/kyon"=why, "chahiye"=want/need, "batao/samjhao"=tell/explain, "nahi"=no/not, "haan"=yes, "aaj"=today. Understand the real intent naturally without misreading words literally as English.]';
  }

  const isPureGreeting = !options?.hasAttachments && PURE_GREETING_RE.test(trimmed);
  const urls = extractAllUrls(trimmed, 3);
  const isComparison = /\b(compare|comparison|vs\.?|versus|difference between|pros and cons|which is better)\b/i.test(trimmed);
  const isCodingOrDebug =
    options?.composerMode === 'building_workflow' ||
    /\b(code|debug|fix|bug|error|stack\s*trace|function|class|component|typescript|javascript|python|react|sql|html|css|rust|java|c\+\+|algorithm|refactor)\b|```/i.test(trimmed);

  const isMultiStep =
    options?.composerMode === 'deep_research' ||
    options?.composerMode === 'reasoning' ||
    isComparison ||
    /\b(step[\s-]by[\s-]step|plan|roadmap|architecture|break\s*down|analyze|audit|evaluate|research)\b/i.test(trimmed) ||
    trimmed.length > 180;

  const mathExpressions = evaluateDeterministicMath(trimmed);

  return {
    normalizedPrompt: trimmed,
    language,
    hinglishGloss,
    isPureGreeting,
    isMultiStep,
    isComparison,
    isCodingOrDebug,
    needsWebSearch: Boolean(options?.needsWebSearch),
    needsDeepResearch: options?.composerMode === 'deep_research' || (isComparison && Boolean(options?.needsWebSearch)),
    urls,
    mathExpressions,
    sandboxCodeCheck: null,
  };
}

export function extractTextFromPdfBuffer(buf: Buffer): { text: string; isLikelyScannedOrEncrypted: boolean } {
  if (!buf || buf.length < 8) {
    return { text: '', isLikelyScannedOrEncrypted: true };
  }
  const rawLatin = buf.toString('latin1');
  if (!rawLatin.includes('%PDF')) {
    return { text: '', isLikelyScannedOrEncrypted: false };
  }
  if (/\/Encrypt\s+\d+\s+\d+\s+R/.test(rawLatin)) {
    return { text: '', isLikelyScannedOrEncrypted: true };
  }

  const chunks: string[] = [];

  const extractPdfTextOperators = (content: string) => {
    const blocks = content.match(/BT[\s\S]*?ET/g) || [content];
    for (const block of blocks) {
      const litMatches = block.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g);
      let lineBuf = '';
      for (const m of litMatches) {
        let decoded = m[1]
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, ' ')
          .replace(/\\t/g, ' ')
          .replace(/\\\(/g, '(')
          .replace(/\\\)/g, ')')
          .replace(/\\\\/g, '\\')
          .replace(/\\([0-7]{1,3})/g, (_all, oct) => String.fromCharCode(parseInt(oct, 8)));
        decoded = decoded.replace(/[^\x09\x0A\x20-\x7E\u00A0-\uFFFF]/g, '');
        if (decoded) {
          lineBuf += decoded;
        }
      }
      if (lineBuf.trim()) {
        chunks.push(lineBuf.trim());
      }
    }
  };

  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let streamMatch: RegExpExecArray | null;
  let processedStreams = 0;
  while ((streamMatch = streamRegex.exec(rawLatin)) !== null && processedStreams < 80) {
    processedStreams += 1;
    const rawStream = Buffer.from(streamMatch[1], 'latin1');
    try {
      const inflated = zlib.inflateSync(rawStream);
      const decodedStr = inflated.toString('latin1');
      if (decodedStr.includes('Tj') || decodedStr.includes('TJ') || decodedStr.includes('BT')) {
        extractPdfTextOperators(decodedStr);
      }
    } catch {
      const plain = rawStream.toString('latin1');
      if (plain.includes('BT') && (plain.includes('Tj') || plain.includes('TJ'))) {
        extractPdfTextOperators(plain);
      }
    }
  }

  if (chunks.length === 0 && rawLatin.includes('BT')) {
    extractPdfTextOperators(rawLatin);
  }

  const combined = chunks
    .join('\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const alphaWords = combined.match(/[A-Za-z0-9\u0900-\u097F\u0A80-\u0AFF]{2,}/g) || [];
  if (combined.length < 15 || alphaWords.length < 3) {
    return { text: '', isLikelyScannedOrEncrypted: true };
  }
  return { text: combined, isLikelyScannedOrEncrypted: false };
}

export function buildStructuredDataSummary(fileName: string, rawText: string): string {
  const lower = fileName.toLowerCase();
  const trimmed = rawText.trim();
  if (!trimmed) return '';

  if (lower.endsWith('.json') || (trimmed.startsWith('{') || trimmed.startsWith('['))) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        const sampleKeys = parsed.length > 0 && typeof parsed[0] === 'object' && parsed[0] !== null
          ? Object.keys(parsed[0]).slice(0, 20)
          : [];
        return `[JSON Dataset Summary for ${fileName}: Array with ${parsed.length} items${sampleKeys.length ? `; keys: ${sampleKeys.join(', ')}` : ''}]`;
      }
      if (parsed && typeof parsed === 'object') {
        const keys = Object.keys(parsed).slice(0, 25);
        return `[JSON Object Summary for ${fileName}: ${keys.length} top-level keys (${keys.join(', ')})]`;
      }
    } catch {}
  }

  if (lower.endsWith('.csv') || lower.endsWith('.tsv')) {
    const sep = lower.endsWith('.tsv') ? '\t' : ',';
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length >= 2) {
      const headers = lines[0].split(sep).map((h) => h.trim().replace(/^"|"$/g, ''));
      const dataRows = lines.slice(1);
      const colStats: string[] = [];

      for (let c = 0; c < Math.min(headers.length, 10); c++) {
        const nums: number[] = [];
        for (const row of dataRows.slice(0, 500)) {
          const cells = row.split(sep);
          const rawVal = (cells[c] || '').trim().replace(/^"|"$/g, '');
          if (rawVal && /^-?\d+(?:\.\d+)?$/.test(rawVal)) {
            nums.push(Number(rawVal));
          }
        }
        if (nums.length >= Math.max(2, Math.floor(Math.min(dataRows.length, 500) * 0.5))) {
          const sum = nums.reduce((a, b) => a + b, 0);
          const min = Math.min(...nums);
          const max = Math.max(...nums);
          const avg = sum / nums.length;
          colStats.push(
            `  - ${headers[c]}: count=${nums.length}, sum=${Number(sum.toFixed(4))}, avg=${Number(avg.toFixed(4))}, min=${min}, max=${max}`
          );
        }
      }

      return [
        `[CSV/TSV Dataset Summary for ${fileName}: ${dataRows.length} rows, ${headers.length} columns (${headers.join(', ')})]`,
        colStats.length > 0 ? `Numeric Column Statistics:\n${colStats.join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    }
  }

  return '';
}

export function selectRelevantDocChunks(text: string, query: string, maxChars: number = 9000): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;

  const introBudget = Math.min(2600, Math.floor(maxChars * 0.3));
  const intro = clean.slice(0, introBudget);
  const remainder = clean.slice(introBudget);

  const terms = (query || '')
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/[^a-z0-9\u0900-\u097F\u0A80-\u0AFF_-]/g, ''))
    .filter((t) => t.length >= 3);

  const paragraphs = remainder.split(/\n{2,}/).filter((p) => p.trim().length > 0);
  if (paragraphs.length === 0) {
    return clean.slice(0, maxChars);
  }

  const scored = paragraphs.map((p, idx) => {
    const lower = p.toLowerCase();
    let score = 0;
    for (const term of terms) {
      if (lower.includes(term)) score += 2;
    }
    return { idx, p, score };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

  const selected: Array<{ idx: number; p: string }> = [];
  let used = intro.length;
  for (const item of scored) {
    if (used + item.p.length + 4 > maxChars) continue;
    selected.push({ idx: item.idx, p: item.p });
    used += item.p.length + 4;
    if (used >= maxChars * 0.94) break;
  }

  selected.sort((a, b) => a.idx - b.idx);
  const middle = selected.map((s) => s.p).join('\n\n');
  return `${intro}\n\n[... relevant document sections ...]\n\n${middle}`.slice(0, maxChars);
}

export function processDocumentAttachments(
  attList: any[],
  query: string
): ProcessedAttachmentResult {
  const docContexts: string[] = [];
  const pdfAttachmentsRaw: Array<{ name: string; mimeType: string; data: string }> = [];
  const warnings: string[] = [];
  let hasDataAttachment = false;
  let hasDocumentAttachment = false;

  for (const att of attList) {
    const isImg =
      att?.type === 'image' ||
      (typeof att?.mimeType === 'string' && att.mimeType.startsWith('image/'));
    if (isImg) continue;

    const fileName = typeof att?.name === 'string' && att.name.trim() ? att.name.trim() : 'file';
    const mimeType = typeof att?.mimeType === 'string' ? att.mimeType : '';
    const isStructuredData =
      /\.(csv|json|xlsx|tsv|sql)$/i.test(fileName) || /csv|json/i.test(mimeType);
    if (isStructuredData) hasDataAttachment = true;
    else hasDocumentAttachment = true;

    const rawPayload =
      typeof att?.content === 'string' && att.content.trim()
        ? att.content
        : typeof att?.data === 'string'
        ? att.data
        : '';

    if (!rawPayload.trim()) {
      warnings.push(`Uploaded file "${fileName}" has no readable content.`);
      continue;
    }

    const isPdf =
      mimeType === 'application/pdf' ||
      fileName.toLowerCase().endsWith('.pdf') ||
      rawPayload.startsWith('data:application/pdf');

    if (isPdf) {
      let base64Str = rawPayload;
      if (rawPayload.startsWith('data:')) {
        const m = /^data:[^;]+;base64,(.+)$/i.exec(rawPayload);
        base64Str = m ? m[1] : '';
      }
      if (base64Str) {
        pdfAttachmentsRaw.push({ name: fileName, mimeType: 'application/pdf', data: base64Str });
        try {
          const pdfBuf = Buffer.from(base64Str, 'base64');
          const extracted = extractTextFromPdfBuffer(pdfBuf);
          if (extracted.text) {
            const safePdfText = selectRelevantDocChunks(sanitizeUntrustedContext(extracted.text), query, 9000);
            docContexts.push(`[Uploaded PDF: ${fileName} (${extracted.text.length} chars extracted)]\n${safePdfText}`);
          } else if (extracted.isLikelyScannedOrEncrypted) {
            warnings.push(
              `PDF "${fileName}" appears to be scanned/image-based or encrypted (no embedded selectable text found).`
            );
          }
        } catch (err: any) {
          warnings.push(`Could not parse PDF "${fileName}": ${err?.message || 'Invalid PDF encoding'}`);
        }
      } else {
        const safeText = selectRelevantDocChunks(sanitizeUntrustedContext(rawPayload), query, 9000);
        docContexts.push(`[Uploaded PDF: ${fileName}]\n${safeText}`);
      }
      continue;
    }

    if (
      fileName.toLowerCase().endsWith('.rar') ||
      mimeType === 'application/vnd.rar' ||
      mimeType === 'application/x-rar-compressed'
    ) {
      docContexts.push(`[Uploaded RAR Archive: ${fileName}]\n${sanitizeUntrustedContext(rawPayload).slice(0, 4000)}`);
      continue;
    }

    if (fileName.toLowerCase().endsWith('.doc') || mimeType === 'application/msword') {
      const cleanedDoc = sanitizeUntrustedContext(rawPayload).slice(0, 9000);
      docContexts.push(`[Uploaded Legacy Word Document (.doc): ${fileName}]\n${cleanedDoc}`);
      continue;
    }

    const sanitized = sanitizeUntrustedContext(rawPayload);
    const dataSummary = isStructuredData ? buildStructuredDataSummary(fileName, sanitized) : '';
    const excerpt = selectRelevantDocChunks(sanitized, query, 9000);
    docContexts.push(
      [
        `[Uploaded File: ${fileName}]`,
        dataSummary,
        excerpt,
      ]
        .filter(Boolean)
        .join('\n')
    );
  }

  return {
    docContexts,
    hasDataAttachment,
    hasDocumentAttachment,
    pdfAttachmentsRaw,
    warnings,
  };
}

export { fetchSafeWebPage, type SafeFetchedWebPage } from './webResearch';

export function buildVerifiedToolContextBlock(intent: AgentIntentAnalysis, warnings: string[]): string {
  const blocks: string[] = [];

  if (intent.mathExpressions.length > 0) {
    const lines = intent.mathExpressions.map(
      (m) => `- ${m.label}: \`${m.expression}\` = **${m.result}**`
    );
    blocks.push(`[VERIFIED CALCULATION RESULTS]\nUse these exact verified calculations in your answer:\n${lines.join('\n')}`);
  }

  if (intent.sandboxCodeCheck) {
    const sc = intent.sandboxCodeCheck;
    const parts = [
      sc.error
        ? `- Execution Error: ${sc.error}`
        : `- Execution Succeeded`,
      sc.stdout ? `- Console Output: ${sc.stdout}` : '',
      sc.result ? `- Return Value: ${sc.result}` : '',
    ].filter(Boolean);
    blocks.push(`[VERIFIED CODE SANDBOX OUTPUT]\n${parts.join('\n')}`);
  }

  if (warnings.length > 0) {
    blocks.push(`[ATTACHMENT / TOOL NOTICES]\n${warnings.map((w) => `- ${w}`).join('\n')}`);
  }

  return blocks.join('\n\n');
}
