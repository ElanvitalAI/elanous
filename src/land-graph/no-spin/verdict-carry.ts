import { landOverlap } from '../../kit/land-overlap/index.js';
/**
 * LAND-NO-SPIN (a) — smart receipts for check verdicts. «Never recompute a verdict whose input identity is unchanged.»
 * A train check shard (tsc · ratchet · isolation) measured a set of cars on a main. The same shard for the same cars — each car
 * the same head or an equal PR-own diff identity (kit/receipt-identity) — on the same main is that verdict again; on a moved
 * main it still is iff no file changed between the two mains matches the verdict's deps (graphs/policies/land-no-spin.yaml
 * verdict_carry.deps: the cars' own files ⊕ repo-wide globs). Anything unreadable (base diff fails · too large) = re-run.
 * Only the verdicts listed in verdict_carry.verdicts carry (green); unmeasured / preempted is no verdict and never carries.
 * 세 얼굴: 관측 = `train.shard-carried {shard, from_main, main, via}` · 판단 근거 = the YAML ⊕ git · 수복 = a touched base re-runs.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { CarryKind, NoSpinPolicy } from './policy.js';

export interface CarryCar { readonly pr: number; readonly head: string; readonly files: readonly string[] | null }
export interface ShardVerdictRow {
  readonly kind: CarryKind; readonly verdict: string; readonly detail: string;
  readonly main: string; readonly commit: string; readonly at: number;
  readonly cars: ReadonlyArray<{ pr: number; head: string; files: string[] }>;
}
export type CarryHit = { readonly row: ShardVerdictRow; readonly via: 'same-main' | 'base-untouched' };

const globCache = new Map<string, { match(p: string): boolean }>();
function glob(p: string): { match(path: string): boolean } {
  let g = globCache.get(p);
  if (!g) { g = new Bun.Glob(p); globCache.set(p, g); }
  return g;
}

/** Does a base change (files changed between two mains) touch what a verdict depends on? null changed = unreadable = touched. */
export function baseTouches(changed: readonly string[] | null, own: readonly string[], dep: { readonly own: boolean; readonly globs: readonly string[] }, maxFiles: number): { touched: boolean; why: string } {
  if (changed === null) return { touched: true, why: 'base diff unreadable' };
  if (changed.length > maxFiles) return { touched: true, why: `base diff ${changed.length} files > ${maxFiles}` };
  const hit = landOverlap({ files: dep.own ? own : [] }, { files: changed });
  if (hit.paths.length) return { touched: true, why: `main changed own file ${hit.paths[0]}` };
  if (hit.ratchets.length) return { touched: true, why: `main changed ratchet ${hit.ratchets[0]}` };
  for (const f of changed) {
    const g = dep.globs.find((p) => glob(p).match(f));
    if (g) return { touched: true, why: `main changed ${f} (${g})` };
  }
  return { touched: false, why: `${changed.length} main file(s) outside the deps` };
}

export interface ShardCarry {
  lookup(kind: CarryKind, main: string, cars: readonly CarryCar[], now: number): CarryHit | null;
  record(kind: CarryKind, main: string, commit: string, cars: readonly CarryCar[], r: { verdict: string; detail: string }, now: number): void;
}

export function createShardCarry(o: {
  readonly policy: () => NoSpinPolicy['carry'];
  /** Same PR-own diff (kit/receipt-identity) — heads equal is checked first. Unreadable = false. */
  readonly sameIdentity: (pr: number, oldHead: string, newHead: string) => boolean;
  /** Files changed between two mains (git diff --name-only a b) · null = unreadable. */
  readonly baseChanged: (fromMain: string, toMain: string) => string[] | null;
  readonly file?: string;
}): ShardCarry {
  let book: ShardVerdictRow[] = [];
  if (o.file) { try { const j = JSON.parse(readFileSync(o.file, 'utf8')) as unknown; if (Array.isArray(j)) book = j as ShardVerdictRow[]; } catch { /* none yet */ } }
  const save = (): void => {
    if (!o.file) return;
    try { mkdirSync(dirname(o.file), { recursive: true }); const t = `${o.file}.${process.pid}.tmp`; writeFileSync(t, JSON.stringify(book)); renameSync(t, o.file); } catch { /* observation only */ }
  };
  const sameCars = (row: ShardVerdictRow, cars: readonly CarryCar[]): boolean => {
    if (row.cars.length !== cars.length) return false;
    return cars.every((c) => {
      const r = row.cars.find((x) => x.pr === c.pr);
      return !!r && (r.head === c.head || o.sameIdentity(c.pr, r.head, c.head));
    });
  };
  return {
    lookup(kind, main, cars, now) {
      let p: NoSpinPolicy['carry'];
      try { p = o.policy(); } catch { return null; }
      if (!p.kinds[kind] || !cars.length || cars.some((c) => c.files === null)) return null;
      const own = [...new Set(cars.flatMap((c) => c.files ?? []))];
      const maxAge = p.maxAgeH * 3_600_000;
      for (const row of [...book].reverse()) {
        if (row.kind !== kind || !p.verdicts.includes(row.verdict) || now - row.at > maxAge || !sameCars(row, cars)) continue;
        if (row.main === main) return { row, via: 'same-main' };
        // the own files at measurement ∪ now (an own file that main absorbed since is still a file the verdict depended on)
        const t = baseTouches(o.baseChanged(row.main, main), [...new Set([...own, ...row.cars.flatMap((c) => c.files)])], p.deps[kind], p.maxBaseDiffFiles);
        if (!t.touched) return { row, via: 'base-untouched' };
      }
      return null;
    },
    record(kind, main, commit, cars, r, now) {
      let p: NoSpinPolicy['carry'];
      try { p = o.policy(); } catch { return; }
      if (!p.kinds[kind] || cars.some((c) => c.files === null)) return;
      if (!p.verdicts.includes(r.verdict)) {
        // Only finished measurements supersede a verdict; infrastructure failures are unmeasured.
        if (r.verdict === 'red' || r.verdict === 'green') { book = book.filter((row) => row.kind !== kind || !sameCars(row, cars)); save(); }
        return;
      }
      book.push({ kind, verdict: r.verdict, detail: r.detail.slice(0, 200), main, commit, at: now, cars: cars.map((c) => ({ pr: c.pr, head: c.head, files: [...(c.files ?? [])] })) });
      if (book.length > p.bookMax) book = book.slice(-p.bookMax);
      save();
    },
  };
}

/**
 * LAND-NO-SPIN (a) for pregate GREEN carried by identity: the receipt measured head ⊕ main `base`; the land merges the current
 * main tip. If main between the two changed a file the receipt depends on (its focused tests ⊕ the PR's own files) the carry is
 * dropped (a reason string) · null = the carry holds. A receipt without a measured base never carries.
 */
export function pregateCarryTouched(git: (args: readonly string[]) => { status: number | null; stdout: string }, old: { base?: string; focused: readonly string[]; head?: string } | undefined,
  newHead: string, mainRef: string, maxFiles: number, same?: SameContentRule): string | null {
  if (!old) return 'base touch unreadable (receipt missing)';
  if (!old.base) return 'receipt recorded no measured base — carry refused';
  const tip = git(['rev-parse', '--verify', `${mainRef}^{commit}`]);
  const main = tip.status === 0 ? tip.stdout.trim() : '';
  if (!/^[0-9a-f]{40}$/u.test(main)) return 'base touch unreadable (main tip)';
  // -z: real path names (a Hangul / space / quote path is never C-quoted · #47379 r1 must) — the same names ls-tree -z gives.
  const names = (a: string, b: string): string[] | null => { const r = git(['diff', '--name-only', '-z', '--no-renames', a, b]); return r.status === 0 ? r.stdout.split('\0').filter(Boolean) : null; };
  const mb = git(['merge-base', mainRef, newHead]);
  const newBase = mb.status === 0 ? mb.stdout.trim() : '';
  if (!/^[0-9a-f]{40}$/u.test(newBase)) return 'base touch unreadable (no merge-base)';
  const own = names(newBase, newHead);
  if (own === null) return 'base touch unreadable (own diff)';
  if (main === old.base) return null;
  const deps = [...own, ...old.focused];
  const changed = names(old.base, main);
  const t = baseTouches(changed, deps, { own: true, globs: [] }, maxFiles);
  if (!t.touched && changed) {
    const impact = landOverlap({ head: newHead, files: deps }, { head: main, files: changed }, git);
    return impact.verdict === 'disjoint' ? null : 'Main changed affected roots or ratchet scope';
  }
  const why = `base ${old.base.slice(0, 12)}→main ${main.slice(0, 12)}: ${t.why}`;
  // SMART-RECEIPT-GAPS-PREGATE: a dep file main changed whose bytes at the new head equal the measured head's is not a touch.
  if (!same?.enabled || !old.head || changed === null || changed.length > maxFiles) return why;
  const { paths: hit } = landOverlap({ files: deps }, { files: changed });
  if (!hit.length) return why;
  // What main changed after the new head's merge-base would reach the landed tree but not the head — those stay touched.
  const after = names(newBase, main);
  if (after === null) return why;
  const afterSet = new Set(after);
  const equal = sameBlobs(git, old.head, newHead, hit);
  if (equal === null) return `${why} (content compare unreadable)`;
  const real = hit.filter((f) => afterSet.has(f) || !equal.has(f) || (same.isSecurity?.(f) ?? false));
  if (!real.length && landOverlap({ head: newHead, files: deps }, { head: main, files: changed.filter(f => !equal.has(f)) }, git).verdict !== 'disjoint') return why;
  return real.length ? `base ${old.base.slice(0, 12)}→main ${main.slice(0, 12)}: main changed own file ${real[0]}` : null;
}

/** SMART-RECEIPT-GAPS-PREGATE (대표 12-16 «병합만 바뀐 head 는 관련 경로 안 겹치면 승계»): the land-no-spin.yaml
 *  `pregate_carry.same_content_is_no_touch` switch ⊕ the security-4 path test (a security-4 file main touched always re-runs). */
export interface SameContentRule { readonly enabled: boolean; readonly isSecurity?: (file: string) => boolean }

/**
 * The files of `paths` whose blob (mode ⊕ object id) is the same at `a` and `b` — from `git ls-tree -z` (NUL-separated, never
 * quoted: a path with Hangul / tab / quote compares by its real name). A path absent at either head is NOT the same (a deleted
 * dep file is no proof of equal content · fail closed). null = unreadable (the caller treats every file as changed).
 */
export function sameBlobs(git: (args: readonly string[]) => { status: number | null; stdout: string }, a: string, b: string, paths: readonly string[]): Set<string> | null {
  if (!paths.length) return new Set();
  const tree = (rev: string): Map<string, string> | null => {
    const r = git(['ls-tree', '-r', '-z', '--full-tree', rev, '--', ...paths]);
    if (r.status !== 0) return null;
    const m = new Map<string, string>();
    for (const rec of r.stdout.split('\0')) {
      const tab = rec.indexOf('\t');
      if (tab < 0) continue;
      const meta = rec.slice(0, tab).split(' ');
      if (meta.length === 3 && meta[1] === 'blob' && /^[0-9a-f]{40,64}$/u.test(meta[2]!)) m.set(rec.slice(tab + 1), `${meta[0]} ${meta[2]}`);
    }
    return m;
  };
  if (!/^[0-9a-f]{40}$/u.test(a) || !/^[0-9a-f]{40}$/u.test(b)) return null;
  const ta = tree(a); const tb = tree(b);
  if (!ta || !tb) return null;
  return new Set(paths.filter((p) => { const x = ta.get(p); return x !== undefined && x === tb.get(p); }));
}
