import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { infraEventBus } from '../core/eventBus';
import { resolveSafeWorkspacePath } from '../executionEngine';
import { redactSecrets } from '../safetyEngine';

export type SupportedDebugLanguage = 'javascript' | 'typescript' | 'python' | 'rust' | 'go' | 'java' | 'gdscript' | 'csharp' | 'cpp' | 'unknown';

export type ErrorClassification =
  | 'syntax_error'
  | 'type_error'
  | 'reference_error'
  | 'null_deref'
  | 'import_module_error'
  | 'index_bounds_error'
  | 'panic_runtime'
  | 'async_timeout'
  | 'permission_error'
  | 'unknown';

export interface ParsedStackFrame {
  file: string;
  line: number;
  column?: number;
  symbol?: string;
  language: SupportedDebugLanguage;
  resolvedFromSourceMap?: boolean;
}

export interface ParsedStackReport {
  language: SupportedDebugLanguage;
  errorType: string;
  errorMessage: string;
  classification: ErrorClassification;
  frames: ParsedStackFrame[];
  rootCauseHint: string;
  relevantSnippets: Array<{
    file: string;
    startLine: number;
    endLine: number;
    enclosingSymbol?: string;
    code: string;
  }>;
}

export function classifyRuntimeError(rawError: string): {
  errorType: string;
  classification: ErrorClassification;
  rootCauseHint: string;
} {
  const clean = redactSecrets(rawError || '');
  if (/Invalid get index|Invalid call\. Nonexistent function|Attempt to call function .* on a null instance/i.test(clean)) {
    return { errorType: 'GDScriptRuntimeError', classification: 'null_deref', rootCauseHint: 'GDScript node reference or property access failed (check @onready node paths and Godot 4 signatures).' };
  }
  if (/Parse Error:|SCRIPT ERROR:|KinematicBody2D|move_and_slide\(.*\)|export var\b|onready var\b/i.test(clean)) {
    return { errorType: 'GDScriptSyntaxError', classification: 'syntax_error', rootCauseHint: 'GDScript 4 syntax or Godot 3->4 API mismatch (use @export, @onready, CharacterBody2D, velocity + move_and_slide()).' };
  }
  if (/SyntaxError|unexpected token|expected ['";)]/i.test(clean)) {
    return { errorType: 'SyntaxError', classification: 'syntax_error', rootCauseHint: 'Malformed syntax or unclosed delimiter in source code.' };
  }
  if (/ReferenceError|is not defined|cannot find name/i.test(clean)) {
    return { errorType: 'ReferenceError', classification: 'reference_error', rootCauseHint: 'Identifier referenced before declaration or missing import.' };
  }
  if (/Cannot read propert|null pointer|NoneType|nil pointer|unwrap\(\)` on a `None`/i.test(clean)) {
    return { errorType: 'NullDereference', classification: 'null_deref', rootCauseHint: 'Null/undefined/None value accessed without guard check.' };
  }
  if (/TypeError|is not a function|TS\d{4}|type mismatch/i.test(clean)) {
    return { errorType: 'TypeError', classification: 'type_error', rootCauseHint: 'Type incompatibility or invalid call target.' };
  }
  if (/Cannot find module|ModuleNotFoundError|ImportError|unresolved import|ClassNotFoundException/i.test(clean)) {
    return { errorType: 'ImportError', classification: 'import_module_error', rootCauseHint: 'Missing dependency, wrong relative path, or unbuilt package.' };
  }
  if (/IndexError|ArrayIndexOutOfBoundsException|index out of bounds|RangeError/i.test(clean)) {
    return { errorType: 'BoundsError', classification: 'index_bounds_error', rootCauseHint: 'Sequence/array indexed outside valid bounds.' };
  }
  if (/ETIMEDOUT|Timed out|DeadlineExceeded/i.test(clean)) {
    return { errorType: 'TimeoutError', classification: 'async_timeout', rootCauseHint: 'Operation exceeded deadline or hung without resolving.' };
  }
  if (/EACCES|EPERM|PermissionError/i.test(clean)) {
    return { errorType: 'PermissionError', classification: 'permission_error', rootCauseHint: 'Insufficient filesystem or policy permissions.' };
  }
  if (/panicked at|goroutine \d+ \[running\]/i.test(clean)) {
    return { errorType: 'Panic', classification: 'panic_runtime', rootCauseHint: 'Unhandled runtime panic or assertion failure.' };
  }
  return { errorType: 'RuntimeError', classification: 'unknown', rootCauseHint: 'Inspect top frame variables and error condition.' };
}

export function parseMultiLanguageStackTrace(stackText: string): {
  language: SupportedDebugLanguage;
  frames: ParsedStackFrame[];
  errorMessage: string;
} {
  const clean = redactSecrets(stackText || '');
  const lines = clean.split(/\r?\n/);
  const frames: ParsedStackFrame[] = [];
  let detectedLang: SupportedDebugLanguage = 'unknown';
  const errorMessage = (lines.find((l) => l.trim()) || '').trim().slice(0, 300);

  for (const line of lines) {
    // JS/TS: at fnName (path/file.ts:12:4) OR at path/file.ts:12:4
    const jsMatch = /^\s*at\s+(?:([a-zA-Z0-9_.$<>[\]]+)\s+\()?([^():\s]+\.(?:ts|tsx|js|jsx|mjs|cjs)):(\d+):(\d+)\)?/.exec(line);
    if (jsMatch) {
      const file = jsMatch[2];
      detectedLang = /\.tsx?$/.test(file) ? 'typescript' : 'javascript';
      frames.push({
        symbol: jsMatch[1],
        file,
        line: Number(jsMatch[3]),
        column: Number(jsMatch[4]),
        language: detectedLang,
      });
      continue;
    }

    // Python: File "app/main.py", line 42, in handle_request
    const pyMatch = /^\s*File\s+"([^"]+\.py)",\s+line\s+(\d+)(?:,\s+in\s+(.+))?/.exec(line);
    if (pyMatch) {
      detectedLang = 'python';
      frames.push({
        file: pyMatch[1],
        line: Number(pyMatch[2]),
        symbol: pyMatch[3]?.trim(),
        language: 'python',
      });
      continue;
    }

    // Rust: at src/main.rs:24:13
    const rustMatch = /(?:at\s+)?([^\s:]+\.rs):(\d+):(\d+)/.exec(line);
    if (rustMatch) {
      detectedLang = 'rust';
      frames.push({
        file: rustMatch[1],
        line: Number(rustMatch[2]),
        column: Number(rustMatch[3]),
        language: 'rust',
      });
      continue;
    }

    // Go: /app/main.go:45 +0x1a or main.go:45
    const goMatch = /^\s*([^\s:]+\.go):(\d+)/.exec(line);
    if (goMatch) {
      detectedLang = 'go';
      frames.push({
        file: goMatch[1],
        line: Number(goMatch[2]),
        language: 'go',
      });
      continue;
    }

    // Java: at com.example.App.main(App.java:18)
    const javaMatch = /^\s*at\s+([a-zA-Z0-9_.$]+)\(([^:]+\.java):(\d+)\)/.exec(line);
    if (javaMatch) {
      detectedLang = 'java';
      frames.push({
        symbol: javaMatch[1],
        file: javaMatch[2],
        line: Number(javaMatch[3]),
        language: 'java',
      });
      continue;
    }

    // Godot 4 GDScript:
    // SCRIPT ERROR: Invalid get index ... at: _physics_process (res://scripts/PlayerController.gd:42)
    // OR res://scripts/PlayerController.gd:42 - Parse Error: ...
    const gdMatch = /(?:at:\s*([a-zA-Z0-9_]+)\s*\()?(res:\/\/[^\s():]+\.(?:gd|tscn))(?::(\d+))?\)?/.exec(line);
    if (gdMatch) {
      detectedLang = 'gdscript';
      frames.push({
        symbol: gdMatch[1] || undefined,
        file: gdMatch[2],
        line: gdMatch[3] ? Number(gdMatch[3]) : 1,
        language: 'gdscript',
      });
      continue;
    }

    // C# / .NET: in Program.cs:line 19
    const csMatch = /([^\s():]+\.cs):line\s+(\d+)/.exec(line);
    if (csMatch) {
      detectedLang = 'csharp';
      frames.push({
        file: csMatch[1],
        line: Number(csMatch[2]),
        language: 'csharp',
      });
    }
  }

  return { language: detectedLang, frames, errorMessage };
}

function findEnclosingTsSymbol(filePath: string, content: string, targetLine: number): string | undefined {
  if (!/\.(ts|tsx|js|jsx|mjs)$/.test(filePath)) return undefined;
  try {
    const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true);
    let found: string | undefined;
    const visit = (node: ts.Node) => {
      const start = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const end = sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
      if (targetLine >= start && targetLine <= end) {
        if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
          found = node.name.getText(sf);
        }
        ts.forEachChild(node, visit);
      }
    };
    visit(sf);
    return found;
  } catch {
    return undefined;
  }
}

export async function analyzeStackTraceInWorkspace(params: {
  uid: string;
  workspaceId?: string;
  stackTrace: string;
}): Promise<ParsedStackReport> {
  const workspaceId = params.workspaceId || 'default';
  const parsed = parseMultiLanguageStackTrace(params.stackTrace);
  const cls = classifyRuntimeError(params.stackTrace);

  const relevantSnippets: ParsedStackReport['relevantSnippets'] = [];
  for (const frame of parsed.frames.slice(0, 5)) {
    const normalizedRel = frame.file.replace(/^res:\/\//, '').replace(/^\.\//, '');
    if (path.isAbsolute(normalizedRel) || normalizedRel.includes('..')) continue;
    try {
      const fullPath = resolveSafeWorkspacePath(params.uid, workspaceId, normalizedRel);
      if (fs.existsSync(fullPath) && !fs.statSync(fullPath).isDirectory()) {
        const raw = fs.readFileSync(fullPath, 'utf-8');
        const lines = raw.split(/\r?\n/);
        const start = Math.max(1, frame.line - 4);
        const end = Math.min(lines.length, frame.line + 4);
        const enclosingSymbol = findEnclosingTsSymbol(normalizedRel, raw, frame.line);
        relevantSnippets.push({
          file: normalizedRel,
          startLine: start,
          endLine: end,
          enclosingSymbol: enclosingSymbol || frame.symbol,
          code: redactSecrets(lines.slice(start - 1, end).join('\n')),
        });
      }
    } catch {}
  }

  await infraEventBus.publish({
    domain: 'debugger.patch',
    eventType: 'debugger.stack_analyzed',
    uid: params.uid,
    workspaceId,
    payload: {
      language: parsed.language,
      classification: cls.classification,
      frameCount: parsed.frames.length,
    },
  });

  return {
    language: parsed.language,
    errorType: cls.errorType,
    errorMessage: parsed.errorMessage,
    classification: cls.classification,
    frames: parsed.frames,
    rootCauseHint: cls.rootCauseHint,
    relevantSnippets,
  };
}

/**
 * Generates minimal unified Git diff from exact target line/hunk replacement without rewriting entire files.
 */
export function createMinimalUnifiedDiff(params: {
  relativePath: string;
  originalContent: string;
  updatedContent: string;
}): {
  unifiedDiff: string;
  changedLines: number;
  hunks: number;
} {
  const normPath = params.relativePath.replace(/\\/g, '/');
  const splitClean = (raw: string) => {
    const arr = raw.split(/\r?\n/);
    if (arr.length > 0 && arr[arr.length - 1] === '') arr.pop();
    return arr;
  };
  const origLines = splitClean(params.originalContent);
  const nextLines = splitClean(params.updatedContent);

  let prefix = 0;
  while (prefix < origLines.length && prefix < nextLines.length && origLines[prefix] === nextLines[prefix]) {
    prefix += 1;
  }

  let origEnd = origLines.length - 1;
  let nextEnd = nextLines.length - 1;
  while (origEnd >= prefix && nextEnd >= prefix && origLines[origEnd] === nextLines[nextEnd]) {
    origEnd -= 1;
    nextEnd -= 1;
  }

  if (prefix > origEnd && prefix > nextEnd) {
    return { unifiedDiff: '', changedLines: 0, hunks: 0 };
  }

  const ctxStart = Math.max(0, prefix - 2);
  const ctxOrigEnd = Math.min(origLines.length - 1, origEnd + 2);
  const ctxNextEnd = Math.min(nextLines.length - 1, nextEnd + 2);

  const oldCount = Math.max(0, ctxOrigEnd - ctxStart + 1);
  const newCount = Math.max(0, ctxNextEnd - ctxStart + 1);

  const hunkLines: string[] = [
    `--- a/${normPath}`,
    `+++ b/${normPath}`,
    `@@ -${ctxStart + 1},${oldCount} +${ctxStart + 1},${newCount} @@`,
  ];

  for (let i = ctxStart; i < prefix; i++) {
    hunkLines.push(` ${origLines[i]}`);
  }
  for (let i = prefix; i <= origEnd; i++) {
    hunkLines.push(`-${origLines[i]}`);
  }
  for (let i = prefix; i <= nextEnd; i++) {
    hunkLines.push(`+${nextLines[i]}`);
  }
  for (let i = origEnd + 1; i <= ctxOrigEnd; i++) {
    hunkLines.push(` ${origLines[i]}`);
  }

  const changedLines = Math.max(0, origEnd - prefix + 1) + Math.max(0, nextEnd - prefix + 1);
  return {
    unifiedDiff: hunkLines.join('\n') + '\n',
    changedLines,
    hunks: 1,
  };
}
