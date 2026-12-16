import React from 'react';

type TokenKind = 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'type' | 'key';

const KEYWORDS = new Set([
  'import',
  'from',
  'export',
  'default',
  'function',
  'async',
  'await',
  'return',
  'const',
  'let',
  'var',
  'if',
  'else',
  'elif',
  'for',
  'while',
  'try',
  'except',
  'catch',
  'finally',
  'raise',
  'throw',
  'def',
  'class',
  'interface',
  'type',
  'with',
  'as',
  'in',
  'not',
  'and',
  'or',
  'True',
  'False',
  'None',
  'true',
  'false',
  'null',
  'undefined',
  'FROM',
  'RUN',
  'WORKDIR',
  'COPY',
  'ENV',
  'EXPOSE',
  'CMD',
  'USER',
  'HEALTHCHECK',
]);

function inferLanguage(filePath?: string): 'python' | 'js' | 'json' | 'yaml' | 'docker' | 'generic' {
  if (!filePath) return 'generic';
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.py')) return 'python';
  if (lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.js') || lower.endsWith('.jsx')) return 'js';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  if (lower.endsWith('dockerfile') || lower.includes('dockerfile.')) return 'docker';
  return 'generic';
}

const TOKEN_CLASSES: Record<TokenKind, string> = {
  plain: 'text-slate-200',
  keyword: 'text-violet-300 font-medium',
  string: 'text-emerald-300',
  comment: 'text-slate-500 italic',
  number: 'text-amber-300',
  type: 'text-sky-300',
  key: 'text-blue-300',
};

export function tokenizeCodeLine(line: string, filePath?: string): Array<{ kind: TokenKind; text: string }> {
  if (!line) return [{ kind: 'plain', text: ' ' }];
  const lang = inferLanguage(filePath);
  const tokens: Array<{ kind: TokenKind; text: string }> = [];

  const tokenRegex =
    /(#.*$|\/\/.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ kind: 'plain', text: line.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    let kind: TokenKind = 'plain';

    if ((raw.startsWith('#') && lang !== 'js') || raw.startsWith('//')) {
      kind = 'comment';
    } else if (raw.startsWith('"') || raw.startsWith("'") || raw.startsWith('`')) {
      const after = line.slice(match.index + raw.length).trimStart();
      kind = lang === 'json' && after.startsWith(':') ? 'key' : 'string';
    } else if (/^\d/.test(raw)) {
      kind = 'number';
    } else if (KEYWORDS.has(raw)) {
      kind = 'keyword';
    } else if (lang === 'yaml' && line.slice(match.index + raw.length).startsWith(':')) {
      kind = 'key';
    } else if (/^[A-Z][A-Za-z0-9_]+$/.test(raw)) {
      kind = 'type';
    }

    tokens.push({ kind, text: raw });
    lastIndex = match.index + raw.length;
  }

  if (lastIndex < line.length) {
    tokens.push({ kind: 'plain', text: line.slice(lastIndex) });
  }

  return tokens.length > 0 ? tokens : [{ kind: 'plain', text: ' ' }];
}

export function HighlightedLine({ line, filePath }: { line: string; filePath?: string }) {
  const tokens = tokenizeCodeLine(line, filePath);
  return (
    <>
      {tokens.map((tok, i) => (
        <span key={i} className={TOKEN_CLASSES[tok.kind]}>
          {tok.text}
        </span>
      ))}
    </>
  );
}
