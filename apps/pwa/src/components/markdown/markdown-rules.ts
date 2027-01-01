// The rules of a Markdown file that the viewer and the editor share. Pure: no React and no page.
// A file is only changed where somebody edited it: line ends, spaces and signs of every other line stay byte for byte.
import type { ChangeSet, Text } from '@codemirror/state';

/* ── the file ── */
/** How the file was written, kept beside the text the editor works with. `ends[i]` stands behind line i + 1. */
export interface FileShape { readonly mark: string; readonly ends: readonly string[]; readonly usual: string }

export function openText(raw: string): { text: string; shape: FileShape } {
  const mark = raw.startsWith('\ufeff') ? '\ufeff' : '';
  const body = raw.slice(mark.length), ends = body.match(/\r\n|\r|\n/gu) ?? [];
  const count = (end: string) => ends.filter((one) => one === end).length;
  const usual = ['\n', '\r\n', '\r'].reduce((best, end) => (count(end) > count(best) ? end : best));
  return { text: ends.length === count('\n') ? body : body.replace(/\r\n|\r/gu, '\n'), shape: { mark, ends, usual } };
}

/** The file as it is written: `before` is the text that was opened, `changes` leads from it to `now`. */
export function fileText(shape: FileShape, before: Text, changes: ChangeSet, now: Text): string {
  if (shape.ends.every((end) => end === shape.usual)) return shape.mark + now.sliceString(0, now.length, shape.usual);
  // Mixed line ends: a line end that nobody touched keeps its own.
  const kept: { from: number; to: number; shift: number }[] = [];
  changes.iterGaps((posA, posB, length) => { kept.push({ from: posB, to: posB + length, shift: posA - posB }); });
  let out = shape.mark, at = 0;
  for (let n = 1; n <= now.lines; n++) {
    const line = now.line(n);
    out += line.text;
    if (n === now.lines) break;
    while (kept[at] && kept[at]!.to <= line.to) at++;
    const gap = kept[at];
    out += gap && gap.from <= line.to ? shape.ends[before.lineAt(line.to + gap.shift).number - 1] ?? shape.usual : shape.usual;
  }
  return out;
}

/* ── what stands in the text ── */
export interface Heading { readonly level: number; readonly text: string; /** Counted from 0. */ readonly line: number }
export interface Block { readonly kind: 'front' | 'code' | 'mermaid' | 'table' | 'callout'; /** First and last line, counted from 1. */ readonly from: number; readonly to: number }
export interface Outline { readonly headings: readonly Heading[]; readonly blocks: readonly Block[] }

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/u;
const RULE_ROW = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/u;
const NEW_BLOCK = /^\s{0,3}(?:#{1,6}\s|>|`{3,}|~{3,}|(?:[-*_]\s*){3,}$)/u;

export function readOutline(lines: Iterable<string>): Outline {
  const all = Array.isArray(lines) ? lines as string[] : [...lines];
  const headings: Heading[] = [], blocks: Block[] = [];
  let i = 0;
  if (all[0]?.trimEnd() === '---') {
    const end = all.findIndex((line, at) => at > 0 && line.trimEnd() === '---');
    if (end > 0) { blocks.push({ kind: 'front', from: 1, to: end + 1 }); i = end + 1; }
  }
  for (; i < all.length; i++) {
    const line = all[i]!;
    const fence = FENCE.exec(line);
    if (fence && !(fence[1]![0] === '`' && fence[2]!.includes('`'))) {
      const closes = new RegExp(`^\\s*${fence[1]![0]}{${fence[1]!.length},}\\s*$`, 'u');
      let end = i + 1;
      while (end < all.length && !closes.test(all[end]!)) end++;
      const last = Math.min(end, all.length - 1);
      blocks.push({ kind: end < all.length && fence[2]!.trim().split(/\s/u)[0] === 'mermaid' ? 'mermaid' : 'code', from: i + 1, to: last + 1 });
      i = last;
      continue;
    }
    if (/^\s{0,3}>\s*\[![^\]]+\]/u.test(line)) {
      let end = i;
      while (end + 1 < all.length && /^\s{0,3}>/u.test(all[end + 1]!)) end++;
      blocks.push({ kind: 'callout', from: i + 1, to: end + 1 });
      i = end;
      continue;
    }
    const next = all[i + 1];
    if (next !== undefined && line.includes('|') && next.includes('-') && RULE_ROW.test(next) && !/^\s{0,3}(?:[-*+]|\d+[.)])\s/u.test(line) && cellsOf(line).length === cellsOf(next).length) {
      let end = i + 1;
      while (end + 1 < all.length && all[end + 1]!.trim() !== '' && !NEW_BLOCK.test(all[end + 1]!)) end++;
      blocks.push({ kind: 'table', from: i + 1, to: end + 1 });
      i = end;
      continue;
    }
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+?)\s*$/u.exec(line);
    if (heading) headings.push({ level: heading[1]!.length, text: heading[2]!.replace(/\s+#+$/u, ''), line: i });
  }
  return { headings, blocks };
}

/** Where the words of a line begin: behind the signs of a quote, a heading or a list. */
export const firstWord = (line: string): number => /^\s*(?:>\s?)*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?/u.exec(line)![0].length;

/** The words of a heading without its signs, for the list at the side. */
export const plainHeading = (text: string): string => text
  .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/gu, (_all, target: string, alias?: string) => alias ?? target)
  .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1').replace(/(\*\*|__|~~|`)(.+?)\1/gu, '$2').replace(/\\([\\`*_{}[\]()#+.!|~-])/gu, '$1').trim();

/** The address of a heading as GitHub makes it: «## 0. 한 줄 ⊕ 우산» → «0-한-줄--우산». */
export const headingAddress = (text: string): string => plainHeading(text).toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '').replace(/\s/gu, '-');

/** The line of the heading that `ref` names: by its address, or by its words as Obsidian writes them. */
export function findHeading(headings: readonly Heading[], ref: string): Heading | undefined {
  let said = ref.replace(/^#+/u, '');
  try { said = decodeURIComponent(said); } catch { /* as written */ }
  const [, words = '', number] = /^(.*?)(?:-(\d+))?$/u.exec(headingAddress(said)) ?? [];
  const same = (address: string) => headings.filter((one) => headingAddress(one.text) === address);
  return same(headingAddress(said))[0] ?? (number ? same(words)[Number(number)] : undefined);
}

/* ── links ── */
/** A link in the document at `from` to another file of the same folder tree: its path there. Undefined: not such a link, or it leaves the tree. */
export function linkedPath(from: string, href: string): { path: string; ref?: string } | undefined {
  if (!href || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(href)) return;
  const [address = '', ref] = href.split('#');
  let said = address.split('?')[0]!;
  try { said = decodeURIComponent(said); } catch { /* as written */ }
  if (!said) return { path: from, ...(ref ? { ref } : {}) };
  const parts = said.startsWith('/') ? [] : from.split('/').slice(0, -1);
  for (const part of said.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.pop() === undefined) return;
  }
  return { path: parts.join('/'), ...(ref ? { ref } : {}) };
}

/* ── tables ── */
export interface Cell { readonly from: number; readonly to: number }
/** Where the text of each cell stands in its line, without the spaces around it. A `\|` belongs to the text. */
export function cellsOf(line: string): Cell[] {
  const bars: number[] = [];
  for (let i = 0; i < line.length; i++) { if (line[i] === '\\') i++; else if (line[i] === '|') bars.push(i); }
  const start = line.length - line.trimStart().length, end = line.trimEnd().length;
  const edges = [...(bars[0] === start && bars.length ? [] : [start - 1]), ...bars, ...(bars.at(-1) === end - 1 && bars.length && bars.length + (bars[0] === start ? 0 : 1) > 1 ? [] : [end])];
  return edges.slice(1).map((to, i) => {
    const from = edges[i]! + 1, text = line.slice(from, to), empty = text.trim() === '';
    return empty ? { from: from + (text ? 1 : 0), to: from + (text ? 1 : 0) } : { from: from + text.length - text.trimStart().length, to: from + text.trimEnd().length };
  });
}
/** What the person sees and types in a cell, and how it stands in the file. */
export const cellShown = (text: string): string => text.replace(/<br\s*\/?>/giu, '\n').replace(/\\\|/gu, '|');
export const cellWritten = (text: string): string => text.trim().replace(/\\?\|/gu, '\\|').replace(/\s*\r?\n\s*/gu, '<br>');

export interface LineEdit { /** The line in the table, counted from 0. */ readonly line: number; readonly from: number; readonly to: number; readonly text: string }
/** One cell gets another text. Only this cell of this line changes; a row that is too short gets the cells before it. */
export function setCell(lines: readonly string[], line: number, column: number, shown: string): LineEdit | undefined {
  const text = lines[line]!, cells = cellsOf(text), cell = cells[column], written = cellWritten(shown);
  if (cell) return text.slice(cell.from, cell.to) === written ? undefined : { line, from: cell.from, to: cell.to, text: written };
  if (!written) return;
  const closed = text.trimEnd().endsWith('|'), end = text.trimEnd().length;
  return { line, from: end, to: text.length, text: `${closed ? '' : ' |'}${' |'.repeat(column - cells.length)} ${written} |` };
}
/** An empty row behind `line` (the header: behind the row of signs). `line` is counted from 0 in the table. */
export const newRow = (lines: readonly string[], line: number): { after: number; text: string } =>
  ({ after: Math.max(1, line), text: `|${'  |'.repeat(Math.max(1, cellsOf(lines[0]!).length))}` });
/** An empty column behind `column`, one edit for each line. */
export const newColumn = (lines: readonly string[], column: number): LineEdit[] => lines.flatMap((text, line) => {
  const cells = cellsOf(text), cell = cells[column];
  if (!cell) return [];
  const bar = text.indexOf('|', cell.to), at = bar < 0 ? text.trimEnd().length : bar;
  return [{ line, from: at, to: at, text: bar < 0 ? (line === 1 ? ' | --- |' : ' |  |') : line === 1 ? '| --- ' : '|  ' }];
});
export const withoutColumn = (lines: readonly string[], column: number): LineEdit[] => lines.flatMap((text, line) => {
  const cells = cellsOf(text), cell = cells[column];
  if (!cell || cells.length < 2) return [];
  const before = text.lastIndexOf('|', cell.from - 1), after = text.indexOf('|', cell.to);
  if (before >= 0) return [{ line, from: before, to: after < 0 ? text.length : after, text: '' }];
  return [{ line, from: 0, to: after + 1, text: '' }];
});

/* ── the facts on top (front matter) ── */
export interface Fact { readonly line: number; readonly name: string; /** What the person sees and types. */ readonly shown: string; readonly from: number; readonly to: number; readonly kind: 'text' | 'list' }
/** One fact per line, or undefined when the block holds more than plain facts: then it is shown as it is written. `lines` has both «---». */
export function factsOf(lines: readonly string[]): Fact[] | undefined {
  const out: Fact[] = [];
  for (let line = 1; line < lines.length - 1; line++) {
    const text = lines[line]!, seen = /^([^\s:#-][^:]*):(?:[ \t]+(.*?))?[ \t]*$/u.exec(text);
    if (text.trim() === '') continue;
    const raw = seen?.[2] ?? '';
    if (!seen || /^[|>&*!{@`%]/u.test(raw) || / #/u.test(raw)) return;
    if (raw === '' && /^\s+\S|^-\s/u.test(lines[line + 1] ?? '')) return;
    const from = raw ? text.indexOf(raw, seen[1]!.length + 1) : text.length, place = { line, name: seen[1]!.trim(), from, to: raw ? from + raw.length : text.length };
    if (raw.startsWith('[')) {
      if (!/^\[[^[\]{}"']*\]$/u.test(raw)) return;
      out.push({ ...place, kind: 'list', shown: raw.slice(1, -1).trim() });
    } else if (/^["']/u.test(raw)) {
      let shown: unknown;
      try { shown = raw.startsWith('"') ? JSON.parse(raw) : /^'(?:[^']|'')*'$/u.test(raw) ? raw.slice(1, -1).replace(/''/gu, "'") : undefined; } catch { return; }
      if (typeof shown !== 'string' || /[\r\n]/u.test(shown)) return;
      out.push({ ...place, kind: 'text', shown });
    } else out.push({ ...place, kind: 'text', shown: raw });
  }
  return out.length ? out : undefined;
}
/** One fact gets another value; its name and every other line stay. */
export function setFact(lines: readonly string[], line: number, shown: string): LineEdit | undefined {
  const fact = factsOf(lines)?.find((one) => one.line === line), text = lines[line]!, said = shown.replace(/\s*\r?\n\s*/gu, ' ').trim();
  if (!fact || said === fact.shown.trim()) return;
  const quoted = text[fact.from] === '"' || text[fact.from] === "'", odd = /^[\s|>&*!{}[\]@`%"'#,?-]|: |:$| #/u.test(said) && !/^-?\d/u.test(said);
  const written = fact.kind === 'list' ? `[${said.replace(/[[\]{}"']/gu, '')}]` : said && (quoted || odd) ? JSON.stringify(said) : said;
  return { line, from: fact.from, to: fact.to, text: /:$/u.test(text.slice(0, fact.from)) && written ? ` ${written}` : written };
}
