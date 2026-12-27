/**
 * SMART-MERGE ③ conflict resolution ladder — runs on a worktree that stopped with conflicts (merge or rebase step).
 *
 *   (a) rerere      the merge/rebase runs with rerere on (`RERERE_ARGS`) — recorded resolutions replay before we look.
 *   (b) structural  per conflict hunk (diff3 markers): both sides only insert → union — by BLOCK for code / YAML
 *                   (`blockAppendUnion` · whole statements, test blocks, keys · same key written differently → no union)
 *                   and by line only for line-record files (.md · .tsv · `mergeAppendOnly`) · one-line list/regex/registry
 *                   where both sides insert at a point → both insertions · import-only hunks → import union.
 *                   Every resolved file must parse (`validSyntax`: JS/TS via Bun.Transpiler · JSON / YAML) — an
 *                   unparsable result is not a resolution: the file goes on to (c) with its original hunks.
 *   (c) LLM capsule only the remaining hunks, through the existing hunk resolver (`resolveConflictByHunks` /
 *                   `defaultLlmResolve`) with the model picked by difficulty — async, so the land tick launches it as a
 *                   detached capsule (`eln land smart-merge <pr> --llm`); the tests decide afterwards (pregate on the
 *                   new head before any land).
 *   (d) card        whatever is left, with the exact hunks.
 * Never drops a side wholesale: every structural rule keeps both sides' lines; the revert guard checks the final tree.
 * Every file goes through the same ladder (CEO 11-27 10:3x — no security special-casing; same-host federation is trusted).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parseDocument, stringify as stringifyYaml } from 'yaml';
import type { GitRun } from '../../git-fs/smart-run.js';
import { mergeAppendOnly } from './append-merge.js';
import { blockAppendUnion, scanCode, unionModeFor } from './block-union.js';
import { hasLadderConflictMarkers } from './conflict-markers.js';
import { isRegistryFile, ledgerMaps, mergeRegistry } from './registry-merge.js';
import ts from 'typescript';
import { exportListPolicies, guardExportList } from './export-list-guard.js';
import { mergeJson, structuredPath, validStructured } from './structured-merge.js';
import { validSyntax } from './syntax-check.js';

/**
 * `-c` flags every smart-merge merge / cherry-pick runs with: rerere REPLAYS recorded resolutions (autoUpdate stages them),
 * diff3 markers for the ladder. Recorded resolutions come from hands resolving in worktrees of the same repository
 * (shared rr-cache; `git config rerere.enabled true` on the repo) — the smart-merge never records its own (structural or
 * LLM) resolutions: `forgetOwnResolutions` runs before every commit, so a dry run, a guard refusal or a resolution the
 * tests later reject is never replayed.
 */
export const RERERE_ARGS = ['-c', 'rerere.enabled=true', '-c', 'rerere.autoUpdate=true', '-c', 'merge.conflictStyle=diff3'] as const;
/** Commits after a resolution run with rerere off. */
export const NO_RERERE_ARGS = ['-c', 'rerere.enabled=false'] as const;
/** Drop rerere's bookkeeping for the current stop (preimages without postimage) so nothing of ours is recorded later. */
export const forgetOwnResolutions = (git: GitRun): void => { git(['-c', 'rerere.enabled=true', 'rerere', 'clear']); };

export interface Hunk { start: number; end: number; ours: string[]; base: string[]; theirs: string[] }
/** `clash` = a named definition whose meaning differs across both sides — the author's rework case. */
export interface FileConflict { path: string; text: string; hunks: Hunk[]; clash?: { keys: string[]; lines: string[] } }
export type HunkRule = 'append-union' | 'inline-insert' | 'import-union' | 'json-structural' | 'yaml-flow-map' | 'registry-structural'
  // REPAIR-LANE (landing-heal · policy.yaml repair_lane): generated file from main · main-deleted retired path · main-wins version key
  | 'repair-take-main' | 'repair-main-deleted' | 'repair-main-wins-key';

const YAML_FLOW_MAP_LINE = /^(\s*-\s*)\{(.+)\}(\s*(?:#.*)?)$/;
const YAML_MISSING = Symbol('yaml-missing');

function parseYamlFlowMap(inner: string): Record<string, unknown> | null {
  try {
    const doc = parseDocument(`{${inner}}`, { uniqueKeys: true });
    if (doc.errors.length) return null;
    const val: unknown = doc.toJS();
    if (!val || typeof val !== 'object' || Array.isArray(val)) return null;
    return val as Record<string, unknown>;
  } catch { return null; }
}

/**
 * Comment-preserving 3-way key merge for single-line YAML flow-mapping list items
 * (e.g. `graphs/policies/liaison-map.yaml`: `- { stage: ..., owner: ..., kpi: ... } # note`).
 * Fail-closed: returns null if any key is edited differently by both sides or either side fails YAML parse.
 */
export function mergeYamlFlowMapLine(base: string, ours: string, theirs: string): string | null {
  const bm = YAML_FLOW_MAP_LINE.exec(base);
  const om = YAML_FLOW_MAP_LINE.exec(ours);
  const tm = YAML_FLOW_MAP_LINE.exec(theirs);
  if (!bm || !om || !tm || bm[1] !== om[1] || bm[1] !== tm[1]) return null;
  const bObj = parseYamlFlowMap(bm[2]!);
  const oObj = parseYamlFlowMap(om[2]!);
  const tObj = parseYamlFlowMap(tm[2]!);
  if (!bObj || !oObj || !tObj) return null;
  const bTail = bm[3] ?? ''; const oTail = om[3] ?? ''; const tTail = tm[3] ?? '';
  let tail: string;
  if (oTail === tTail) tail = oTail;
  else if (oTail === bTail) tail = tTail;
  else if (tTail === bTail) tail = oTail;
  else return null;
  const keys = [...new Set([...Object.keys(oObj), ...Object.keys(tObj), ...Object.keys(bObj)])];
  const merged: Record<string, unknown> = Object.create(null);
  for (const k of keys) {
    const bv: unknown = Object.hasOwn(bObj, k) ? bObj[k] : YAML_MISSING;
    const ov: unknown = Object.hasOwn(oObj, k) ? oObj[k] : YAML_MISSING;
    const tv: unknown = Object.hasOwn(tObj, k) ? tObj[k] : YAML_MISSING;
    let chosen: unknown;
    if (isDeepStrictEqual(ov, tv)) chosen = ov;
    else if (isDeepStrictEqual(bv, ov)) chosen = tv;
    else if (isDeepStrictEqual(bv, tv)) chosen = ov;
    else return null;
    if (chosen !== YAML_MISSING) Object.defineProperty(merged, k, { value: chosen, enumerable: true, writable: true, configurable: true });
  }
  const rendered = stringifyYaml(merged, { collectionStyle: 'flow', lineWidth: 0, singleQuote: true }).trim();
  if (!rendered.startsWith('{') || !rendered.endsWith('}') || rendered.includes('\n')) return null;
  return `${bm[1]}${rendered}${tail}`;
}
export interface LadderResult {
  resolved: Array<{ path: string; rule: HunkRule | 'rerere' | 'llm'; gone?: string[] }>;
  remaining: FileConflict[];
}

/** diff3 conflict hunks of a file (null = unbalanced markers or a hunk without a base section). */
export function parseDiff3(text: string): Hunk[] | null {
  const lines = text.split('\n');
  const hunks: Hunk[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!/^<{7}(?: |$)/.test(lines[i]!)) { i++; continue; }
    const start = i; const ours: string[] = []; const base: string[] = []; const theirs: string[] = [];
    let part: 'ours' | 'base' | 'theirs' = 'ours'; let sawBase = false;
    for (i++; i < lines.length; i++) {
      const l = lines[i]!;
      if (/^\|{7}(?: |$)/.test(l) && part === 'ours') { part = 'base'; sawBase = true; continue; }
      if (/^={7}$/.test(l) && part === 'base') { part = 'theirs'; continue; }
      if (/^>{7}(?: |$)/.test(l) && part === 'theirs') break;
      if (/^(<{7}|={7}|>{7})/.test(l)) return null;
      (part === 'ours' ? ours : part === 'base' ? base : theirs).push(l);
    }
    if (i >= lines.length || !sawBase) return null;
    hunks.push({ start, end: i, ours, base, theirs });
    i++;
  }
  return hunks;
}

const block = (ls: readonly string[]) => (ls.length ? `${ls.join('\n')}\n` : '');

/** Single-line insertion of `changed` relative to `base`: [position in base, inserted text] · null if not a pure insertion. */
function inlineInsertion(base: string, changed: string): [number, string] | null {
  if (changed.length <= base.length) return null;
  let p = 0;
  while (p < base.length && base[p] === changed[p]) p++;
  let s = 0;
  while (s < base.length - p && base[base.length - 1 - s] === changed[changed.length - 1 - s]) s++;
  if (p + s !== base.length) return null;
  const ins = changed.slice(p, changed.length - s);
  // The same insertion can sit at several points (`'s|mart-merge', 's|upervisors'`): slide it left to the first
  // alignment where it is a whole list item (`'smart-merge', ` before `'supervisors'`).
  for (let k = 0; k <= Math.min(p, ins.length); k++) {
    if (k > 0 && base.slice(p - k, p) !== ins.slice(ins.length - k)) break;
    const cand = k ? ins.slice(ins.length - k) + ins.slice(0, ins.length - k) : ins;
    if (LIST_ITEM.test(cand)) return [p - k, cand];
  }
  return [p, ins];
}

const LIST_ITEM = /^(?:,\s*|\|)[\w'"`@$./:-]+[\w'"`)\]]*$|^[\w'"`@$./:-]+[\w'"`]*(?:,\s*|\|)$/;
const IMPORT_LINE = /^\s*(import|export)\s.*\bfrom\s+['"][^'"]+['"];?\s*$|^\s*import\s+['"][^'"]+['"];?\s*$/;
const NAMED = /^\s*import\s+(type\s+)?\{([^}]*)\}\s+from\s+(['"][^'"]+['"]);?\s*$/;

/**
 * Three-way union of two import blocks: what either side added is kept, what either side removed from the base stays
 * removed (named specifiers per module merged into one line; identical lines once).
 */
export function importUnion(theirs: readonly string[], ours: readonly string[], base: readonly string[] = []): string[] | null {
  const all = [...theirs, ...ours];
  if (!all.every(l => IMPORT_LINE.test(l) || !l.trim())) return null;
  const namesOf = (lines: readonly string[]) => {
    const m = new Map<string, Set<string>>();
    for (const l of lines) { const x = NAMED.exec(l); if (x) { const k = `${x[1] ? 'type ' : ''}${x[3]}`; const set = m.get(k) ?? new Set<string>(); for (const n of x[2]!.split(',').map(y => y.trim()).filter(Boolean)) set.add(n); m.set(k, set); } }
    return m;
  };
  const bN = namesOf(base); const oN = namesOf(ours); const tN = namesOf(theirs);
  const dropped = (k: string, n: string) => !!bN.get(k)?.has(n) && (!oN.get(k)?.has(n) || !tN.get(k)?.has(n));
  const lineDropped = (l: string) => base.includes(l) && (!ours.includes(l) || !theirs.includes(l));
  const out: string[] = []; const named = new Map<string, { idx: number; names: string[]; type: boolean; mod: string }>();
  for (const l of all) {
    if (!l.trim()) continue;
    const m = NAMED.exec(l);
    if (m) {
      const key = `${m[1] ? 'type ' : ''}${m[3]}`;
      const names = m[2]!.split(',').map(x => x.trim()).filter(n => n && !dropped(key, n));
      const cur = named.get(key);
      const render = (e: { names: string[]; type: boolean; mod: string }) => `import ${e.type ? 'type ' : ''}{ ${e.names.join(', ')} } from ${e.mod};`;
      if (cur) { for (const n of names) if (!cur.names.includes(n)) cur.names.push(n); out[cur.idx] = render(cur); continue; }
      if (!names.length) continue;
      const e = { idx: out.length, names, type: !!m[1], mod: m[3]! };
      named.set(key, e);
      out.push(render(e));
      continue;
    }
    if (!lineDropped(l) && !out.includes(l)) out.push(l);
  }
  return out;
}

/** (b) one hunk → resolved lines · null when no structural rule applies. Every rule keeps both sides. */
export function resolveHunkStructurally(path: string, h: Hunk, prefix?: readonly string[], suffix?: readonly string[]): { lines: string[]; rule: HunkRule } | null {
  // SMART-MERGE-APPEND-UNION-CORRUPT: line union only for line-record files · code / YAML by whole block · others none.
  const mode = unionModeFor(path);
  if (mode === 'line') {
    const merged = mergeAppendOnly(block(h.base), block(h.ours), block(h.theirs), path, { anyPath: true });
    if (merged.verdict === 'append-only') return { lines: merged.content === '' ? [] : merged.content.replace(/\n$/, '').split('\n'), rule: 'append-union' };
  } else if (mode) {
    // A parseable prefix alone is not a statement boundary: a following line can
    // continue it (e.g. `factory\n(args)`). Require an explicit terminator;
    // an empty prefix is safe only for an otherwise empty base file.
    const safeAnchor = mode === 'code'
      ? (at: number) => {
        if (prefix === undefined || suffix === undefined) return false;
        const before = [...prefix, ...h.base.slice(0, at)];
        const scanned = scanCode(before);
        if (!scanned) return false;
        const last = scanned.code.slice().reverse().find(Boolean);
        const terminated = last ? last.endsWith(';')
          : ![...h.base.slice(at), ...suffix].some(l => l.trim());
        return terminated && validSyntax(path, block(before));
      }
      : undefined;
    const lines = blockAppendUnion(block(h.base), block(h.ours), block(h.theirs), mode, safeAnchor);
    if (lines) return { lines, rule: 'append-union' };
    // Narrow exception: comma-terminated string literals in a top-level array
    // declaration have no ASI boundary or expression side effects to combine.
    if (mode === 'code' && prefix && suffix) {
      const item = /^\s*(?:'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")\s*,\s*$/;
      const reversedOpening = prefix.slice().reverse().findIndex(l => /^\s*(?:export\s+)?const\s+[A-Za-z_$][\w$]*\s*=\s*\[\s*$/.test(l));
      const opening = reversedOpening < 0 ? -1 : prefix.length - 1 - reversedOpening;
      const close = suffix.findIndex(l => /^\s*\]\s*;\s*$/.test(l));
      if (opening >= 0 && close >= 0 && validSyntax(path, block(prefix.slice(0, opening))) &&
          [...prefix.slice(opening + 1), ...h.base, ...h.ours, ...h.theirs, ...suffix.slice(0, close)].every(l => !l.trim() || item.test(l))) {
        const list = blockAppendUnion(block(h.base), block(h.ours), block(h.theirs), mode, () => true, true);
        if (list) return { lines: list, rule: 'append-union' };
      }
    }
  }
  // Line by line when the three sides have the same line count (e.g. two registry literals or YAML flow-map rows edited in one hunk).
  if (h.base.length >= 1 && h.ours.length === h.base.length && h.theirs.length === h.base.length) {
    const isYaml = /\.ya?ml$/i.test(path);
    const out: string[] = [];
    let usedYamlFlowMap = false;
    for (let i = 0; i < h.base.length; i++) {
      const b = h.base[i]!; const ol = h.ours[i]!; const tl = h.theirs[i]!;
      if (ol === tl) { out.push(ol); continue; }
      if (ol === b) { out.push(tl); continue; }
      if (tl === b) { out.push(ol); continue; }
      if (isYaml) {
        const ym = mergeYamlFlowMapLine(b, ol, tl);
        if (ym !== null) { out.push(ym); usedYamlFlowMap = true; continue; }
      }
      const o = inlineInsertion(b, ol); const t = inlineInsertion(b, tl);
      // Only list / union items: each insertion is a separator-led (or -trailed) element — `, 'x'` · `|x` — never
      // operators like `!` (both sides adding `!` would merge into `!!`, flipping the intent).
      if (!(o && t && LIST_ITEM.test(o[1]) && LIST_ITEM.test(t[1]) && o[1] !== t[1])) { out.length = 0; break; }
      out.push(o[0] === t[0] ? b.slice(0, t[0]) + t[1] + o[1] + b.slice(t[0])
        : o[0] < t[0] ? b.slice(0, o[0]) + o[1] + b.slice(o[0], t[0]) + t[1] + b.slice(t[0])
          : b.slice(0, t[0]) + t[1] + b.slice(t[0], o[0]) + o[1] + b.slice(o[0]));
    }
    if (out.length === h.base.length) return { lines: out, rule: usedYamlFlowMap ? 'yaml-flow-map' : 'inline-insert' };
  }
  if (/\.[cm]?[jt]sx?$/.test(path)) {
    const u = importUnion(h.theirs, h.ours, h.base);
    if (u && h.base.every(l => IMPORT_LINE.test(l) || !l.trim())) {
      // Base imports removed by either side stay removed only if BOTH removed them; otherwise they were kept by a side.
      return { lines: u, rule: 'import-union' };
    }
  }
  return null;
}

/** Apply (b) to one conflicted file text. Returns the new text and whether every hunk was resolved. */
export function resolveFileStructurally(path: string, text: string): { text: string; rules: HunkRule[]; left: Hunk[] } | null {
  const hunks = parseDiff3(text);
  if (!hunks) return null;
  const lines = text.split('\n'); const out: string[] = []; const rules: HunkRule[] = []; const left: Hunk[] = [];
  let cur = 0;
  const basePrefix: string[] = [];
  for (const [index, h] of hunks.entries()) {
    for (let i = cur; i < h.start; i++) { out.push(lines[i]!); basePrefix.push(lines[i]!); }
    // Reconstruct the remaining base, not conflict-marker text.
    const baseSuffix: string[] = [];
    let suffixCur = h.end + 1;
    for (const next of hunks.slice(index + 1)) {
      baseSuffix.push(...lines.slice(suffixCur, next.start), ...next.base);
      suffixCur = next.end + 1;
    }
    baseSuffix.push(...lines.slice(suffixCur));
    const r = resolveHunkStructurally(path, h, basePrefix, baseSuffix);
    if (r) { out.push(...r.lines); rules.push(r.rule); } else { for (let i = h.start; i <= h.end; i++) out.push(lines[i]!); left.push(h); }
    basePrefix.push(...h.base);
    cur = h.end + 1;
  }
  for (let i = cur; i < lines.length; i++) out.push(lines[i]!);
  return { text: out.join('\n'), rules, left };
}

/** Whole source lines are forgiven only when they contain exactly one replaced field. */
export function expectMainLines(path: string, base: string | null, branch: string, main: string, out: string): string[] {
  if (!/^src\/ux-sim\/worlds\/expect\/.+\.json$/u.test(path)) return [];
  try {
    const o = JSON.parse(branch), t = JSON.parse(main), r = JSON.parse(out), b = base === null ? { entries: {} } : JSON.parse(base);
    if (!o?.entries || !t?.entries || !r?.entries || !b?.entries) return [];
    const doc = ts.parseJsonText(path, branch);
    if ((doc as typeof doc & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics.length) return [];
    const root = doc.statements[0];
    if (!root || !ts.isExpressionStatement(root) || !ts.isObjectLiteralExpression(root.expression)) return [];
    const property = (obj: ts.ObjectLiteralExpression, name: string) => obj.properties.find(p => ts.isPropertyAssignment(p) && p.name && (ts.isStringLiteral(p.name) || ts.isIdentifier(p.name)) && p.name.text === name) as ts.PropertyAssignment | undefined;
    const entries = property(root.expression, 'entries')?.initializer;
    if (!entries || !ts.isObjectLiteralExpression(entries)) return [];
    const lines = branch.split('\n'), gone: string[] = [];
    for (const scene of entries.properties) {
      if (!ts.isPropertyAssignment(scene) || !ts.isStringLiteral(scene.name) || !ts.isObjectLiteralExpression(scene.initializer)) continue;
      const id = scene.name.text;
      if (!Object.hasOwn(o.entries, id) || !Object.hasOwn(t.entries, id) || !Object.hasOwn(r.entries, id)) continue;
      const a = o.entries[id], m = t.entries[id], result = r.entries[id], prior = Object.hasOwn(b.entries, id) ? b.entries[id] : {};
      if (!a || !m || !result || !prior || typeof a !== 'object' || typeof m !== 'object' || typeof result !== 'object' || typeof prior !== 'object') continue;
      for (const field of ['reason', 'greenSince', 'title']) {
        if (!Object.hasOwn(a, field) || !Object.hasOwn(m, field) || !Object.hasOwn(result, field) ||
            JSON.stringify(a[field]) === JSON.stringify(prior[field]) || JSON.stringify(m[field]) === JSON.stringify(prior[field]) ||
            JSON.stringify(result[field]) !== JSON.stringify(m[field])) continue;
        const p = property(scene.initializer, field); if (!p) continue;
        const start = doc.getLineAndCharacterOfPosition(p.getStart(doc)).line, end = doc.getLineAndCharacterOfPosition(p.end).line;
        if (start !== end) continue;
        const line = lines[start]!, before = branch.slice(doc.getPositionOfLineAndCharacter(start, 0), p.getStart(doc));
        const after = line.slice(before.length + p.end - p.getStart(doc));
        if (/^\s*$/u.test(before) && /^\s*,?\s*$/u.test(after)) gone.push(line.trim());
      }
    }
    return gone;
  } catch { return []; }
}

export const unmergedPaths = (git: GitRun): string[] =>
  git(['diff', '--name-only', '-z', '--diff-filter=U']).stdout.split('\0').filter(Boolean);

/**
 * (a)+(b) on a stopped worktree: rerere already ran inside the merge/rebase; resolve what is left structurally, `git add`
 * every fully resolved file. Files that are not text with diff3 markers (binary · delete/modify) stay in `remaining`.
 */
export function runLadderSync(git: GitRun, worktree: string): LadderResult {
  const resolved: LadderResult['resolved'] = [];
  const remaining: FileConflict[] = [];
  for (const path of unmergedPaths(git)) {
    const exportList = exportListPolicies().find(x => x.path === path);
    let exportStages: string[] | null = null;
    let text: string;
    try { text = readFileSync(join(worktree, path), 'utf8'); } catch { remaining.push({ path, text: '', hunks: [] }); continue; }
    // LAND-SMART-MERGE-NOT-REFUSE ②: JSON (every file) and the policy's registry YAML merge by key with every untouched
    // line kept byte-identical (registry-merge.ts) — a re-serialized file reads as «main lines removed» to the revert guard.
    if (/\.json$/i.test(path) || (/\.ya?ml$/i.test(path) && isRegistryFile(path))) {
      const st = [1, 2, 3].map(n => git(['show', `:${n}:${path}`]));
      // Add/add expect records have no stage 1. Only synthesize the empty base
      // when both records explicitly agree on their schema; all other files
      // and malformed records retain the ordinary missing-stage behavior.
      let base = st[0]!.status === 0 ? st[0]!.stdout : null;
      if (base === null && /^src\/ux-sim\/worlds\/expect\/.+\.json$/u.test(path) && st[1]!.status === 0 && st[2]!.status === 0) {
        try {
          const a = JSON.parse(st[1]!.stdout), b = JSON.parse(st[2]!.stdout);
          if (a && b && typeof a === 'object' && typeof b === 'object' && Object.hasOwn(a, 'schema') &&
              typeof a.schema === 'number' && a.schema === b.schema && a.entries && b.entries &&
              typeof a.entries === 'object' && typeof b.entries === 'object' && !Array.isArray(a.entries) && !Array.isArray(b.entries)) {
            base = JSON.stringify({ schema: a.schema, entries: {} });
          }
        } catch { /* invalid JSON stays unresolved */ }
      }
      if (base !== null && st[1]!.status === 0 && st[2]!.status === 0) {
        if (exportList) exportStages = [base, st[1]!.stdout, st[2]!.stdout];
        const rm = mergeRegistry(path, base, st[1]!.stdout, st[2]!.stdout);
        if (rm.ok) {
          writeFileSync(join(worktree, path), rm.text);
          if (git(['add', '--', path]).status === 0) {
            const gone = expectMainLines(path, st[0]!.status === 0 ? st[0]!.stdout : null, st[1]!.stdout, st[2]!.stdout, rm.text);
            resolved.push({ path, rule: 'registry-structural', ...(gone.length ? { gone } : {}) }); continue;
          }
        } else if (rm.semantic) { remaining.push({ path, text, hunks: [], clash: { keys: rm.keys, lines: rm.lines } }); continue; }
      }
    }
    if (exportList && (!exportStages || guardExportList(exportStages[0]!, exportStages[1]!, exportStages[2]!, exportStages[0]!, exportList).removedBlock)) {
      remaining.push({ path, text, hunks: parseDiff3(text) ?? [] }); continue;
    }
    // Never let a hunk rule bypass an unverified ledger merge.
    if (/\.ya?ml$/i.test(path) && ledgerMaps(path).length) { remaining.push({ path, text, hunks: [] }); continue; }
    // JSON is merged as complete Git index stages, never as comma-sensitive text hunks.
    if (/\.json$/i.test(path)) {
      const stages = [1, 2, 3].map(n => git(['show', `:${n}:${path}`]));
      const output = stages.every(s => s.status === 0) ? mergeJson(stages[0]!.stdout, stages[1]!.stdout, stages[2]!.stdout) : null;
      if (output !== null && validStructured(path, output)) {
        writeFileSync(join(worktree, path), output);
        if (git(['add', '--', path]).status === 0) { resolved.push({ path, rule: 'json-structural' }); continue; }
      }
      // Do not let an LLM silently choose between two changes to the same JSON key.
      remaining.push({ path, text, hunks: [] }); continue;
    }
    const r = resolveFileStructurally(path, text);
    if (!r) { remaining.push({ path, text, hunks: [] }); continue; }
    if (r.left.length === 0 && r.rules.length > 0 && validSyntax(path, r.text)) {
      if (exportList && exportStages && !guardExportList(exportStages[0]!, exportStages[1]!, exportStages[2]!, r.text, exportList).ok) {
        remaining.push({ path, text, hunks: parseDiff3(text) ?? [] }); continue;
      }
      writeFileSync(join(worktree, path), r.text);
      git(['add', '--', path]);
      resolved.push({ path, rule: r.rules[0]! });
      continue;
    }
    // Structurally «resolved» but unparsable → not a resolution. Code: the original text and hunks go on to (c) · JSON /
    // YAML stay fail-closed to the card (#40721: no LLM choosing between two structured changes).
    if (r.left.length === 0) { remaining.push({ path, text, hunks: structuredPath(path) ? [] : parseDiff3(text) ?? [] }); continue; }
    if (r.rules.length) writeFileSync(join(worktree, path), r.text);
    remaining.push({ path, text: r.rules.length ? r.text : text, hunks: r.left });
  }
  return { resolved, remaining };
}

/** (c) LLM resolver for one conflicted file text (markers in, resolved text out). */
/** `context` = both features' intents (kit/feature-map block) — prompt data, never file content. */
export type LlmResolve = (path: string, conflicted: string, worktree?: string, context?: string) => Promise<string>;

/** (c) on what (a)/(b) left: each file through `llm`, rejected if markers remain. Adds resolved files to the index. */
export async function runLadderLlm(git: GitRun, worktree: string, remaining: readonly FileConflict[], llm: LlmResolve): Promise<LadderResult> {
  const resolved: LadderResult['resolved'] = []; const left: FileConflict[] = [];
  for (const f of remaining) {
    if (!f.hunks.length) { left.push(f); continue; }
    let out: string;
    try { out = await llm(f.path, f.text, worktree); } catch { left.push(f); continue; }
    if (!out.trim() || hasLadderConflictMarkers(out) || !validSyntax(f.path, out)) { left.push(f); continue; }
    writeFileSync(join(worktree, f.path), out);
    git(['add', '--', f.path]);
    resolved.push({ path: f.path, rule: 'llm' });
  }
  return { resolved, remaining: left };
}

/** (d) the card text: exact hunks of what is left (bounded). */
export function conflictCard(what: string, remaining: readonly FileConflict[], maxChars = 3000): string {
  const semantic = remaining.length > 0 && remaining.every(f => f.clash);
  const detail = semantic ? 'with conflicting definitions' : 'the ladder (rerere → structural → LLM) could not resolve';
  const parts = [`needs-finisher: ${what} — ${remaining.length} file(s) ${detail}:`];
  for (const f of remaining) {
    if (f.clash) { parts.push(`  ${f.path} · semantic conflict (same key, different values): ${f.clash.keys.slice(0, 6).join(' · ')}`, ...f.clash.lines.slice(0, 8).map(l => `    ! ${l}`)); continue; }
    parts.push(`  ${f.path}${f.hunks.length ? ` · ${f.hunks.length} hunk(s)` : ' · not a text conflict (binary / delete-modify)'}`);
    for (const h of f.hunks.slice(0, 2)) {
      parts.push(`    @@ line ${h.start + 1}`, ...h.ours.slice(0, 4).map(l => `    < ${l}`), ...h.theirs.slice(0, 4).map(l => `    > ${l}`));
    }
  }
  const text = parts.join('\n');
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n  …` : text;
}
