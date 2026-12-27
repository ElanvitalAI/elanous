// CLASH-LINE-TAKES-ALL. S: the guards ask whether a line was lost. C: an answer can lose nothing and still be wrong: 12-25 one brought back
// the name of an account that main had begun to hide, another kept both versions of one check, so it ran twice. Q: which answers are never
// taken? A: a line main took out or rewrote after the branch began comes back; a line about an account, a key, a permission or money that
// main rewrote is not there word for word; one line stands twice because both sides wrote it. Such an answer goes back to a brain with the
// line, and what stays wrong is refused. Observation: the refusal names the line. Decision: the three rules. Recovery: the next brain, then a reader.
import { mergeWords } from './word-merge.js';
import { scopeCount, wordFaults } from './clash-words.js';
import { security4Hits } from '../../judge-butler/done-when.js';
import { sensitivePathKind } from '../../seat-loop/op-decide.js';

export interface Side { readonly text: string; /** `git diff -U0 base side` of this one file */ readonly patch: string }
interface Edit { readonly from: number; readonly to: number; readonly minus: string[]; readonly plus: string[] }

/** What main rewrites about these is main's word: no answer may reword it. */
const WORD_FOR_WORD = /account|mask|redact|anonym|hash|secret|token|passw|credential|key|permission|allow|den(?:y|ied)|forbid|role|owner|price|cost|usd|krw|budget|limit|amount|balance|charge|refund|consent/iu;
/** Names of code as often as rights: a line that speaks of nothing else above may carry both sides' words, when no word is disputed (CLASH-WORD-MERGE). */
const CODE_NAMES = /\b(?:keys?|roles?|owners?|limits?)\b/giu; // whole words: `apiKey` stays guarded
/** CLASH-NAMES-ONLY-DECLARED: a line that only declares (an import, a type, a field, a plain list of names) decides nothing, whatever its names
 *  speak of: 12-25 thirty clashes stopped at `redactDetails` in an import or `owner: string` in a type. A list named for a right stays guarded. */
const COMMENT = /\/\*.*?(?:\*\/|$)|\/\/.*$/gu, DECLARES = [
  /^(?:import|export)\s+(?:type\s+)?\{[^}]*\}\s+from\s+['"][^'"]+['"];?$/u, /^(?:export\s+)?type\s+\w+\s*=[^;(]*;?$/u, /^(?:export\s+)?interface\s+\w+[^=(]*$/u, /^(?:readonly\s+)?\w+\??:\s[^=(]*;\s*$/u,
], NAME_LIST = /^(?:export\s+)?const\s+(\w+)\s*=\s*\[(?:\s*'[^']*'\s*,?)*\]\s*(?:as const)?;\s*$/u;
export const onlyDeclares = (line: string): boolean => {
  const bare = line.replace(COMMENT, '').trim(), list = NAME_LIST.exec(bare)?.[1];
  return DECLARES.some(d => d.test(bare)) || (list !== undefined && !WORD_FOR_WORD.test(list));
};
/** «module name» of everything one import line takes; a name taken only as a type is not the value (`redact` as a type hides nothing) */
const taken = (line: string): string[] => {
  const m = /^import\s+(type\s+)?\{([^}]*)\}\s+from\s+(['"][^'"]+['"]);?$/u.exec(line);
  return m ? m[2]!.split(',').map(n => n.trim()).filter(Boolean).map(n => `${m[3]} ${m[1] && !/^type\s/u.test(n) ? 'type ' : ''}${n}`) : [];
};
/** CLASH-TWO-VERSIONS-ONE-LINE. S: both sides add a name to one list (an import, a plain list of names). C: each side's line is one version of the
 *  same line; 12-25 #51873 added `'p0'` and `'front'` at the same place, no word merge exists for that, so main's line lost the branch's name and
 *  every other line was «not word for word»: six brain turns, no answer could pass. Q: which one line carries both? A: main's line with the names
 *  the branch added, without those it took out. Only lines that declare and decide nothing (`onlyDeclares`): a list named for a right is not joined. */
export function joinNames(root: string, own: string, main: string): string | undefined {
  if (![root, own, main].every(onlyDeclares)) return undefined;
  const cut = (l: string) => { const m = /^(.*?[[{]\s*)([^\]}]*?)(,?\s*[\]}].*)$/u.exec(l); return m ? { head: m[1]!, names: m[2]!.split(',').map(n => n.trim()).filter(Boolean), tail: m[3]! } : undefined; };
  const r = cut(root), o = cut(own), m = cut(main);
  if (!r || !o || !m || o.head !== m.head || (o.tail !== r.tail && m.tail !== r.tail && o.tail !== m.tail)) return undefined;
  const added = o.names.filter(n => !r.names.includes(n) && !m.names.includes(n)), gone = r.names.filter(n => !o.names.includes(n));
  if (!added.length && !gone.length) return undefined;
  return `${m.head}${[...m.names.filter(n => !gone.includes(n)), ...added].join(', ')}${m.tail !== r.tail ? m.tail : o.tail}`;
}
const NEAR = 0.6; // not-policy: how much of a line two versions of it share

/** Comparing two sides of a block costs their lengths multiplied. Past this (two sides of 30,000 characters: a page of text in one line) a reader looks. */
const COMPARE_MAX = 900_000_000; // not-policy: about half a second of work
const size = (lines: readonly string[]): number => lines.reduce((n, l) => n + l.length, 0);

const tokens = (s: string): string[] => s.match(/[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]/gu) ?? [];
/** a line that says something: brackets and one-word lines repeat in every file */
const words = (l: string): number => tokens(l).filter(t => /[\p{L}\p{N}]/u.test(t)).length;
const says = (l: string): boolean => words(l) >= 2; // not-policy: two words
const countOf = (text: string): Map<string, number> => {
  const m = new Map<string, number>();
  for (const l of text.split('\n')) { const k = l.trim(); if (k) m.set(k, (m.get(k) ?? 0) + 1); }
  return m;
};
function editsOf(patch: string): Edit[] {
  const out: Edit[] = []; let e: Edit | undefined;
  for (const l of patch.split('\n')) {
    const at = /^@@ -(\d+)(?:,(\d+))? /u.exec(l);
    if (at) { const n = Number(at[2] ?? 1), from = Number(at[1]) + (n ? 0 : 1); e = { from, to: from + n, minus: [], plus: [] }; out.push(e); }
    else if (e && l.startsWith('-')) e.minus.push(l.slice(1).trim());
    else if (e && l.startsWith('+')) e.plus.push(l.slice(1).trim());
  }
  return out;
}
/** the shared part of two lines, as words in order */
function near(a: string, b: string): number {
  const x = tokens(a), y = tokens(b); if (!x.length || !y.length) return 0;
  let prev = new Array<number>(y.length + 1).fill(0);
  for (const t of x) { const row = [0]; for (let j = 1; j <= y.length; j++) row[j] = t === y[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, row[j - 1]!); prev = row; }
  return prev[y.length]! / Math.max(x.length, y.length);
}
/** the line of `minus` that `line` is a version of */
const versionOf = (line: string, minus: readonly string[]): string | undefined => minus.map(m => [near(line, m), m] as const).filter(([n]) => n >= NEAR).sort((a, b) => b[0] - a[0])[0]?.[1];

/** the name a line gives something · two lines that name two things are two lines, not two versions */
const named = (l: string): string | undefined => /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:const|let|var|function|class|interface|type|enum)\s+([\w$]+)|^['"]?([\w$-]+)['"]?\??\s*:/u.exec(l)?.slice(1).find(Boolean);
const twoNames = (a: string, b: string): boolean => { const [x, y] = [named(a), named(b)]; return !!x && !!y && x !== y; };

/** The lines of one file that are two versions of one line: the branch's, main's, and the one line that carries both when the device can write it.
 *  A line about a right, money or a secret has no joined form here: main's word stays word for word. */
export function twoVersions(own: Side, main: Side): Array<{ own: string; main: string; joined?: string }> {
  const out: Array<{ own: string; main: string; joined?: string }> = [];
  for (const e of editsOf(main.patch)) for (const x of editsOf(own.patch)) {
    if (e.from > x.to || x.from > e.to || Math.max(size(e.plus) * size(e.minus), size(x.plus) * size(x.minus)) > COMPARE_MAX) continue;
    for (const m of new Set(e.plus)) {
      const root = says(m) ? versionOf(m, e.minus) : undefined, o = root && x.minus.includes(root) ? x.plus.find(l => l !== m && !twoNames(l, m) && versionOf(l, x.minus) === root) : undefined;
      if (!root || !o || out.some(p => p.main === m)) continue;
      const right = WORD_FOR_WORD.test(m.replace(CODE_NAMES, '')) && !onlyDeclares(m), joined = right ? undefined : mergeWords(root, o, m)?.trim() ?? joinNames(root, o, m);
      out.push({ own: o, main: m, ...(joined ? { joined } : {}) });
    }
  }
  return out;
}

/** Why this text of one clashing file is not taken, one sentence per line. Empty = none of the rules. */
export function clashFaults(base: string, own: Side, main: Side, out: string): string[] {
  const b = countOf(base), o = countOf(own.text), m = countOf(main.text), r = countOf(out), faults: string[] = [];
  for (const [line, was] of b) {
    const left = m.get(line) ?? 0;
    // the branch may itself have written the line once more
    if (left < was && says(line) && (r.get(line) ?? 0) > left + Math.max(0, (o.get(line) ?? 0) - was)) faults.push(`main took out or rewrote this line and the answer brings it back: ${line}`);
  }
  const roots = new Map<Edit, Map<string, string | undefined>>();
  const rootIn = (e: Edit, line: string): string | undefined => {
    const known = roots.get(e) ?? new Map<string, string | undefined>(); roots.set(e, known);
    if (!known.has(line)) known.set(line, versionOf(line, e.minus));
    return known.get(line);
  };
  const imports = new Set([...r.keys()].flatMap(taken)), imported = (line: string): boolean => { const names = taken(line); return names.length > 0 && names.every(n => imports.has(n)); };
  const ownEdits = editsOf(own.patch), mainEdits = editsOf(main.patch);
  // A pathless diff is not evidence that a file is safe to relax.
  const path = /^\+\+\+ b\/(.+)$/mu.exec(main.patch)?.[1];
  const guarded = !path || security4Hits([path]).length > 0 || ['secret', 'security', 'money'].includes(sensitivePathKind(path) ?? '');
  const joined = (e: Edit, line: string): boolean => {
    if (size(e.plus) * size(e.minus) > COMPARE_MAX || (WORD_FOR_WORD.test(line.replace(CODE_NAMES, '')) && !onlyDeclares(line))) return false;
    const root = rootIn(e, line);
    return !!root && ownEdits.some(x => x.minus.includes(root) && size(x.plus) * size(x.minus) <= COMPARE_MAX && x.plus.some(l => {
      const both = rootIn(x, l) === root ? mergeWords(root, l, line)?.trim() ?? joinNames(root, l, line) : undefined;
      return !!both && r.has(both);
    }));
  };
  for (const e of mainEdits) if (e.minus.length) for (const line of e.plus) {
    // Do not impose new checks on lines the old rule already accepted.
    if (!WORD_FOR_WORD.test(line) || !says(line) || r.has(line) || imported(line) || joined(e, line)) continue;
    let checked = false;
    if (!guarded && size(e.plus) * size(e.minus) <= COMPARE_MAX) {
      const root = rootIn(e, line);
      const branch = root && ownEdits.filter(x => e.from <= x.to && x.from <= e.to && x.minus.includes(root) && size(x.plus) * size(x.minus) <= COMPARE_MAX)
        .flatMap(x => x.plus.filter(l => l !== line && !twoNames(l, line) && rootIn(x, l) === root))[0];
      // Right-named declarations such as ALLOWED_ROLES are not ordinary lists.
      if (root && branch && !/^(?:export\s+)?const\s+\w*(?:allow|permission|role|limit)\w*\s*=/iu.test(line)) {
        const candidates = [...r.keys()].filter(l => !twoNames(l, line) && (near(l, line) >= NEAR || near(l, branch) >= NEAR));
        const results = (candidates.length ? candidates : ['']).map(l => wordFaults(root, branch, line, l));
        if (results.every(v => v !== undefined)) {
          checked = true;
          faults.push(...results.filter((v): v is string[] => !!v).sort((a, b) => a.length - b.length)[0]!);
        }
      }
    }
    if (!checked) faults.push(`main rewrote this line and it must stay word for word: ${line}`);
  }
  // CLASH-REMOVED-LINE-REWRITTEN (#52011): main took a line out and wrote no version of it; the branch's own version of that line keeps it alive
  for (const e of mainEdits) for (const x of ownEdits) {
    if (e.from > x.to || x.from > e.to || Math.max(size(e.plus) * size(e.minus), size(x.plus) * size(x.minus)) > COMPARE_MAX) continue;
    for (const old of new Set(e.minus)) {
      if (!says(old) || m.has(old) || !x.minus.includes(old) || e.plus.some(l => rootIn(e, l) === old)) continue;
      const mine = (l: string | undefined): l is string => !!l && l !== old && r.has(l) && !b.has(l) && !m.has(l);
      // a line rewritten beyond likeness is known by its place: as many lines came as went, and it stands where the old one stood (CLASH-REMOVED-LINE-FAR-REWRITE)
      const there = x.minus.length === x.plus.length ? x.plus[x.minus.indexOf(old)] : undefined;
      const kept = x.plus.find(l => mine(l) && rootIn(x, l) === old) ?? (mine(there) && says(there) && !rootIn(x, there) ? there : undefined);
      if (kept) faults.push(`main took out this line and the answer keeps a rewritten form of it: ${kept}`);
    }
  }
  for (const e of mainEdits) for (const x of ownEdits) {
    if (e.from > x.to || x.from > e.to) continue;
    const work = Math.max(size(e.plus) * size(e.minus), size(x.plus) * size(x.minus));
    if (work > COMPARE_MAX) { faults.push(`needs a reader, the lines both sides rewrote are too long to compare (from line ${e.from})`); continue; }
    for (const line of new Set(e.plus)) {
      // two entries of a list may share a short line, so only a longer one counts as written twice
      if (words(line) > 2 && x.plus.includes(line) && scopeCount(out, line) > Math.max(scopeCount(own.text, line), scopeCount(main.text, line))) { faults.push(`both sides added this line and it stands twice: ${line}`); continue; }
      const root = says(line) && r.has(line) && !b.has(line) ? rootIn(e, line) : undefined;
      const twin = root && x.minus.includes(root) ? x.plus.find(l => l !== line && !twoNames(l, line) && !b.has(l) && !m.has(l) && r.has(l) && rootIn(x, l) === root) : undefined;
      if (twin) faults.push(`two versions of one line are both kept, write one line that does both: ${line} | ${twin}`);
    }
  }
  return [...new Set(faults)];
}
