/**
 * LAND-SMART-MERGE-NOT-REFUSE ② (대표 12-01 05:4x «스마트 머지로 진행 · 거절까지 하면서 해야 할까요») — registry files merge by key.
 *
 * S: 11-30 night the land graph refused 3 PRs in 2 h for merge-conflict (#41071 · #41078 · #41079) — each only ADDED an entry
 *    to src/ux-sim/worlds/expect/supervisors.json and src/ux-sim/worlds/sim-world-supervisors.yaml. The smart-merge refresh of
 *    #41078 did merge the JSON by key, but re-serialized it (JSON.stringify indent 2): every compact one-line entry of main became
 *    5 lines, and the revert guard read that as «the result removes 26 lines of main» → conflict → author card. Lands 6/h.
 * C: a registry (JSON object / array · YAML list · index) is a set: two PRs adding different keys never conflict; only the SAME
 *    key with DIFFERENT values does. The merge must keep every untouched line byte-identical (the revert guard reads lines).
 * A: value = the structural 3-way merge (key union · array append union · same key different value → a semantic conflict with
 *    its key path); text = a line 3-way merge of the three sides (JSON with comma-normalized member lines, so «add a comma to
 *    the last entry» is not a change) with append-only hunks unioned, then de-normalized — accepted ONLY when it parses to the
 *    exact structural value. Anything else → null (the ladder's next step) · a key clash → `semantic` with the clashing keys and
 *    lines (the author's rework case). Which files are registries: policy.yaml `registry_files` (paths ⊕ the 7-day churn top).
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isMap, isScalar, isSeq, parse as parseYaml, parseDocument, visit } from 'yaml';
import { additions } from './append-merge.js';
import { parseDiff3 } from './conflict-ladder.js';
import { exportListPolicies, guardExportList } from './export-list-guard.js';

export type RegistryMergeResult =
  | { ok: true; text: string }
  | { ok: false; semantic: true; keys: string[]; lines: string[] }
  | { ok: false; semantic: false; why: string };

const MISSING = Symbol('missing');
type V = unknown;
const isObj = (v: V): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The record fields that name a list item (policy.yaml `registry_files.list_keys` · missing → none: lists merge as sets). */
export function listKeys(): readonly string[] {
  if (listKeysCache) return listKeysCache;
  let text = ''; try { text = readFileSync(REGISTRY_POLICY_PATH, 'utf8'); } catch { /* no policy → no keyed lists */ }
  listKeysCache = parseRegistryPolicy(text)?.listKeys ?? [];
  return listKeysCache;
}
let listKeysCache: readonly string[] | null = null;

/** The item's identity: the first list key it carries as a string · null = not a keyed record. */
const itemKey = (v: unknown, keys: readonly string[]): string | null => {
  if (!isObj(v)) return null;
  for (const k of keys) if (typeof v[k] === 'string') return `${k}=${v[k] as string}`;
  return null;
};
/** Every item keyed and no key twice → id → item · null = not a keyed list (it merges as a set). */
function keyedIndex(a: readonly unknown[], keys: readonly string[]): Map<string, unknown> | null {
  if (!keys.length || !a.length) return keys.length && !a.length ? new Map() : null;
  const m = new Map<string, unknown>();
  for (const item of a) { const k = itemKey(item, keys); if (k === null || m.has(k)) return null; m.set(k, item); }
  return m;
}

/**
 * Keyed list 3-way (SIMWORLD-SCENARIOS-MERGE · 12-01 #41243 renamed one scenario on main → every older PR that only added
 * scenarios read as a whole-list clash): per id — added on one side = kept · added on both with the same body = once · changed
 * on one side = that side · removed on one side and untouched on the other = removed · otherwise a clash `path[id=X]`.
 * Order: main's list, then the PR's new items (the line merge keeps its own order; the check compares keyed lists as sets).
 */
function mergeKeyedList(base: unknown, ours: unknown[], theirs: unknown[], path: string, clash: string[], keys: readonly string[]): unknown[] | null {
  const bi = keyedIndex(Array.isArray(base) ? base : [], keys);
  const oi = keyedIndex(ours, keys); const ti = keyedIndex(theirs, keys);
  if (!bi || !oi || !ti || (!oi.size && !ti.size)) return null;
  const out: unknown[] = [];
  const at = (k: string) => `${path}[${k}]`;
  for (const k of [...ti.keys(), ...[...oi.keys()].filter(x => !ti.has(x))]) {
    const [bv, ov, tv] = [bi.get(k), oi.get(k), ti.get(k)];
    if (ov === undefined || tv === undefined) {
      const present = ov === undefined ? tv : ov;
      if (bv === undefined) { out.push(present); continue; }
      if (isDeepStrictEqual(bv, present)) continue; // removed on one side, untouched on the other
      clash.push(at(k)); out.push(present); continue;
    }
    const inner: string[] = [];
    const v = mergeValue(bv, ov, tv, at(k), inner, keys);
    if (inner.length || (bv === undefined && !isDeepStrictEqual(ov, tv))) clash.push(at(k));
    out.push(v);
  }
  return out;
}

/** Structural 3-way merge · `clash` collects every key path both sides changed differently. */
export function mergeValue(base: V, ours: V, theirs: V, path: string, clash: string[], keys: readonly string[] = listKeys(), sections?: readonly string[], exportBlockPath?: string): V {
  if (isDeepStrictEqual(ours, theirs)) return ours;
  if (isDeepStrictEqual(base, ours)) return theirs;
  if (isDeepStrictEqual(base, theirs)) return ours;
  // Descend only through declared ledger maps. Different versions of a record
  // (or an unrelated policy field such as writers) require author review.
  if (sections && (!sections.length || !isObj(ours) || !isObj(theirs))) {
    clash.push(path || '(root)');
    return theirs;
  }
  if (Array.isArray(ours) && Array.isArray(theirs)) {
    if (path === exportBlockPath && Array.isArray(base)) {
      const out = [...theirs];
      for (const item of ours) if (!base.some(x => isDeepStrictEqual(x, item)) && !out.some(x => isDeepStrictEqual(x, item))) out.push(item);
      return out;
    }
    const keyed = mergeKeyedList(base, ours, theirs, path, clash, keys);
    if (keyed) return keyed;
    const b = Array.isArray(base) ? base : [];
    const kept = (a: unknown[]) => b.every(x => a.some(y => isDeepStrictEqual(x, y)));
    if (!kept(ours) || !kept(theirs)) { clash.push(path || '(root)'); return theirs; }
    const out = [...theirs];
    for (const item of ours) if (!b.some(x => isDeepStrictEqual(x, item)) && !out.some(x => isDeepStrictEqual(x, item))) out.push(item);
    return out;
  }
  if (isObj(ours) && isObj(theirs)) {
    const b = isObj(base) ? base : {};
    const out: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
      const get = (o: Record<string, unknown>) => (Object.hasOwn(o, key) ? o[key] : MISSING);
      const [bv, ov, tv] = [get(b), get(ours), get(theirs)];
      if (ov === MISSING && tv === MISSING) continue;
      if (ov === MISSING || tv === MISSING) {
        const present = ov === MISSING ? tv : ov;
        // removed on one side: removal wins only when the other side kept the base value
        if (bv === MISSING) { out[key] = present; continue; }
        if (isDeepStrictEqual(bv, present)) continue;
        clash.push(`${path}.${key}`); out[key] = present; continue;
      }
      const child = sections?.filter(s => s.split('.')[0] === key).map(s => s.slice(key.length + 1));
      out[key] = mergeValue(bv === MISSING ? undefined : bv, ov, tv, `${path}.${key}`, clash, keys, child, exportBlockPath);
    }
    return out;
  }
  clash.push(path || '(root)');
  return theirs;
}

/** Keyed lists sorted by id (recursively) — the line merge's order vs the structural order is not a difference; a duplicated
 *  id in the text stays visible (two items vs one). */
export function canonical(v: unknown, keys: readonly string[] = listKeys()): unknown {
  if (Array.isArray(v)) {
    const items = v.map(x => canonical(x, keys));
    if (!keys.length || !v.every(x => itemKey(x, keys) !== null)) return items;
    return items.map((x, i) => [itemKey(v[i], keys)!, x] as const).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([, x]) => x);
  }
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, canonical(x, keys)]));
  return v;
}

const CLOSER = /^\s*[}\]]/;
/** JSON lines → every member line ends with a comma (a member before a closer gets one) — no change is «the comma». */
export function normalizeJsonCommas(text: string): string {
  const lines = text.split('\n');
  return lines.map((l, i) => {
    const next = lines.slice(i + 1).find(x => x.trim());
    const t = l.trimEnd();
    if (!t || next === undefined || !CLOSER.test(next) || /[,{[]$/.test(t)) return l;
    return `${t},`;
  }).join('\n');
}
/** Inverse: drop the line-end comma of the member right before a closer (JSON lines never end inside a string). */
export function denormalizeJsonCommas(text: string): string {
  const lines = text.split('\n');
  return lines.map((l, i) => {
    const next = lines.slice(i + 1).find(x => x.trim());
    const t = l.trimEnd();
    return next !== undefined && CLOSER.test(next) && t.endsWith(',') ? t.slice(0, -1) : l;
  }).join('\n');
}

/** git merge-file --diff3 on three texts (ours · base · theirs) → the merged text with diff3 markers. */
function mergeFile(ours: string, base: string, theirs: string): string | null {
  const dir = mkdtempSync(join(tmpdir(), 'registry-merge-'));
  try {
    const [o, b, t] = ['ours', 'base', 'theirs'].map(n => join(dir, n));
    writeFileSync(o!, ours); writeFileSync(b!, base); writeFileSync(t!, theirs);
    const r = spawnSync('git', ['merge-file', '-p', '--diff3', '-L', 'ours', '-L', 'base', '-L', 'theirs', o!, b!, t!], { encoding: 'utf8', timeout: 30_000 });
    if (r.status === null || r.status < 0 || r.error) return null;
    return r.stdout;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Pure insertions: main's block then the PR's. Only one-line YAML scalar items may be deduplicated; JSON and records
 *  keep whole blocks because distinct records may share a line such as `"expect": "green",`. */
function scalarItem(line: string): { indent: string; value: string } | null {
  const m = /^(\s*)-\s+(\S.*)$/.exec(line);
  if (!m || /^[|>]/.test(m[2]!)) return null;
  try {
    const doc = parseDocument(`- ${m[2]}\n`);
    if (doc.errors.length || !isSeq(doc.contents) || doc.contents.items.length !== 1 || !isScalar(doc.contents.items[0])) return null;
    return { indent: m[1]!, value: JSON.stringify(doc.contents.items[0].value) ?? 'null' };
  } catch { return null; }
}

function mainScalarLists(text: string): { lines: Set<string>; values: Set<string> }[] {
  const doc = parseDocument(text); const result: { lines: Set<string>; values: Set<string> }[] = [];
  if (doc.errors.length) return result;
  visit(doc, (_key, node) => {
    if (!isSeq(node) || !node.items.length) return;
    const lines = new Set<string>(), values = new Set<string>();
    for (const item of node.items) {
      if (!isScalar(item) || !item.range) continue;
      const start = text.lastIndexOf('\n', item.range[0] - 1) + 1;
      const end = text.indexOf('\n', start);
      const line = text.slice(start, end < 0 ? text.length : end);
      const scalar = scalarItem(line);
      if (!scalar) continue;
      lines.add(line); values.add(scalar.value);
    }
    if (lines.size) result.push({ lines, values });
  });
  return result;
}

function unionHunks(merged: string, yamlMain?: string, exportList = false): string | null {
  if (!/^<<<<<<< /m.test(merged)) return merged;
  const hunks = parseDiff3(merged);
  if (!hunks) return null;
  const lines = merged.split('\n'); const out: string[] = []; let cur = 0;
  for (const h of hunks) {
    for (let i = cur; i < h.start; i++) out.push(lines[i]!);
    const j = (a: readonly string[]) => (a.length ? `${a.join('\n')}\n` : '');
    const mine = additions(j(h.base), j(h.ours)); const main = additions(j(h.base), j(h.theirs));
    if (!mine && !main) return null;
    if (mine && main) {
      const inserted = [...mine.flatMap(x => x.lines), ...main.flatMap(x => x.lines)];
      const scalars = yamlMain === undefined ? [] : inserted.map(scalarItem);
      const simple = scalars.length > 0 && scalars.every(x => x !== null && x.indent === scalars[0]!.indent);
      const mainLines = main.flatMap(x => x.lines);
      const candidates = simple ? mainScalarLists(yamlMain!).filter(list => mainLines.every(line => list.lines.has(line))) : [];
      const seen = candidates.length === 1 ? candidates[0]!.values : null;
      for (let at = 0; at <= h.base.length; at++) {
        const t = main.filter(x => x.at === at).flatMap(x => x.lines); const o = mine.filter(x => x.at === at).flatMap(x => x.lines);
        out.push(...t);
        if (simple) {
          const atAnchor = seen ?? new Set(t.map(line => scalarItem(line)!.value));
          out.push(...o.filter(line => !atAnchor.has(scalarItem(line)!.value)));
        }
        else if (o.join('\n') !== t.join('\n')) out.push(...o);
        if (at < h.base.length) out.push(h.base[at]!);
      }
    } else if (mine && !main) {
      // A main-side deletion may share a hunk with PR insertions. Retain the PR's insertions at their anchors only
      // when main is a strict line subsequence and every line is a scalar item at the same indent.
      const all = [...h.base, ...h.theirs, ...mine.flatMap(x => x.lines)].map(scalarItem);
      if (exportList && all.length && all.every(x => x !== null && x.indent === all[0]!.indent)) {
        const retained: string[] = []; let next = 0;
        for (let at = 0; at <= h.base.length; at++) {
          retained.push(...mine.filter(x => x.at === at).flatMap(x => x.lines));
          if (at < h.base.length && h.theirs[next] === h.base[at]) retained.push(h.theirs[next++]!);
        }
        if (next === h.theirs.length) { out.push(...retained); cur = h.end + 1; continue; }
      }
      // One side (theirs/main) edited/renamed base lines in this hunk while ours only appended after h.base.
      if (!mine.every((x) => x.at === h.base.length)) return null;
      out.push(...h.theirs, ...mine.flatMap((x) => x.lines));
    } else if (main && !mine) {
      if (!main.every((x) => x.at === h.base.length)) return null;
      out.push(...h.ours, ...main.flatMap((x) => x.lines));
    }
    cur = h.end + 1;
  }
  for (let i = cur; i < lines.length; i++) out.push(lines[i]!);
  return out.join('\n');
}

const isJson = (p: string) => /\.json$/i.test(p);
const isYaml = (p: string) => /\.ya?ml$/i.test(p);
export function parseStructured(path: string, text: string): { ok: true; v: unknown } | { ok: false } {
  try {
    if (isJson(path)) return { ok: true, v: JSON.parse(text) };
    const doc = parseDocument(text, { uniqueKeys: true });
    if (doc.errors.length) return { ok: false };
    return { ok: true, v: doc.toJS() };
  } catch { return { ok: false }; }
}

/** Lines of `text` that carry a clashing key (the last path segment) — the rework case quotes them. */
function clashLines(keys: readonly string[], ...texts: string[]): string[] {
  // the record key: `[id=X]` → X · `.entries.K.field` → K (the record, not a field name every entry shares) · `.K` → K
  const needles = keys.map(k => {
    const id = /\[id=([^\]]+)\]$/.exec(k);
    if (id) return id[1]!;
    const segs = k.split('.').filter(Boolean);
    return segs.length >= 3 ? segs[segs.length - 2]! : segs[segs.length - 1] ?? '';
  }).filter(Boolean);
  const out: string[] = [];
  for (const t of texts) for (const l of t.split('\n')) if (needles.some(n => l.includes(n)) && !out.includes(l.trim())) out.push(l.trim());
  return out.slice(0, 12);
}

let maps: Record<string, string[]> | undefined;
export function ledgerMaps(path: string): readonly string[] {
  try { maps ??= parseYaml(readFileSync(REGISTRY_POLICY_PATH, 'utf8'))?.registry_files?.key_maps ?? {}; }
  catch { return []; }
  return maps?.[path] ?? [];
}

// Give git an unchanged line between adjacent edits, even for single-line flow records.
// Only anchor existing keys. New entries stay whole insertion blocks with their comments.
function ledgerText(sections: readonly string[], texts: string[]): string[] {
  const docs = texts.map(t => parseDocument(t));
  const offsets = texts.map(() => new Map<number, string>());
  for (const section of sections) {
    docs.forEach((doc, side) => {
      const map = doc.getIn(section.split('.'), true);
      if (!isMap(map) || map.flow) return;
      for (const { key } of map.items) {
        if (!isScalar(key) || !key.range) continue;
        const line = texts[side]!.lastIndexOf('\n', key.range[0] - 1) + 1;
        offsets[side]!.set(line, JSON.stringify([section, key.value]));
      }
    });
  }
  const existing = new Set(offsets[0]!.values());
  return texts.map((text, i) => {
    let out = '', start = 0;
    for (const [at, key] of [...offsets[i]!].sort(([a], [b]) => a - b)) {
      if (!existing.has(key)) continue;
      out += text.slice(start, at) + '\x01ledger ' + key + '\n';
      start = at;
    }
    return out + text.slice(start);
  });
}

/**
 * Registry 3-way merge of one file. `ours` = the PR side, `theirs` = main (the order only decides which new lines come
 * first in an append hunk: main's). ok → the text (every untouched line kept byte-identical) · semantic → the clashing keys.
 */
// Apply branch-only ledger edits at their keys in main. Preserve the original YAML spelling and comments.
function ledgerPatch(sections: readonly string[], base: string, ours: string, theirs: string): string | null {
  const texts = [base, ours, theirs], docs = texts.map(t => parseDocument(t));
  const edits: { start: number; end: number; text: string }[] = [];
  for (const section of sections) {
    const maps = docs.map(d => d.getIn(section.split('.'), true));
    if (maps.every(m => m === undefined)) continue;
    if (!maps.every(isMap)) return null;
    const index = (m: any) => new Map<string, any>(m.items.map((p: any) => [String(p.key.value), p]));
    const [b, o, t] = maps.map(index);
    const span = (side: number, pair: any): { start: number; end: number; text: string } | null => {
      if (!pair?.key?.range || !pair?.value?.range) return null;
      const input = texts[side]!, start = input.lastIndexOf('\n', pair.key.range[0] - 1) + 1;
      const end = pair.value.range[2];
      return { start, end, text: input.slice(start, end) };
    };
    const vals = docs.map(d => d.getIn(section.split('.')) as Record<string, unknown> | undefined);
    for (const [key, pair] of o!) {
      if (isDeepStrictEqual(vals[0]?.[key], vals[1]?.[key]) || isDeepStrictEqual(vals[1]?.[key], vals[2]?.[key])) continue;
      if (!Object.hasOwn(vals[1] ?? {}, key) || !isDeepStrictEqual(vals[0]?.[key], vals[2]?.[key])) return null;
      const source = span(1, pair); if (!source) return null;
      const existing = t!.get(key);
      if (existing) { const target = span(2, existing); if (!target) return null; edits.push({ ...target, text: source.text }); }
      else {
        const map = maps[2] as any;
        if (map.flow || !map.range) return null;
        edits.push({ start: map.range[1], end: map.range[1], text: source.text });
      }
    }
    for (const key of b!.keys()) if (!o!.has(key)) return null; // deletions retain the existing strict path
  }
  let result = theirs;
  for (const e of edits.sort((a, b) => b.start - a.start)) result = result.slice(0, e.start) + e.text + result.slice(e.end);
  return result;
}

function mergeExpect(base: unknown, ours: unknown, theirs: unknown, text: string): RegistryMergeResult | null {
  if (!isObj(base) || !isObj(ours) || !isObj(theirs) || !isObj(base.entries) || !isObj(ours.entries) || !isObj(theirs.entries)) return null;
  const clash: string[] = [];
  const mainRoot = { ...theirs, entries: undefined }, branchRoot = { ...ours, entries: undefined }, baseRoot = { ...base, entries: undefined };
  const root = mergeValue(baseRoot, branchRoot, mainRoot, '', clash);
  if (!isDeepStrictEqual(root, mainRoot)) return null;
  const merged: Record<string, unknown> = { ...theirs.entries };
  for (const id of new Set([...Object.keys(base.entries), ...Object.keys(ours.entries), ...Object.keys(theirs.entries)])) {
    const inBase = Object.hasOwn(base.entries, id), inBranch = Object.hasOwn(ours.entries, id), inMain = Object.hasOwn(theirs.entries, id);
    if (!inMain) { if (!inBase && inBranch) merged[id] = ours.entries[id]; continue; }
    if (!inBranch) {
      if (!inBase) continue;
      if (isDeepStrictEqual(base.entries[id], theirs.entries[id])) delete merged[id];
      else clash.push(`.entries.${id}`);
      continue;
    }
    const b = base.entries[id], o = ours.entries[id], t = theirs.entries[id];
    if (!isObj(o) || !isObj(t)) { merged[id] = mergeValue(b, o, t, `.entries.${id}`, clash); continue; }
    const baseline = isObj(b) ? b : {}, value: Record<string, unknown> = {};
    for (const field of new Set([...Object.keys(baseline), ...Object.keys(o), ...Object.keys(t)])) {
      const hasB = Object.hasOwn(baseline, field), hasO = Object.hasOwn(o, field), hasT = Object.hasOwn(t, field);
      const bv = hasB ? baseline[field] : MISSING, ov = hasO ? o[field] : MISSING, tv = hasT ? t[field] : MISSING;
      let v: unknown;
      if (isDeepStrictEqual(ov, tv)) v = ov;
      else if (isDeepStrictEqual(ov, bv)) v = tv;
      else if (isDeepStrictEqual(tv, bv)) v = ov;
      else if (['greenSince', 'reason', 'title'].includes(field)) v = tv;
      else { clash.push(`.entries.${id}.${field}`); v = tv; }
      if (v !== MISSING) value[field] = v;
    }
    merged[id] = value;
  }
  if (clash.length) return { ok: false, semantic: true, keys: [...new Set(clash)], lines: [] };
  if (isDeepStrictEqual(merged, theirs.entries)) return { ok: true, text };
  const doc = parseDocument(text), entries = doc.get('entries', true);
  if (!isMap(entries) || !entries.range || text[entries.range[0]] !== '{') return null;
  const pairs = entries.items;
  const edits: { start: number; end: number; text: string }[] = [];
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i]!, key = pair.key, val = pair.value;
    if (!isScalar(key) || !key.range || !val || typeof val !== 'object' || !('range' in val) || !val.range) return null;
    const id = String(key.value), range = val.range as [number, number, number];
    if (!Object.hasOwn(merged, id)) {
      const next = pairs[i + 1]?.key, prev = pairs[i - 1]?.value;
      if (next && isScalar(next) && next.range) edits.push({ start: key.range[0], end: next.range[0], text: '' });
      else if (prev && typeof prev === 'object' && 'range' in prev && prev.range) edits.push({ start: (prev.range as [number, number, number])[1], end: range[1], text: '' });
      else edits.push({ start: key.range[0], end: range[1], text: '' });
    } else if (!isDeepStrictEqual(merged[id], theirs.entries[id])) {
      const original = text.slice(range[0], range[1]);
      const indent = text.slice(text.lastIndexOf('\n', range[0]) + 1, range[0]).match(/^\s*/u)?.[0] ?? '';
      const replacement = original.includes('\n') ? JSON.stringify(merged[id], null, 2).replace(/\n/gu, `\n${indent}`) : JSON.stringify(merged[id]);
      edits.push({ start: range[0], end: range[1], text: replacement });
    }
  }
  const mainEntries = theirs.entries;
  const added = Object.entries(merged).filter(([id]) => !Object.hasOwn(mainEntries, id));
  if (added.length) {
    const end = entries.range[1] - 1;
    edits.push({ start: end, end, text: `${Object.keys(theirs.entries).some(id => Object.hasOwn(merged, id)) ? ',' : ''}\n${added.map(([id, v]) => `    ${JSON.stringify(id)}: ${JSON.stringify(v)}`).join(',\n')}\n  ` });
  }
  let result = text;
  for (const edit of edits.sort((a, b) => b.start - a.start)) result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
  const parsed = parseStructured('expect.json', result);
  return parsed.ok && isObj(parsed.v) && isDeepStrictEqual(parsed.v.entries, merged) ? { ok: true, text: result } : null;
}

export function mergeRegistry(path: string, base: string, ours: string, theirs: string): RegistryMergeResult {
  if (!isJson(path) && !isYaml(path)) return { ok: false, semantic: false, why: 'not a JSON / YAML registry' };
  const [b, o, t] = [base, ours, theirs].map(x => parseStructured(path, x));
  if (!b!.ok || !o!.ok || !t!.ok) return { ok: false, semantic: false, why: 'a side does not parse' };
  if (/^src\/ux-sim\/worlds\/expect\/.+\.json$/u.test(path)) {
    const result = mergeExpect(b!.v, o!.v, t!.v, theirs);
    if (result) return result;
  }
  const exportList = exportListPolicies().find(x => x.path === path);
  if (exportList && guardExportList(base, ours, theirs, base, exportList).removedBlock) return { ok: false, semantic: false, why: 'an export exclusion was removed' };
  const clash: string[] = [];
  const sections = isYaml(path) ? ledgerMaps(path) : [];
  const sides = sections.length ? ledgerText(sections, [base, ours, theirs]) : [base, ours, theirs];
  const value = mergeValue(b!.v, o!.v, t!.v, '', clash, listKeys(), sections.length ? sections : undefined, exportList ? `.${exportList.blockKey}` : undefined);
  if (clash.length) return { ok: false, semantic: true, keys: [...new Set(clash)], lines: clashLines(clash, ours, theirs) };
  if (sections.length) {
    const patched = ledgerPatch(sections, base, ours, theirs);
    const parsed = patched === null ? null : parseStructured(path, patched);
    if (patched !== null && parsed?.ok && isDeepStrictEqual(canonical(parsed.v), canonical(value))) return { ok: true, text: patched };
  }
  const norm = isJson(path) ? normalizeJsonCommas : (x: string) => x;
  const merged = mergeFile(norm(sides[1]!), norm(sides[0]!), norm(sides[2]!));
  if (merged === null) return { ok: false, semantic: false, why: 'git merge-file failed' };
  const unioned = unionHunks(merged, isYaml(path) ? theirs : undefined, !!exportList);
  if (unioned === null) return { ok: false, semantic: false, why: 'a text hunk is not an append (no line-preserving form)' };
  const text = isJson(path) ? denormalizeJsonCommas(unioned) : sections.length ? unioned.replace(/^\x01ledger .*\n/gm, '') : unioned;
  const back = parseStructured(path, text);
  const comparable = (v: unknown): unknown => {
    if (!exportList || !isObj(v)) return canonical(v);
    const copy = { ...v };
    for (const key of [exportList.blockKey, exportList.allowKey]) {
      const items = copy[key];
      if (Array.isArray(items)) copy[key] = [...items].sort();
    }
    return canonical(copy);
  };
  if (!back.ok || !isDeepStrictEqual(comparable(back.v), comparable(value))) return { ok: false, semantic: false, why: 'the line merge does not parse to the structural value' };
  if (exportList && !guardExportList(base, ours, theirs, text, exportList).ok) return { ok: false, semantic: false, why: 'export-list guard refused the merge' };
  return { ok: true, text };
}

// ── policy: which files are registries ───────────────────────────────────────────────────────────────────────────────

export interface RegistryPolicy {
  readonly paths: readonly string[];
  /** auto candidates: JSON / YAML files among the top `top` by commits in the last `windowDays` days */
  readonly autoTop: number; readonly autoWindowDays: number;
  /** record fields that name a list item (`list_keys`) — such lists merge per id, not as sets of whole items */
  readonly listKeys: readonly string[];
}
export const REGISTRY_POLICY_PATH = join(import.meta.dir, 'policy.yaml');
export function parseRegistryPolicy(text: string): RegistryPolicy | null {
  try {
    const y = parseYaml(text) as Record<string, any>;
    const r = y?.registry_files;
    if (!r || !Array.isArray(r.paths)) return null;
    const pos = (v: unknown, d: number) => (typeof v === 'number' && v > 0 ? v : d);
    return { paths: r.paths.map(String), autoTop: pos(r.auto_candidates?.top, 0), autoWindowDays: pos(r.auto_candidates?.window_days, 7), listKeys: Array.isArray(r.list_keys) ? r.list_keys.map(String) : [] };
  } catch { return null; }
}
let policyCache: RegistryPolicy | null | undefined;
function defaultRegistryPolicy(): RegistryPolicy | null {
  if (policyCache !== undefined) return policyCache;
  let text = '';
  try { text = readFileSync(REGISTRY_POLICY_PATH, 'utf8'); } catch { text = ''; }
  policyCache = parseRegistryPolicy(text);
  return policyCache;
}
let cached: { policy: RegistryPolicy | null; auto: string[] } | null = null;
/** The live list: policy paths ⊕ the churn top (git log of the cwd repo · fail-open to the paths alone). */
export function registryFiles(opts: { policyText?: string; churn?: () => readonly string[] } = {}): readonly string[] {
  if (!opts.policyText && !opts.churn && cached) return [...(cached.policy?.paths ?? []), ...cached.auto];
  let text = opts.policyText;
  if (text === undefined) { try { text = readFileSync(REGISTRY_POLICY_PATH, 'utf8'); } catch { text = ''; } }
  const policy = parseRegistryPolicy(text);
  const auto = policy && policy.autoTop ? (opts.churn ?? (() => churnTop(policy)))().filter(p => /\.(json|ya?ml)$/i.test(p)) : [];
  if (!opts.policyText && !opts.churn) cached = { policy, auto: [...auto] };
  return [...new Set([...(policy?.paths ?? []), ...auto])];
}
/** Files by commit count on origin/main in the window (the 7-day churn top) · [] when git is unreadable. */
export function churnTop(policy: RegistryPolicy, cwd = process.cwd()): string[] {
  const compute = (): string[] => {
    const r = spawnSync('git', ['log', `--since=${policy.autoWindowDays} days ago`, '--no-renames', '--name-only', '--format=', 'origin/main'], { cwd, encoding: 'utf8', timeout: 20_000, maxBuffer: 64 << 20 });
    if (r.status !== 0) return [];
    const n = new Map<string, number>();
    for (const f of r.stdout.split('\n')) if (f.trim()) n.set(f, (n.get(f) ?? 0) + 1);
    return [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, policy.autoTop).map(([f]) => f);
  };
  // WORK-NEXT-GIT-SINGLE-FLIGHT — read twice per claim (registryFiles ⊕ hotFileSets) by every hand: one shared read per TTL.
  try {
    const kit = require('../git-read-cache/index.js') as typeof import('../git-read-cache/index.js');
    return kit.sharedRead(`churn-top:${cwd}:${policy.autoWindowDays}:${policy.autoTop}`, { ttlMs: kit.gitReadTtlMs('churn_top') }, compute);
  } catch { return compute(); }
}
/** registry_files.patterns — globs of keyed registries (sim packs · scenario lists) that merge by key like `paths` (never churn-hot by themselves). */
let patternCache: RegExp[] | null = null;
export function registryPatterns(policyText?: string): RegExp[] {
  if (policyText === undefined && patternCache) return patternCache;
  let text = policyText;
  if (text === undefined) { try { text = readFileSync(REGISTRY_POLICY_PATH, 'utf8'); } catch { text = ''; } }
  let globs: string[] = [];
  try { const r = (parseYaml(text) as Record<string, any>)?.registry_files?.patterns; globs = Array.isArray(r) ? r.map(String) : []; } catch { globs = []; }
  const res = globs.map((g) => new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?/g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '(?:.*/)?')}$`));
  if (policyText === undefined) patternCache = res;
  return res;
}
export const isRegistryFile = (path: string, list?: readonly string[]): boolean => {
  if (list !== undefined) return list.includes(path) || registryPatterns().some((re) => re.test(path));
  if (defaultRegistryPolicy()?.paths.includes(path) || registryPatterns().some((re) => re.test(path))) return true;
  return registryFiles().includes(path);
};
let hotCache: { hot: string[]; registries: string[] } | null = null;
/** Hot files (③ prediction · ④ record): the registry list ⊕ the whole 7-day churn top (code files too) · registries = the
 *  subset that merges by key. Once per process (git log) · fail-open to the policy paths. */
export function hotFileSets(cwd = process.cwd()): { hot: readonly string[]; registries: readonly string[] } {
  if (hotCache) return hotCache;
  let text = ''; try { text = readFileSync(REGISTRY_POLICY_PATH, 'utf8'); } catch { /* no policy → no registries */ }
  const policy = parseRegistryPolicy(text);
  const registries = [...registryFiles()];
  const top = policy && policy.autoTop ? churnTop(policy, cwd) : [];
  hotCache = { hot: [...new Set([...registries, ...top])], registries };
  return hotCache;
}
