// LAND-DECIDE-BUDGET-MEMO (12-09 16:3x 실측 · 착지 9/h): the decide pass ran past its 180 s budget every tick (last tick: decide 576 s ·
// 21 re-measured · 250 reused · 272 parked «decide budget 180 s spent»). The decide cache held 608 entries on 80 distinct main shas —
// a budget-parked entry keeps its old sha, so each main move adds one more `git diff old..main` spawn per tick (80 serial diffs = 35 s
// at load 37, more at 50) before a single PR is measured, and the parks feed the next tick's diff count.
// Scene: 50 PRs decided earlier · 45 unchanged on 45 distinct old main shas (none touched by main) · 5 with a new head (2 carry a
// same-head GREEN receipt) · each per-sha diff costs 4 s of tick clock · each re-measure 10 s · decide budget 180 s.
// Done-when: one main-log read places every sha → the 45 reuse, the 5 changed are measured (receipt-ready first) · nothing parked.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decideCachePath, mainChangedFilesFromLog, type IncrementalDecideDeps } from './incremental-decide.js';
import { tickLand, type LandDeps, type PrInfo } from './land-graph.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const sha = (tag: string, n: number): string => `${tag}${String(n).padStart(40 - tag.length, '0')}`;
const pr = (n: number, head = sha('a', n)): PrInfo => ({
  number: n, head, base: 'main', draft: false, state: 'OPEN', title: `feat: #${n}`, author: 'HAND-AGY-3',
  files: [`src/mod-${n}/index.ts`], headRef: `hand/pr-${n}`,
});

function scene(o: { batch: boolean }) {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-memo-')); dirs.push(stateRoot);
  let prs = Array.from({ length: 50 }, (_, i) => pr(60000 + i));
  // main: m1 (oldest) … m51 (newest) · each commit touches one doc file no PR touches
  let main = sha('m', 1);
  const log = (): string => Array.from({ length: Number(main.slice(1)) }, (_, k) => Number(main.slice(1)) - k)
    .map(n => `@${sha('m', n)}\n\ndocs/note-${n}.md`).join('\n');
  let clockMs = 0; let diffs = 0; let logReads = 0;
  const measured: number[] = [];
  const ready = new Set<number>();
  const incremental: IncrementalDecideDeps = {
    mainSha: () => main,
    // the old cost: one spawn per distinct cache sha
    mainChangedFiles: (from, to) => { diffs++; clockMs += 4_000; return from === to ? new Set() : new Set(['docs/unrelated.md']); },
    receiptFingerprint: (n, h) => (ready.has(n) ? `verified-receipts|g:${n}-${h.slice(0, 12)}-host:1:1|` : `none:${n}:${h.slice(0, 12)}`),
    ...(o.batch ? { mainChangedFilesMany: (shas: readonly string[]) => { logReads++; clockMs += 1_000; return mainChangedFilesFromLog(log(), new Set(shas)); } } : {}),
  };
  const deps = (budget: number | null = 180): LandDeps => ({
    now: () => new Date('2026-12-09T07:00:00.000Z'), stateRoot, mode: 'shadow', slots: 2,
    listPrs: async () => prs, prNow: async n => prs.find(p => p.number === n) ?? null,
    receipt: (n) => { measured.push(n); clockMs += 10_000; return null; },
    olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
    land: async () => ({ rc: 0, text: '' }), post: () => {}, record: () => {},
    incremental, clock: () => clockMs, ...(budget !== null ? { decideBudgetSec: budget } : {}),
  });
  return {
    deps, measured, stateRoot, ready,
    counts: () => ({ diffs, logReads, clockMs }),
    reset: () => { measured.length = 0; clockMs = 0; diffs = 0; logReads = 0; },
    /** every cache entry ends up on its own older sha (the parked-entry drift) · main is at m51 · 5 PRs get a new head. */
    drift: (changed: number[]) => {
      const p = decideCachePath(stateRoot);
      const c = JSON.parse(readFileSync(p, 'utf8')) as { entries: Record<string, { mainSha: string | null }> };
      Object.values(c.entries).forEach((e, i) => { e.mainSha = sha('m', 1 + i); });
      writeFileSync(p, JSON.stringify(c));
      main = sha('m', 51);
      prs = prs.map(x => (changed.includes(x.number) ? pr(x.number, sha('b', x.number)) : x));
    },
  };
}

describe('LAND-DECIDE-BUDGET-MEMO', () => {
  test('the main log folds into «files changed since <sha>» per sha (newer commits only · a sha it cannot place is left out)', () => {
    const log = ['@c3', 'src/a.ts', '@c2', 'src/b.ts', 'src/a.ts', '@c1', 'src/c.ts'].join('\n');
    const m = mainChangedFilesFromLog(log, new Set(['c3', 'c2', 'c1', 'c0']));
    expect([...m.get('c3')!]).toEqual([]);
    expect([...m.get('c2')!].sort()).toEqual(['src/a.ts']);
    expect([...m.get('c1')!].sort()).toEqual(['src/a.ts', 'src/b.ts']);
    expect(m.has('c0')).toBe(false);
  });

  test('50 PRs · 45 unchanged on 45 old shas · 5 changed: one log read, the 5 measured within budget (receipt-ready first) · none parked', async () => {
    const s = scene({ batch: true });
    await tickLand(s.deps(null)); // cold: decides all 50 (no budget · cost reset below)
    const changed = [60003, 60011, 60027, 60040, 60049];
    s.drift(changed); s.ready.add(60040); s.ready.add(60049); s.reset();
    const warm = await tickLand(s.deps());
    expect(s.counts().logReads).toBe(1);
    expect(s.counts().diffs).toBe(0);
    expect(s.measured).toEqual([60040, 60049, 60003, 60011, 60027]);
    expect(warm.decisions.filter(x => /decide budget/.test(x.why ?? ''))).toEqual([]);
    expect(warm.incremental?.reused).toBe(45);
    expect(s.counts().clockMs).toBeLessThanOrEqual(180_000);
  });

  test('without the one log read the same scene pays 45 diffs and parks the changed PRs (the 12-09 16:3x tick)', async () => {
    const s = scene({ batch: false });
    await tickLand(s.deps(null));
    s.drift([60003, 60011, 60027, 60040, 60049]); s.reset();
    const warm = await tickLand(s.deps());
    // 4 s per diff: the budget is spent on diffs alone before the pass reaches the changed PRs
    expect(s.counts().diffs).toBeGreaterThanOrEqual(45);
    expect(warm.decisions.filter(x => /decide budget/.test(x.why ?? '')).length).toBeGreaterThan(0);
    expect(s.measured.length).toBeLessThan(5);
  });
});
