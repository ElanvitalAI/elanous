// A words piece is checked against the named tree, not the body's working folder.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, withOpsValues } from '../ops-values/reader.js';

const policy = () => withOpsValues('grid-evidence.yaml', parse(readFileSync(join(policiesDir(), 'grid-evidence.yaml'), 'utf8'))) as { min_line_chars: number; max_answer_chars: number; max_skill_chars: number };
export const answerLimit = () => policy().max_answer_chars;
/** The most that the skills of one body may take of its goal. */
export const skillLimit = () => policy().max_skill_chars;
export const hasCommit = (repo: string, commit: string) => spawnSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: repo }).status === 0;
/** `file:12`, `file:12:`, `file:12-15`, with or without quotation marks around it. */
const PLACE = /(?:^|[\s`"'(])([\w@()./-]+):(\d+)(?:-\d+)?(?=[\s`"',;:).]|$)/gu;
const MOVED_LINE_CHARS = 20; // not-policy: a shorter line, such as a brace, may stand anywhere; a quote this long names its own place
const linesAt = (repo: string, commit: string, path: string): string[] | null => { const r = spawnSync('git', ['show', `${commit}:${path}`], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 26 }); return r.status === 0 ? r.stdout.split(/\r?\n/u).map(l => l.trim()) : null; };
/** A-QUOTE-WITH-ESCAPED-TICKS (12-29: a right answer was thrown away. A body put a line between backticks and wrote the ones inside it as \`). Whoever writes so quotes the same line. */
const bare = (quote: string): string => quote.replaceAll('\\`', '`');
/** A line of the source may itself hold the two signs \\n. Where the line breaks of an answer were written so, they were turned into real ones, inside that quote too: the same quote (12-29: a checker's right answer failed twice). */
const holds = (after: string, line: string): boolean => [line, line.replaceAll('\\n', '\n')].some(l => after.includes(l) || bare(after).includes(l));
/** GRID-READER-SEES-THE-SOURCE: a body quoted the right line word for word under a number that was one off, and a right answer was thrown away (12-28). A
 *  quote that stands in the named file exactly once says itself where it is, so its number is put right. Other words, a short line and one that stands
 *  there twice keep the number they came with, and answerEvidence refuses it. */
export function rightPlaces(repo: string, commit: string, by: string): string {
  const places = [...by.matchAll(PLACE)]; let out = '', from = 0;
  for (let i = 0; i < places.length; i++) {
    const m = places[i]!, path = m[1]!, stop = places[i + 1]?.index ?? by.length, after = by.slice(m.index! + m[0].length, stop);
    if (path.startsWith('/') || path.split('/').some(p => p === '.' || p === '..')) continue;
    const lines = linesAt(repo, commit, path); if (!lines) continue;
    const there = lines[Number(m[2]) - 1]; if (there && holds(after, there)) continue;
    const quoted = lines.flatMap((l, n) => l.length >= MOVED_LINE_CHARS && holds(after, l) ? [n] : []), longest = quoted.filter(n => !quoted.some(o => o !== n && lines[o] !== lines[n] && lines[o]!.includes(lines[n]!)));
    // One line, or a few that follow each other.
    if (!longest.length || longest.some((n, k) => k > 0 && n !== longest[k - 1]! + 1) || new Set(longest.map(n => lines[n])).size !== longest.length || longest.some(n => lines.filter(l => l === lines[n]).length > 1)) continue;
    out += by.slice(from, m.index!) + m[0].replace(/:\d+(?:-\d+)?/u, `:${longest[0]! + 1}`); from = m.index! + m[0].length;
  }
  return out + by.slice(from);
}
/** `asks` = the words of the condition. A commit alone shows only that it is in the history, so it answers only a condition that names it. */
export function answerEvidence(repo: string, commit: string, by: string | undefined, asks: string): string | null {
  if (!by) return 'no evidence';
  const places = [...by.matchAll(PLACE)];
  if (places.length) {
    for (let i = 0; i < places.length; i++) {
      const m = places[i]!, path = m[1]!, place = `${path}:${m[2]}`;
      if (path.startsWith('/') || path.split('/').some(p => p === '.' || p === '..')) return `cannot look up ${place}`;
      const r = spawnSync('git', ['show', `${commit}:${path}`], { cwd: repo, encoding: 'utf8' });
      if (r.status !== 0) return `cannot look up ${place}`;
      const actual = r.stdout.split(/\r?\n/u)[Number(m[2]) - 1]?.trim();
      const after = by.slice(m.index! + m[0].length, places[i + 1]?.index ?? by.length);
      if (!actual || actual.length < policy().min_line_chars || !holds(after, actual)) return `quote does not match ${place}; there: ${JSON.stringify(actual ?? '(no line)')}`;
    }
    return null;
  }
  const hash = /(?:^|\s)([0-9a-f]{40})(?:\s|$)/u.exec(by)?.[1];
  if (hash && !(asks.match(/\b[0-9a-f]{8,40}\b/gu) ?? []).some(named => hash.startsWith(named))) return 'cannot look up a commit the condition does not name; quote the line instead';
  if (hash) return spawnSync('git', ['merge-base', '--is-ancestor', hash, commit], { cwd: repo }).status === 0 ? null : 'commit is not in the checkout history';
  return 'no followable evidence';
}
/** The same words, however the answer was written down: line breaks, `\\n` and quotation marks may be escaped once or twice in it. */
const spaceless = (t: string): string => t.replace(/\\+n/gu, '').replace(/\\+(?=[`'"])/gu, '').replace(/\s+/gu, '');
const says = (text: string, line: string): boolean => spaceless(text).includes(spaceless(line));
/** Pieces of code that a text gives as a quotation: between backticks or in a block, and a rest of a line after `file:12:` that reads like code. A name or a few words are no quotation. */
const codeIn = (text: string): string[] => [...text.split(/`+(?:ts|yaml|js)?\n?/u), ...[...text.matchAll(/^\s*[:—-]\s*((?:const|let|if|return|export|await|for|while|function)\b[^\n]*[;{}),])\s*$/gmu)].map(m => m[1]!)]
  .flatMap(t => t.split(/\n|\.{3}|…/u)).map(t => t.replace(/^[\s>|]+/u, '').trim()).filter(t => t.length >= MOVED_LINE_CHARS && /[;{}]|\w\(|=>|===/u.test(t) && !/^(?:[a-z][\w-]* ){4}/iu.test(t));
/** What is wrong with the lines an answer quotes, or null. An answer that names no place is not judged here. The answer may be a text inside JSON. A person's answer has no fixed form: it
 *  names a file by its short name, puts the place behind the quotation, or names a line without quoting it. None of that is a mistake (12-29: 7 of 14 right answers would have been called
 *  not confirmed). A mistake is a file or a line that is not there, a quoted line that stands elsewhere, and a quotation that stands in none of the files the answer names. */
export function wrongQuote(repo: string, commit: string, answer: string): string | null {
  const text = rightPlaces(repo, commit, answer.replaceAll('\\n', '\n').replaceAll('\\"', '"')), places = [...text.matchAll(PLACE)].map(m => ({ name: m[1]!.replace(/^\(/u, ''), line: Number(m[2]), from: m.index!, to: m.index! + m[0].length }));
  let tree: string[] | undefined; const files = new Map<string, string[] | null>();
  const read = (name: string): string[] | null | undefined => {
    if (name.startsWith('/') || name.split('/').some(p => p === '.' || p === '..')) return null;
    if (!files.has(name)) {
      let lines = linesAt(repo, commit, name);
      if (!lines) { tree ??= spawnSync('git', ['ls-tree', '-r', '--name-only', commit], { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 28 }).stdout.split('\n'); const same = tree.filter(f => f.endsWith(`/${name}`)); if (same.length > 1) return undefined; lines = same[0] ? linesAt(repo, commit, same[0]) : null; }
      files.set(name, lines);
    }
    return files.get(name);
  };
  const known = places.map(p => ({ ...p, lines: read(p.name) })), sources = known.map(k => k.lines), named = (lines: string[], n: number) => known.some(k => k.lines === lines && Math.abs(k.line - 1 - n) <= 1);
  for (const [i, p] of known.entries()) {
    const place = `${p.name}:${p.line}`; if (p.lines === undefined) continue;   // several files have that name: nobody can say which one is meant
    if (!p.lines) return `cannot look up ${place}`;
    const there = p.lines[p.line - 1]; if (there === undefined) return `quote does not match ${place}; the file has ${p.lines.length} lines`;
    const after = text.slice(p.to, known[i + 1]?.from), before = text.slice(known[i - 1]?.to ?? 0, p.from); if (there && (says(after, there) || says(before, there))) continue;
    const code = codeIn(after), moved = p.lines.findIndex((l, n) => l.length >= MOVED_LINE_CHARS && says(after, l) && !named(p.lines!, n) && p.lines!.indexOf(l) === p.lines!.lastIndexOf(l));
    if (moved >= 0) return `quote does not match ${place}; it stands in line ${moved + 1}`;
    const strange = code.find(c => { const q = spaceless(c); return !sources.some(s => !s || s.some(l => { const t = spaceless(l); return t.includes(q) || t.length >= MOVED_LINE_CHARS && q.includes(t); })); });
    if (strange) return `quote does not match ${place}; there: ${JSON.stringify(there.slice(0, 300))}`;
  }
  return null;
}
/** The check a pattern can have measured without a caller of its own (generator-verifier, UNION-SPEC). Any other name needs one. */
export const QUOTES_STAND = 'quotes-stand';
/** Measures the checks of a pattern the way a captain measures an answer in words: each `file:line` of the result, with its quote, is looked up in the commit the folder stands on. */
export function gridCheck(repo: string) {
  return async (check: string, result: string): Promise<{ status: 'passed' | 'failed' | 'not checked'; evidence: string }> => {
    if (check !== QUOTES_STAND) return { status: 'not checked', evidence: `nothing here measures «${check}»; without a caller of its own only «${QUOTES_STAND}» is measured` };
    const at = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }), commit = at.stdout?.trim();
    if (at.status !== 0 || !commit) return { status: 'not checked', evidence: 'this folder is no checkout of a repository' };
    const text = result.replaceAll('\\n', '\n'), wrong = answerEvidence(repo, commit, rightPlaces(repo, commit, text), '');
    return wrong ? { status: 'failed', evidence: `${wrong}. Write each place as path:line, followed by the whole line that stands there.` } : { status: 'passed', evidence: `each quoted place stands in ${commit}` };
  };
}
