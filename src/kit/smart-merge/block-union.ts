/**
 * SMART-MERGE-APPEND-UNION-CORRUPT (11-29 · P0) — append-union by BLOCK, never by loose line, for code and YAML.
 *
 * S: the line-level union (theirs lines, then ours lines that theirs lacks) ran on every file. On two test files it
 *    deduped lines ACROSS two near-identical test blocks: #40165 got `expect(parsed.search.hits).toBe(7)` torn out of its
 *    test and dropped at top level · #39653 (both sides created the file) got two versions interleaved line by line —
 *    unparsable. The revert guard only checks removed lines, so both were pushed.
 * C: a union is only safe when each side's insertion is a sequence of whole units: top-level statements · describe /
 *    test blocks · list items (code) · top-level keys / list items at the insertion's indent (YAML).
 * A: split each side's insertion into blocks (bracket depth back to 0 outside strings / comments / templates, the line
 *    does not continue the statement) · identical blocks once · a block whose KEY (declaration name · import module ·
 *    test / describe name · YAML key) is on both sides with different bodies is a modification, not an append →
 *    no union · no boundary found → no union. Line-record files (.md · .tsv · …) keep the line rule; any other file → none.
 */
import { additions } from './append-merge.js';
import { codePath } from './syntax-check.js';

export type UnionMode = 'line' | 'code' | 'yaml';
const LINE_RECORD = /\.(?:md|markdown|tsv|csv|txt|jsonl|ndjson)$|(?:^|\/)(?:CODEOWNERS|\.gitignore|\.gitattributes|\.dockerignore)$/i;
/** Which append-union applies to a path · null = none (no known block boundary → the next ladder step). */
export function unionModeFor(path: string): UnionMode | null {
  if (codePath(path)) return 'code';
  if (/\.ya?ml$/i.test(path)) return 'yaml';
  if (LINE_RECORD.test(path)) return 'line';
  return null;
}

export interface UnionBlock { lines: string[]; key: string }

/** Per line: code with strings / comments removed, and whether the line ends at depth 0 in plain code · null = unbalanced. */
export function scanCode(lines: readonly string[]): { code: string[]; closed: boolean[] } | null {
  let depth = 0; let mode: 'code' | 'comment' | 'tpl' = 'code'; const tpl: number[] = [];
  const code: string[] = []; const closed: boolean[] = [];
  for (const line of lines) {
    let out = '';
    for (let i = 0; i < line.length; i++) {
      const c = line[i]!; const n = line[i + 1];
      if (mode === 'comment') { if (c === '*' && n === '/') { mode = 'code'; i++; } continue; }
      if (mode === 'tpl') {
        if (c === '\\') { i++; continue; }
        if (c === '`') { mode = 'code'; out += '""'; continue; }
        if (c === '$' && n === '{') { tpl.push(depth); depth++; mode = 'code'; i++; }
        continue;
      }
      if (c === '/' && n === '/') break;
      if (c === '/' && n === '*') { mode = 'comment'; i++; continue; }
      if (c === "'" || c === '"') {
        let j = i + 1;
        while (j < line.length && line[j] !== c) j += line[j] === '\\' ? 2 : 1;
        if (j >= line.length) return null; // a quote that does not close on its line (regex · JSX text): no boundary
        out += '""'; i = j; continue;
      }
      if (c === '`') { mode = 'tpl'; continue; }
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') {
        depth--;
        if (depth < 0) return null; // closes something opened before the insertion
        if (c === '}' && tpl.length && depth === tpl.at(-1)) { tpl.pop(); mode = 'tpl'; continue; }
      }
      out += c;
    }
    code.push(out.trim());
    closed.push(depth === 0 && mode === 'code' && tpl.length === 0);
  }
  if (depth !== 0 || mode !== 'code' || tpl.length) return null;
  return { code, closed };
}

// A line that ends like this continues on the next line · a next line that starts like this continues this one.
const OPEN_END = /(?:[=+\-*/%&|^<>!?:.~]|\b(?:return|throw|extends|implements|new|typeof|keyof|await|yield|of|in|as|satisfies|instanceof|delete|void|case|default|else|do))$/;
const CONT_START = /^(?:[.?:+\-*/%&|^=<>,)\]}]|(?:as|satisfies|instanceof|in|else|catch|finally|while)\b)/;

function codeKey(lines: readonly string[]): string {
  const first = lines.map(l => l.trim()).find(l => l && !l.startsWith('//') && !l.startsWith('/*') && !l.startsWith('*'));
  if (!first) return '';
  if (/^(?:import|export)\b/.test(first)) {
    const m = /\bfrom\s*(['"])(.+?)\1/.exec(lines.join('\n')) ?? /^import\s*(['"])(.+?)\1/.exec(first);
    if (m) return `module:${m[2]}`;
  }
  const d = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\s*\*?|class|interface|type|enum|namespace|const|let|var)\s+([\w$]+)/.exec(first);
  if (d) return `decl:${d[1]}`;
  const t = /^((?:describe|test|it|bench)(?:\.\w+)*)\s*\(\s*(['"`])(.*?)\2/.exec(first);
  if (t) return `call:${t[1]}:${t[3]}`;
  return `line:${first}`;
}

/** Code insertion → whole blocks · null when it does not end on a block boundary. */
export function splitCodeBlocks(lines: readonly string[]): UnionBlock[] | null {
  const s = scanCode(lines);
  if (!s) return null;
  const nextCode = (i: number) => { for (let j = i + 1; j < lines.length; j++) if (s.code[j]) return s.code[j]!; return ''; };
  const blocks: UnionBlock[] = []; let cur: string[] = []; let hasCode = false;
  for (let i = 0; i < lines.length; i++) {
    cur.push(lines[i]!);
    const c = s.code[i]!;
    if (!c) continue; // blank / comment-only lines lead the next block
    hasCode = true;
    if (s.closed[i] && !OPEN_END.test(c) && !CONT_START.test(nextCode(i))) { blocks.push({ lines: cur, key: codeKey(cur) }); cur = []; hasCode = false; }
  }
  if (hasCode) return null;
  if (cur.length) { if (blocks.length) blocks.at(-1)!.lines.push(...cur); else blocks.push({ lines: cur, key: '' }); }
  return blocks;
}

const yamlContent = (l: string) => l.trim() !== '' && !l.trim().startsWith('#');
const indentOf = (l: string) => l.length - l.trimStart().length;
function yamlKey(lines: readonly string[]): string {
  const first = lines.find(yamlContent)?.trim();
  if (!first) return '';
  if (/^-(?:\s|$)/.test(first)) return `item:${first}`;
  const m = /^(['"]?)([^'":#]+)\1\s*:(?:\s|$)/.exec(first);
  return m ? `key:${m[2]!.trim()}` : `line:${first}`;
}
/** YAML insertion → blocks at the insertion's own indent (keys · list items) · null when a line sits outside it. */
export function splitYamlBlocks(lines: readonly string[]): UnionBlock[] | null {
  const first = lines.find(yamlContent);
  if (first === undefined) return lines.length ? [{ lines: [...lines], key: '' }] : [];
  const top = indentOf(first);
  if (lines.some(l => yamlContent(l) && (indentOf(l) < top || /^\s*\t/.test(l)))) return null;
  const blocks: UnionBlock[] = []; let cur: string[] = []; let lead: string[] = [];
  for (const l of lines) {
    if (!yamlContent(l)) { lead.push(l); continue; }
    // `key:` with no value followed by `- item` at the same indent is one block (a list value written flush).
    const head = cur.find(yamlContent);
    const flushList = head !== undefined && /:\s*$/.test(head) && /^\s*-(?:\s|$)/.test(l);
    if (indentOf(l) === top && !flushList) { if (cur.length) blocks.push({ lines: cur, key: yamlKey(cur) }); cur = [...lead, l]; }
    else { if (!cur.length) return null; cur.push(...lead, l); }
    lead = [];
  }
  if (cur.length) { cur.push(...lead); blocks.push({ lines: cur, key: yamlKey(cur) }); }
  return blocks;
}

const norm = (b: UnionBlock) => { const l = [...b.lines]; while (l.length && !l[0]!.trim()) l.shift(); while (l.length && !l.at(-1)!.trim()) l.pop(); return l.join('\n'); };

/**
 * Three-way append-union by block (`base` / `ours` / `theirs` = one conflict hunk's three sections, newline-terminated).
 * Returns the resolved lines (theirs' blocks, then ours' new blocks, identical blocks once) · null = no union applies.
 */
export function blockAppendUnion(base: string, ours: string, theirs: string, mode: 'code' | 'yaml', safeAnchor?: (anchor: number) => boolean, literalList = false): string[] | null {
  const o = additions(base, ours); const t = additions(base, theirs);
  if (!o || !t) return null;
  if (safeAnchor && [...o, ...t].some(({ at }) => !safeAnchor(at))) return null;
  const split = mode === 'code' ? splitCodeBlocks : splitYamlBlocks;
  const byAnchor = new Map<number, string[]>();
  for (const anchor of new Set([...t, ...o].map(x => x.at))) {
    const tb = split(t.filter(x => x.at === anchor).flatMap(x => x.lines));
    const ob = split(o.filter(x => x.at === anchor).flatMap(x => x.lines));
    if (!tb || !ob) return null;
    // Each inserted code block must end explicitly: a parseable `foo()` followed
    // by `(bar)()` parses as foo()(bar)(), changing behaviour at the join.
    // Fail closed even when the complete union passes the syntax gate.
    if (mode === 'code' && !literalList && [...tb, ...ob].some(b => {
      const scanned = scanCode(b.lines);
      return !scanned?.code.slice().reverse().find(line => line)?.endsWith(';');
    })) return null;
    const pool = new Map<string, number>();
    for (const b of tb) pool.set(norm(b), (pool.get(norm(b)) ?? 0) + 1);
    const common = new Map<string, number>();
    for (const b of ob) { const n = norm(b); const k = pool.get(n) ?? 0; if (k > 0) { pool.set(n, k - 1); common.set(n, (common.get(n) ?? 0) + 1); } }
    const inOrder = (bs: readonly UnionBlock[]) => { const left = new Map(common); return bs.map(norm).filter(n => { const k = left.get(n) ?? 0; if (!k) return false; left.set(n, k - 1); return true; }); };
    if (inOrder(tb).join('\0') !== inOrder(ob).join('\0')) return null;
    const theirsKeys = new Set(tb.map(b => b.key).filter(Boolean));
    const left = new Map(common);
    const out = tb.flatMap(b => b.lines);
    for (const b of ob) {
      const n = norm(b); const k = left.get(n) ?? 0;
      if (k > 0) { left.set(n, k - 1); continue; }
      if (b.key && theirsKeys.has(b.key)) return null; // the same declaration / test / key, written differently on each side
      out.push(...b.lines);
    }
    byAnchor.set(anchor, out);
  }
  const baseLines = base.split('\n');
  if (baseLines.at(-1) === '') baseLines.pop();
  const result: string[] = [];
  for (let i = 0; i <= baseLines.length; i++) {
    result.push(...(byAnchor.get(i) ?? []));
    if (i < baseLines.length) result.push(baseLines[i]!);
  }
  return result;
}
