import { describe, expect, test } from 'bun:test';
import { featureContext, loadFeatureMapPolicy, stageOf, type FeatureMapDeps, type OpenPrRow } from './index.js';

// 출처: #40885 — scene policy values (small caps so the scenes cross them · literals, not policy.yaml)
const POLICY = { blockMaxBytes: 2048, summaryMaxChars: 200, maxOverlaps: 3 };
const pr = (number: number, cell: string | null, files: string[], title = `PR ${number}`, extra = ''): OpenPrRow =>
  ({ number, title, author: `hand-${number}`, head: `${number}`.padStart(40, 'a'), files,
    body: `${cell ? `칸: ${cell}\n` : ''}${extra}` });

function deps(rows: OpenPrRow[], stages: Record<number, string> = {}): FeatureMapDeps {
  const cells: Record<string, { title: string; doneWhen: string | null; owner: string | null; refs: string[] }> = {
    'CELL-A': { title: 'Retry pregate on another host', doneWhen: 'a tsc timeout re-runs on a different host', owner: 'owner-a', refs: ['docs/conductor/LAND.md', 'D-12'] },
    'CELL-B': { title: 'Skip hosts in maintenance', doneWhen: 'a host in its maintenance window is never picked', owner: 'owner-b', refs: ['D-12'] },
    'CELL-C': { title: 'Docs tidy', doneWhen: null, owner: 'owner-c', refs: [] },
  };
  return { openPrs: () => rows, cell: id => cells[id] ?? null, stage: (_c, n) => (stages[n] ?? 'review') as never, policy: POLICY };
}

describe('featureContext', () => {
  test('block carries both cells (intent · done-when · owner · refs · PR line) and ends with the clash sentinel line', () => {
    const rows = [pr(1, 'CELL-A', ['src/land-graph/finisher.ts'], 'feat: retry host', 'Re-run a timed-out pregate elsewhere.'), pr(2, 'CELL-B', ['src/land-graph/finisher.ts'], 'feat: maintenance skip')];
    const ctx = featureContext(1, deps(rows), [2])!;
    expect(ctx.self.cell).toBe('CELL-A');
    expect(ctx.overlaps.map(p => p.b.pr)).toEqual([2]);
    expect(ctx.block).toBe([
      'FEATURE CONTEXT (in-progress features behind this conflict)',
      'This PR #1 [review] cell CELL-A — Retry pregate on another host',
      '  done-when: a tsc timeout re-runs on a different host',
      '  owner: owner-a · author: hand-1',
      '  refs: docs/conductor/LAND.md, D-12',
      '  PR: feat: retry host — Re-run a timed-out pregate elsewhere.',
      'Other PR #2 [review] cell CELL-B — Skip hosts in maintenance',
      '  done-when: a host in its maintenance window is never picked',
      '  owner: owner-b · author: hand-2',
      '  refs: D-12',
      '  PR: feat: maintenance skip',
      '  shared files: src/land-graph/finisher.ts',
      "Resolve so BOTH features' intents hold. If the two done-when require the same behaviour differently, do not resolve: answer exactly FEATURE-CLASH.",
    ].join('\n'));
  });

  test('nothing known (no cell lines anywhere) → empty block · unknown PR → null', () => {
    const rows = [pr(1, null, ['a.ts']), pr(2, null, ['a.ts'])];
    const ctx = featureContext(1, deps(rows), [2])!;
    expect(ctx.overlaps.map(p => p.b.pr)).toEqual([2]);
    expect(ctx.block).toBe('');
    expect(featureContext(99, deps(rows))).toBe(null);
  });

  test('block stays within block_max_bytes and keeps the sentinel line', () => {
    const rows = [pr(1, 'CELL-A', ['f.ts']), ...Array.from({ length: 3 }, (_, i) => pr(10 + i, 'CELL-B', ['f.ts'], 'x'.repeat(190)))];
    const small = { ...deps(rows), policy: { blockMaxBytes: 700, summaryMaxChars: 200, maxOverlaps: 3 } };
    const ctx = featureContext(1, small, [10, 11, 12])!;
    expect(Buffer.byteLength(ctx.block, 'utf8') <= 700).toBe(true);
    expect(ctx.block.endsWith('answer exactly FEATURE-CLASH.')).toBe(true);
    expect(ctx.overlaps.length).toBe(3);
  });

  test('an unreadable ledger reads as unknown (fail-open)', () => {
    const d: FeatureMapDeps = { openPrs: () => [pr(1, 'CELL-A', ['a.ts'])], cell: () => { throw new Error('board unreadable'); }, stage: () => { throw new Error('facts unreadable'); }, policy: POLICY };
    const ctx = featureContext(1, d)!;
    expect([ctx.self.cell, ctx.self.title, ctx.self.stage]).toEqual(['CELL-A', null, 'unknown']);
    const none: FeatureMapDeps = { ...d, openPrs: () => { throw new Error('snapshot refused'); } };
    expect(featureContext(1, none)).toBe(null);
  });
});

describe('featureContext peers', () => {
  const rows = [pr(1, 'CELL-A', ['f.ts', 'g.ts']), pr(2, 'CELL-B', ['f.ts']), pr(3, 'CELL-C', ['f.ts', 'g.ts']), pr(4, 'CELL-B', ['h.ts'])];
  test('given others win · most shared files first · not-open and landed peers dropped · self never its own peer', () => {
    const ctx = featureContext(1, deps(rows, { 4: 'landed' }), [2, 3, 4, 1, 99])!;
    expect(ctx.overlaps.map(p => [p.b.pr, p.files])).toEqual([[3, ['f.ts', 'g.ts']], [2, ['f.ts']]]);
  });
  test('no others → deps.overlapPeers seam · neither → self only (block still names this feature)', () => {
    const seam = { ...deps(rows), overlapPeers: (n: number) => (n === 1 ? [2] : []) };
    expect(featureContext(1, seam)!.overlaps.map(p => p.b.pr)).toEqual([2]);
    const alone = featureContext(1, deps(rows))!;
    expect(alone.overlaps).toEqual([]);
    expect(alone.block.split('\n').slice(0, 2)).toEqual(['FEATURE CONTEXT (in-progress features behind this conflict)', 'This PR #1 [review] cell CELL-A — Retry pregate on another host']);
    const broken = { ...deps(rows), overlapPeers: () => { throw new Error('map unreadable'); } };
    expect(featureContext(1, broken)!.overlaps).toEqual([]);
  });
});

describe('stageOf', () => {
  const ev = [{ cell: 'CELL-A', event: 'claimed' }, { cell: 'CELL-A', event: 'pr-opened', ref: '7' }, { cell: 'CELL-B', event: 'claimed' }, { cell: 'CELL-C', event: 'done' }];
  test('work events ⊕ draft flag', () => {
    expect(stageOf(ev, 'CELL-A', 7, true)).toBe('pr-opened');
    expect(stageOf(ev, 'CELL-A', 7, false)).toBe('review');
    expect(stageOf(ev, 'CELL-B', 8, true)).toBe('claimed');
    expect(stageOf(ev, 'CELL-C', 9, false)).toBe('landed');
    expect(stageOf(ev, null, 9, false)).toBe('review');
    expect(stageOf(ev, null, 9, undefined)).toBe('unknown');
  });
});

test('policy.yaml parses', () => {
  expect(loadFeatureMapPolicy()).toEqual({ blockMaxBytes: 2048, summaryMaxChars: 200, maxOverlaps: 3 });
});
