import { describe, expect, test } from 'bun:test';
import { parseLivenessPolicy } from '../pin-liveness/index.js';
import { overlapPlan, runOverlapItem, type OverlapActPorts } from './act.js';
import { changedSymbols, parseMergeTree } from './git.js';
import { buildOverlapMap, claimOverlaps, loadOverlapPolicy, overlapPeersOf, overlapTable, parseOverlapPolicy, type FeatureNode } from './index.js';
import { cellConcepts, predictedPaths } from './live.js';
// 출처: #40886 (FEATURE-OVERLAP-MAP literal policy) ⊕ HOT-FILE-SPLIT-FROM-OVERLAP hot_file_split block (src/kit/feature-overlap/policy.yaml)
const HOT_SPLIT_RULES = 'hot_file_split: { window_days: 7, levels: [medium, strong], min_weight_sum: 1.5, min_days: 3, min_pairs: 2, owner: TC, priority: P2, max_cells_per_tick: 2 }\n';

// Literal rule numbers (rule 11) — not the shipped policy.yaml.
const POLICY = parseOverlapPolicy(`schema: feature-overlap-policy/1
stage_weight: { claimed: 0.15, wip: 0.5, pr-opened: 0.7, ready: 0.9, landing-queue: 1 }
kind_weight: { concept: 0.3, file: 1, symbol: 1.5, conflict: 3 }
level_min: { weak: 0.005, medium: 0.2, strong: 2 }
notice_severity: P2
clash_severity: P1
notice_clock_min: 240
max_nodes: 200
merge_tree_pairs_max: 40
symbol_heads_max: 30
fetch_heads_max: 10
git_timeout_ms: 30000
${HOT_SPLIT_RULES}`);
const LIVE = parseLivenessPolicy(`schema: pin-liveness-policy/1
kinds:
  overlap.claimed:       { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.wip:           { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.pr-opened:     { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.ready:         { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 0.5 }
  overlap.landing-queue: { grace_min: 60, half_life_min: 60, suspect_below: 0.25, unknown_weight: 1 }
`);
const T = Date.parse('2026-11-29T12:00:00Z');
const MS_PER_MIN = 60_000;
const pr = (n: number, stage: FeatureNode['stage'], files: string[], o: Partial<FeatureNode> = {}): FeatureNode =>
  ({ id: `pr:${n}`, stage, pr: n, head: `h${n}`, files, writer: `HAND-${n % 100}`, evidence: [{ source: 'push', atMs: T }], ...o });

describe('feature overlap map', () => {
  test('edge weight = stage × stage × kind × liveness · levels by the policy bounds', () => {
    const m = buildOverlapMap([pr(1, 'pr-opened', ['a.ts']), pr(2, 'pr-opened', ['a.ts', 'b.ts']), pr(3, 'claimed', ['b.ts'])], POLICY, LIVE, T);
    expect(m.edges.map(e => [e.a, e.b, e.level, Number(e.weight.toFixed(3))])).toEqual([['pr:1', 'pr:2', 'medium', 0.49], ['pr:2', 'pr:3', 'weak', 0.105]]);
    expect(overlapPeersOf(m, 2)).toEqual([1, 3]);
  });
  test('strong needs a real conflict between two queued heads · serialize in landing order (further along first)', () => {
    const m = buildOverlapMap([pr(7, 'ready', ['a.ts']), pr(5, 'landing-queue', ['a.ts'])], POLICY, LIVE, T, () => ['a.ts']);
    expect(m.edges[0]).toMatchObject({ kind: 'conflict', level: 'strong', next: 'serialize', order: [5, 7] });
    const clean = buildOverlapMap([pr(7, 'ready', ['a.ts']), pr(5, 'landing-queue', ['a.ts'])], POLICY, LIVE, T, () => []);
    expect(clean.edges[0]).toMatchObject({ kind: 'file', level: 'medium', next: 'record-only' });
  });
  test('liveness: an ended node leaves at once · a quiet one decays, then is an abandon suspect with no edges', () => {
    const m = buildOverlapMap([pr(1, 'pr-opened', ['a.ts'], { ended: 'tab-closed' }), pr(2, 'pr-opened', ['a.ts']), pr(3, 'pr-opened', ['a.ts'], { evidence: [{ source: 'push', atMs: T - 300 * MS_PER_MIN }] })], POLICY, LIVE, T);
    expect(m.ended).toEqual([{ id: 'pr:1', basis: 'tab-closed' }]);
    expect(m.suspects.map(s => s.node.id)).toEqual(['pr:3']);
    expect(m.edges).toEqual([]);
    const half = buildOverlapMap([pr(2, 'pr-opened', ['a.ts']), pr(3, 'pr-opened', ['a.ts'], { evidence: [{ source: 'push', atMs: T - 120 * MS_PER_MIN }] })], POLICY, LIVE, T);
    expect(Number(half.edges[0]!.weight.toFixed(3))).toBe(0.245);
  });
  test('a claim merged into its PR node · claim overlaps for DSP', () => {
    const cell: FeatureNode = { id: 'cell:X', stage: 'claimed', cell: 'X', seat: 'HAND-01', files: ['p.ts'], concepts: ['cell:X', 'decision:D-9'], doneWhen: 'x', evidence: [{ source: 'claim', atMs: T }] };
    const m = buildOverlapMap([cell, pr(4, 'pr-opened', ['q.ts'], { cell: 'X' }), pr(6, 'pr-opened', ['q.ts'])], POLICY, LIVE, T);
    expect(m.nodes.map(n => n.id)).toEqual(['pr:4', 'pr:6']);
    expect(m.nodes[0]!.concepts).toEqual(['cell:X', 'decision:D-9']);
    expect(claimOverlaps(m, 'X').map(e => e.b)).toEqual(['pr:6']);
    expect(overlapTable(m)[0]).toContain('edges strong 0 · medium 1 · weak 0');
  });
  test('the shipped policy parses · a missing number is refused', () => {
    expect(typeof loadOverlapPolicy().levelMin.strong).toBe('number');
    expect(() => parseOverlapPolicy('schema: feature-overlap-policy/1\n')).toThrow(/stage_weight/);
  });
});

describe('git readers (pure parts)', () => {
  test('merge-tree: exit 0 clean · exit 1 conflicted names · anything else unknown', () => {
    expect(parseMergeTree({ status: 0, out: 'abc\0' })).toEqual([]);
    expect(parseMergeTree({ status: 1, out: 'abc\0src/a.ts\0src/b.ts\0\0' })).toEqual(['src/a.ts', 'src/b.ts']);
    expect(parseMergeTree({ status: 128, out: '' })).toBe(null);
  });
  test('changed symbols from a -U0 diff: declarations on changed lines ⊕ the hunk header function', () => {
    const diff = ['--- a/src/x.ts', '+++ b/src/x.ts', '@@ -2 +2 @@ export function foo(x: number) {', '-  const y = 1;', '+  const y = 2;', '@@ -9,0 +10,3 @@', '+export class Bar {', '+  run(n: number): void {', '+  }'].join('\n');
    expect(changedSymbols(diff)).toEqual(['src/x.ts#Bar', 'src/x.ts#foo', 'src/x.ts#run', 'src/x.ts#y']);
  });
  test('a cell names its paths and concepts (claim-time prediction)', () => {
    expect(predictedPaths('fix `src/kit/a.ts` and docs/conductor/X.md, see (graphs/policies/y.yaml).')).toEqual(['docs/conductor/X.md', 'graphs/policies/y.yaml', 'src/kit/a.ts']);
    expect(cellConcepts('C1', 'per D-12 and docs/a.md', ['docs/b.md'])).toEqual(['cell:C1', 'decision:D-12', 'doc:docs/a.md', 'doc:docs/b.md']);
  });
});

describe('act (ports)', () => {
  function fake() {
    const cases = new Map<string, boolean>(); const raised: string[] = []; const pins: Array<{ file: string; prs: readonly number[] }> = []; const released: string[] = [];
    const p: OverlapActPorts = {
      cases: () => [...cases].map(([id, open]) => ({ id, open })),
      raise: (i) => { if (cases.get(i.key)) return 'merged'; cases.set(i.key, true); raised.push(`${i.key}@${i.owner}`); return 'opened'; },
      openCase: (id) => { cases.set(id, true); return true; },
      resolveCase: (id) => { if (!cases.has(id)) return false; cases.set(id, false); return true; },
      runtimePins: () => pins, putPin: (x) => { pins.splice(0, pins.length, ...pins.filter(y => y.file !== x.file), x); },
      releaseCell: (cell, owner) => { released.push(`${cell}<-${owner}`); return { ok: true }; },
    };
    return { p, raised, pins, released, cases };
  }
  test('medium → on the map only: nothing planned, nothing sent', () => {
    const f = fake();
    const m = buildOverlapMap([pr(1, 'pr-opened', ['a.ts']), pr(2, 'pr-opened', ['a.ts'])], POLICY, LIVE, T);
    expect(m.edges.map(e => [e.level, e.next])).toEqual([['medium', 'record-only']]);
    expect(overlapPlan(m, f.p)).toEqual([]);
    expect(f.raised).toEqual([]);
  });
  test('strong → one pin in order ⊕ a strong case · the pair gone → the case settles', () => {
    const f = fake();
    const m = buildOverlapMap([pr(9, 'ready', ['a.ts']), pr(8, 'ready', ['a.ts'])], POLICY, LIVE, T, () => ['a.ts']);
    for (const i of overlapPlan(m, f.p)) runOverlapItem(i, m, f.p, POLICY);
    expect(f.pins).toEqual([{ file: 'a.ts', prs: [8, 9] }]);
    expect(overlapPlan(m, f.p)).toEqual([]);
    const after = buildOverlapMap([pr(9, 'ready', ['a.ts'])], POLICY, LIVE, T);
    const items = overlapPlan(after, f.p);
    expect(items.map(i => i.action)).toEqual(['overlap-settle']);
    runOverlapItem(items[0]!, after, f.p, POLICY);
    expect(f.cases.get('strong:pr:8|pr:9')).toBe(false);
  });
  test('abandon: a quiet claimed cell → the cell door ⊕ one incident to the hand · a quiet PR → a triage case, no incident', () => {
    const f = fake();
    const old = [{ source: 'claim', atMs: T - 600 * MS_PER_MIN }];
    const m = buildOverlapMap([{ id: 'cell:Z', stage: 'claimed', cell: 'Z', seat: 'HAND-03', writer: 'HAND-03', files: ['z.ts'], evidence: old }, pr(5, 'pr-opened', ['y.ts'], { evidence: old, draft: true })], POLICY, LIVE, T);
    for (const i of overlapPlan(m, f.p)) runOverlapItem(i, m, f.p, POLICY);
    expect(f.released).toEqual(['Z<-HAND-03']);
    expect(f.raised).toEqual(['abandon:cell:Z@HAND-03']);
    expect([...f.cases.keys()].sort()).toEqual(['abandon:cell:Z', 'abandon:pr:5']);
  });
});
