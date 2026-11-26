import React from 'react';

interface HighlightedCodeProps {
  code: string;
  language?: string;
}

type TokenType = 'comment' | 'string' | 'keyword' | 'number' | 'type' | 'function' | 'operator' | 'plain';

const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'do', 'switch', 'case',
  'break', 'continue', 'default', 'try', 'catch', 'finally', 'throw', 'async', 'await', 'import',
  'from', 'export', 'type', 'interface', 'class', 'extends', 'implements', 'new', 'this', 'super',
  'true', 'false', 'null', 'undefined', 'void', 'typeof', 'instanceof', 'in', 'of', 'as', 'def',
  'elif', 'None', 'True', 'False', 'with', 'yield', 'lambda', 'pass', 'raise', 'SELECT', 'FROM',
  'WHERE', 'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE', 'JOIN', 'ON',
  'ORDER', 'BY', 'GROUP', 'LIMIT', 'AND', 'OR', 'NOT', 'AS', 'execute', 'run', 'give', 'gamemode',
  'tp', 'summon', 'setblock', 'fill', 'effect', 'enchant', 'data', 'tag', 'scoreboard'
]);

const BUILTINS = new Set([
  'React', 'Promise', 'Array', 'Object', 'String', 'Number', 'Boolean', 'Map', 'Set', 'Date',
  'Math', 'JSON', 'console', 'window', 'document', 'fetch', 'AbortController', 'Error',
  'useState', 'useEffect', 'useCallback', 'useMemo', 'useRef', 'asyncio', 'print', 'len', 'range',
  'str', 'int', 'float', 'list', 'dict', 'HTMLCanvasElement', 'CanvasRenderingContext2D', 'THREE'
]);

const TOKEN_COLORS: Record<TokenType, string> = {
  comment: 'text-[#6a737d] italic',
  string: 'text-[#a5d6ff]',
  keyword: 'text-[#ff7b72] font-medium',
  number: 'text-[#79c0ff]',
  type: 'text-[#ffa657]',
  function: 'text-[#d2a8ff]',
  operator: 'text-[#79c0ff]',
  plain: 'text-[#e6edf3]',
};

const MASTER_TOKEN_REGEX =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*|<!--[\s\S]*?-->)|(`(?:\\[\s\S]|[^`])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b(?=\s*\())|(\b[A-Za-z_][A-Za-z0-9_]*\b)|([=<>!+\-*/%&|^~?:]+)/g;

function tokenizeLine(line: string): Array<{ type: TokenType; value: string }> {
  const tokens: Array<{ type: TokenType; value: string }> = [];
  let lastIndex = 0;
  MASTER_TOKEN_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = MASTER_TOKEN_REGEX.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'plain', value: line.slice(lastIndex, match.index) });
    }

    const [full, comment, str, num, fnCall, ident, op] = match;
    if (comment) {
      tokens.push({ type: 'comment', value: full });
    } else if (str) {
      tokens.push({ type: 'string', value: full });
    } else if (num) {
      tokens.push({ type: 'number', value: full });
    } else if (fnCall) {
      if (KEYWORDS.has(fnCall)) {
        tokens.push({ type: 'keyword', value: full });
      } else if (BUILTINS.has(fnCall)) {
        tokens.push({ type: 'type', value: full });
      } else {
        tokens.push({ type: 'function', value: full });
      }
    } else if (ident) {
      if (KEYWORDS.has(ident)) {
        tokens.push({ type: 'keyword', value: full });
      } else if (BUILTINS.has(ident) || /^[A-Z][A-Za-z0-9_]*$/.test(ident)) {
        tokens.push({ type: 'type', value: full });
      } else {
        tokens.push({ type: 'plain', value: full });
      }
    } else if (op) {
      tokens.push({ type: 'operator', value: full });
    } else {
      tokens.push({ type: 'plain', value: full });
    }

    lastIndex = MASTER_TOKEN_REGEX.lastIndex;
  }

  if (lastIndex < line.length) {
    tokens.push({ type: 'plain', value: line.slice(lastIndex) });
  }
  return tokens;
}

export const SyntaxHighlightedCode: React.FC<HighlightedCodeProps> = React.memo(({ code, language }) => {
  // Fast render for very large blocks (> 600 lines) while keeping syntax highlighting crisp for typical snippets
  const lines = React.useMemo(() => code.split('\n'), [code]);
  const isVeryLarge = lines.length > 600 || code.length > 45000;

  if (isVeryLarge || (language && /^(txt|text|plain)$/i.test(language))) {
    return <code>{code}</code>;
  }

  return (
    <code>
      {lines.map((line, lineIdx) => {
        const lineTokens = tokenizeLine(line);
        return (
          <React.Fragment key={lineIdx}>
            {lineTokens.map((tok, tIdx) =>
              tok.type === 'plain' ? (
                tok.value
              ) : (
                <span key={tIdx} className={TOKEN_COLORS[tok.type]}>
                  {tok.value}
                </span>
              )
            )}
            {lineIdx < lines.length - 1 ? '\n' : ''}
          </React.Fragment>
        );
      })}
    </code>
  );
});

SyntaxHighlightedCode.displayName = 'SyntaxHighlightedCode';
