// TSC-RADIUS .d.ts overlay — SIM: hit · reuse · emit · dependency change · too far · LRU · stale inferred type (stated limit).
// Expectations are independent literals.
import { expect, test } from 'bun:test';
import { chooseDtsSource, dtsToPrune, type DtsAncestry, type DtsCache } from './dts.js';

const L = 'tsgo-7.0.0-dev.20260707.2';
const A = 'a'.repeat(40); const B = 'b'.repeat(40); const C = 'c'.repeat(40); const M = 'f'.repeat(40);
// Source: #42396 — the shipped graphs/policies/tsc-radius.yaml dts: block (max_reuse_commits 40 · max_reuse_changed 300).
const policy = { maxReuseCommits: 40, maxReuseChanged: 300 };
const anc = (table: Record<string, DtsAncestry>) => (main: string) => table[main] ?? { commitsBehind: null, changedLandTs: [], depChanged: false };

test('hit: a cache for this main with the judging compiler', () => {
  expect(chooseDtsSource(M, L, [{ main: M, label: L, ageMs: 5 }], anc({}), policy)).toEqual({ kind: 'hit', main: M, extraRoots: [] });
});

test('a cache made by another compiler is never read (tsc cache under a tsgo judge)', () => {
  expect(chooseDtsSource(M, L, [{ main: M, label: 'tsc', ageMs: 5 }], anc({}), policy)).toEqual({ kind: 'emit', reason: 'no cache' });
});

test('main moved 3 commits touching 2 land files → reuse the ancestor; the 2 files become source roots', () => {
  const r = chooseDtsSource(M, L, [{ main: A, label: L, ageMs: 600_000 }], anc({ [A]: { commitsBehind: 3, changedLandTs: ['src/z.ts', 'src/a.ts'], depChanged: false } }), policy);
  expect(r).toEqual({ kind: 'reuse', main: A, extraRoots: ['src/a.ts', 'src/z.ts'], commitsBehind: 3 });
});

test('the closest reusable ancestor wins; too far · dependency change · not an ancestor → skipped with the reason', () => {
  const caches: DtsCache[] = [{ main: A, label: L, ageMs: 100 }, { main: B, label: L, ageMs: 200 }, { main: C, label: L, ageMs: 300 }];
  const table = {
    [A]: { commitsBehind: 2, changedLandTs: [], depChanged: true },
    [B]: { commitsBehind: 41, changedLandTs: ['src/x.ts'], depChanged: false },
    [C]: { commitsBehind: 50, changedLandTs: [], depChanged: false },
  };
  expect(chooseDtsSource(M, L, caches, anc(table), policy)).toEqual({ kind: 'emit', reason: `${C.slice(0, 12)}: 50 commits behind > 40` });
  expect(chooseDtsSource(M, L, caches, anc({ ...table, [B]: { commitsBehind: 10, changedLandTs: ['src/x.ts'], depChanged: false } }), policy))
    .toEqual({ kind: 'reuse', main: B, extraRoots: ['src/x.ts'], commitsBehind: 10 });
  const many = Array.from({ length: 301 }, (_, i) => `src/f${i}.ts`);
  expect(chooseDtsSource(M, L, [{ main: A, label: L, ageMs: 1 }], anc({ [A]: { commitsBehind: 5, changedLandTs: many, depChanged: false } }), policy))
    // Source: #42396 — dts.max_reuse_changed (300) in the shipped YAML — one changed file over it.
    .toEqual({ kind: 'emit', reason: `${A.slice(0, 12)}: 301 changed files > 300` });
  expect(chooseDtsSource(M, L, [{ main: A, label: L, ageMs: 1 }], anc({}), policy)).toEqual({ kind: 'emit', reason: `${A.slice(0, 12)} not an ancestor` });
});

test('LRU: 8 caches → 6 kept; the newest and the one in use are never pruned', () => {
  const caches = Array.from({ length: 8 }, (_, i) => ({ main: String(i).repeat(40), label: L, ageMs: i * 60_000 }));
  expect(dtsToPrune(caches, new Set(['7'.repeat(40)]), { keep: 6, keepHours: 24 })).toEqual(['6'.repeat(40)]);
  expect(dtsToPrune(caches, new Set(), { keep: 6, keepHours: 24 })).toEqual(['6'.repeat(40), '7'.repeat(40)]);
  expect(dtsToPrune([{ main: A, label: L, ageMs: 90_000_000 }], new Set(), { keep: 6, keepHours: 24 })).toEqual([]);
});

test('stated limit: a non-root module re-exporting an INFERRED type of a changed file reads the cache main\'s type', () => {
  // A changed: `export const make = () => ({ id: 1 })` → `({ id: '1' })`. C (not a root: it does not import A directly — it imports B,
  // which re-exports A's inferred return type) is served from the cache: its .d.ts still says `{ id: number }`. A consumer root that
  // uses C's type sees the old shape → the overlay can miss an error a whole program reports. This is the same class as the 1-hop
  // affected roots and is caught by the daily main full-tsc safety net (scripts/tsc-main-safety-net.ts), not by the overlay.
  const r = chooseDtsSource(M, L, [{ main: A, label: L, ageMs: 1 }], anc({ [A]: { commitsBehind: 1, changedLandTs: ['src/a.ts'], depChanged: false } }), policy);
  expect(r).toEqual({ kind: 'reuse', main: A, extraRoots: ['src/a.ts'], commitsBehind: 1 });
  expect(r.kind === 'reuse' && r.extraRoots.includes('src/c.ts')).toBe(false);
});
