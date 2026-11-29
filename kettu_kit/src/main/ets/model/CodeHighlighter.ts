// Lightweight ArkTS-native code syntax tokenizer for inline code blocks and unified diffs.

export type SyntaxTokenKind = 'plain' | 'keyword' | 'string' | 'number' | 'comment' | 'type';

export interface SyntaxToken {
  kind: SyntaxTokenKind;
  text: string;
}

const KEYWORDS = new Set<string>([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default',
  'else', 'enum', 'export', 'extends', 'false', 'finally', 'fn', 'for', 'from', 'func',
  'function', 'go', 'guard', 'if', 'impl', 'import', 'in', 'interface', 'let', 'match',
  'mut', 'new', 'nil', 'null', 'package', 'private', 'pub', 'public', 'readonly', 'return',
  'static', 'struct', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type', 'undefined',
  'val', 'var', 'void', 'while', 'yield',
]);

function isIdentStart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return isIdentStart(ch) || (c >= 48 && c <= 57);
}

function isDigit(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

export function tokenizeCodeLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line.charAt(i);
    // Single-line comments (// or #)
    if ((ch === '/' && line.charAt(i + 1) === '/') || (ch === '#' && i === 0)) {
      tokens.push({ kind: 'comment', text: line.slice(i) });
      break;
    }
    // Quoted strings
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      let j = i + 1;
      while (j < line.length) {
        if (line.charAt(j) === '\\') {
          j += 2;
          continue;
        }
        if (line.charAt(j) === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      tokens.push({ kind: 'string', text: line.slice(i, j) });
      i = j;
      continue;
    }
    // Numeric literals
    if (isDigit(ch)) {
      let j = i + 1;
      while (j < line.length && (isDigit(line.charAt(j)) || line.charAt(j) === '.' || line.charAt(j) === '_')) {
        j += 1;
      }
      tokens.push({ kind: 'number', text: line.slice(i, j) });
      i = j;
      continue;
    }
    // Identifiers, keywords, and PascalCase types
    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < line.length && isIdentPart(line.charAt(j))) {
        j += 1;
      }
      const word = line.slice(i, j);
      const firstCode = word.charCodeAt(0);
      if (KEYWORDS.has(word)) {
        tokens.push({ kind: 'keyword', text: word });
      } else if (firstCode >= 65 && firstCode <= 90 && word.length > 1) {
        tokens.push({ kind: 'type', text: word });
      } else {
        tokens.push({ kind: 'plain', text: word });
      }
      i = j;
      continue;
    }
    // Accumulate punctuation & whitespace
    let j = i + 1;
    while (
      j < line.length &&
      !isIdentStart(line.charAt(j)) &&
      !isDigit(line.charAt(j)) &&
      line.charAt(j) !== '"' &&
      line.charAt(j) !== "'" &&
      line.charAt(j) !== '`' &&
      !(line.charAt(j) === '/' && line.charAt(j + 1) === '/')
    ) {
      j += 1;
    }
    tokens.push({ kind: 'plain', text: line.slice(i, j) });
    i = j;
  }
  return tokens;
}
