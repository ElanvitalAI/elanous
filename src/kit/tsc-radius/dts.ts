// TSC-RADIUS .d.ts overlay — which declaration cache an affected program reads (pure). The emit/overlay plumbing is in
// scripts/land/tsc-radius.ts; numbers in graphs/policies/tsc-radius.yaml `dts:`.
//
// S: an affected program of 13 roots loaded 4,050 source files (the import graph has a 2,034-file SCC) — 50 s · 8 GB with tsc.
// A: every non-root module is served as a .d.ts emitted ONCE per main sha (tsgo 28 s · 13 GB · 15,326 files) → the same program is 847
//    files: tsc 1.8 s · 0.58 GB · tsgo 0.25 s · 0.23 GB, same diagnostics (aws1 12-04). To avoid an emit per landing (20/h), a newer
//    main reuses an ancestor's cache and serves the land files changed since as SOURCE roots (they shadow their stale .d.ts).
// Known limit (stated, not hidden): a non-root module's INFERRED types are frozen at the cache's main — a module that re-exports an
//    inferred type of a changed file reads the old one. The daily main full-tsc safety net (scripts/tsc-main-safety-net.ts) is the catch.

export interface DtsCache { main: string; label: string; ageMs: number }
export interface DtsAncestry { commitsBehind: number | null; changedLandTs: string[]; depChanged: boolean }
export type DtsChoice =
  | { kind: 'hit'; main: string; extraRoots: [] }
  | { kind: 'reuse'; main: string; extraRoots: string[]; commitsBehind: number }
  | { kind: 'emit'; reason: string };

/**
 * Pure. `caches` = valid caches on this host for the judging compiler `label`; `ancestry(main)` = how far that cache's main is behind
 * the target (null = not an ancestor) and which land .ts files changed since. Newest-first: the closest reusable ancestor wins.
 */
export function chooseDtsSource(target: string, label: string, caches: readonly DtsCache[], ancestry: (main: string) => DtsAncestry,
  policy: { maxReuseCommits: number; maxReuseChanged: number }): DtsChoice {
  const same = caches.filter((c) => c.label === label);
  if (same.some((c) => c.main === target)) return { kind: 'hit', main: target, extraRoots: [] };
  let why = same.length ? 'no reusable ancestor' : 'no cache';
  for (const c of [...same].sort((a, b) => a.ageMs - b.ageMs)) {
    const a = ancestry(c.main);
    if (a.commitsBehind === null) { why = `${c.main.slice(0, 12)} not an ancestor`; continue; }
    if (a.depChanged) { why = `${c.main.slice(0, 12)}: dependency/compiler-config change since`; continue; }
    if (a.commitsBehind > policy.maxReuseCommits) { why = `${c.main.slice(0, 12)}: ${a.commitsBehind} commits behind > ${policy.maxReuseCommits}`; continue; }
    if (a.changedLandTs.length > policy.maxReuseChanged) { why = `${c.main.slice(0, 12)}: ${a.changedLandTs.length} changed files > ${policy.maxReuseChanged}`; continue; }
    return { kind: 'reuse', main: c.main, extraRoots: [...a.changedLandTs].sort(), commitsBehind: a.commitsBehind };
  }
  return { kind: 'emit', reason: why };
}

/** Pure. LRU: keep the newest `keep` caches younger than keepHours; never the one in use, never the newest. */
export function dtsToPrune(caches: readonly DtsCache[], inUse: ReadonlySet<string>, policy: { keep: number; keepHours: number }): string[] {
  const sorted = [...caches].sort((a, b) => a.ageMs - b.ageMs);
  return sorted.filter((c, i) => i > 0 && !inUse.has(c.main) && (i >= policy.keep || c.ageMs > policy.keepHours * 3600_000)).map((c) => c.main);
}
