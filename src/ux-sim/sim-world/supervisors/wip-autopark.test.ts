// WIP-GUARD-AUTOPARK sim scenes under bun test (seeds 1–5 × legacy/graph) ⊕ literal unit checks of the pure parts — the pack
// rows in sim-world-supervisors.yaml run the same module through `eln sim world run supervisors`.
import { afterEach, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './wip-autopark.js';
import { autoParkOf, evidencePrs } from '../../../kit/work-pull/autopark.js';
import { markAutoPark, parsePrRefs } from '../../../kit/work-pull/autopark-live.js';
import { handSwitch, slowReasonOf } from '../../../kit/work-pull/hand-switch.js';
import { readJsonlTail } from '../../../kit/work-pull/hand-switch-live.js';

setDefaultTimeout(240_000);
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('the scene list is literal', () => {
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-WIP-AUTOPARK', 'SUP-HAND-SWITCH-KPI']);
});

for (const scene of simWorldScenarios) {
  test(`${scene.id} · seeds 1–5 × legacy/graph green`, async () => {
    const out: string[] = [];
    for (const engine of ['legacy', 'graph'] as const) for (const seed of [1, 2, 3, 4, 5]) {
      const universeRoot = mkdtempSync(join(tmpdir(), `sim-wip-autopark-${scene.id}-`)); dirs.push(universeRoot);
      const ctx = { world: 'supervisors', scenarioId: scene.id, seed, engine, universeRoot, recorder: { event: () => {} },
        random: () => 0.5, device: () => { throw new Error('no device'); } } as unknown as SimWorldScenarioContext;
      const r = await scene.run(ctx);
      out.push(`${engine}:${seed}:${r.ok ? 'ok' : `${(r as { reason?: string }).reason} ${(r as { diff?: string }).diff}`}`);
    }
    expect(out).toEqual(['legacy', 'graph'].flatMap((e) => [1, 2, 3, 4, 5].map((s) => `${e}:${s}:ok`)));
  });
}

const H = '7bda80c6f04bda639c4708a5137ecfe9c4ff697e';
const facts = (over: Partial<Parameters<typeof autoParkOf>[1]> = {}): Parameters<typeof autoParkOf>[1] => ({
  receipts: [{ pr: 41085, head12: '7bda80c6f04b', status: 'LIGHT_PASS_NOT_FULL_GATE', atMs: 1_000 }],
  verdicts: [],
  prOf: (n) => (n === 41085 ? { number: 41085, head: H, draft: false } : undefined),
  ...over,
});

test('evidencePrs: only structured pr:<N> lines, deduped · prose «PR #N» never counts', () => {
  expect(evidencePrs('측정 PR #40947 · #40950\npr:41085\nfile:/a/receipt.json\npr:41085\npr:7 \n x pr:9')).toEqual([41085, 7]);
  expect(evidencePrs(undefined)).toEqual([]);
});

test('autoParkOf: ready ⊕ same-head green → awaiting-verdict (JUDGE-BUTLER) · PASS verdict → awaiting-land (TRAIN-MANAGER) · HOLD → hold', () => {
  const cell = { evidence: 'x\npr:41085' };
  expect(autoParkOf(cell, facts())).toEqual({ pr: 41085, head12: '7bda80c6f04b', wait: 'awaiting-verdict', owner: 'JUDGE-BUTLER', readyAtMs: 1_000 });
  expect(autoParkOf(cell, facts({ verdicts: [{ pr: 41085, head12: '7bda80c6f04b', kind: 'jud', verdict: 'PASS' }] }))?.owner).toBe('TRAIN-MANAGER');
  expect(autoParkOf(cell, facts({ verdicts: [{ pr: 41085, head12: '7bda80c6f04b', kind: 'hold', verdict: 'hold' }] }))?.wait).toBe('hold');
});

test('autoParkOf: draft · red receipt · FAIL verdict · moved local head · no receipt → null (owner work)', () => {
  const cell = { evidence: 'pr:41085' };
  expect(autoParkOf(cell, facts({ prOf: () => ({ number: 41085, head: H, draft: true }) }))).toBeNull();
  expect(autoParkOf(cell, facts({ receipts: [{ pr: 41085, head12: '7bda80c6f04b', status: 'RED', atMs: 1 }] }))).toBeNull();
  expect(autoParkOf(cell, facts({ verdicts: [{ pr: 41085, head12: '7bda80c6f04b', kind: 'jud', verdict: 'FAIL' }] }))).toBeNull();
  expect(autoParkOf(cell, facts({ localHeadOf: () => '2222222222222222222222222222222222222222' }))).toBeNull();
  expect(autoParkOf(cell, facts({ receipts: [] }))).toBeNull();
  expect(autoParkOf({ evidence: 'no pr here' }, facts())).toBeNull();
  // review r1: a PASS / HOLD verdict never parks without a same-head green receipt · green ⊕ red on one head = owner work
  expect(autoParkOf(cell, facts({ receipts: [], verdicts: [{ pr: 41085, head12: '7bda80c6f04b', kind: 'jud', verdict: 'PASS' }] }))).toBeNull();
  expect(autoParkOf(cell, facts({ receipts: [], verdicts: [{ pr: 41085, head12: '7bda80c6f04b', kind: 'hold', verdict: 'hold' }] }))).toBeNull();
  expect(autoParkOf(cell, facts({ receipts: [{ pr: 41085, head12: '7bda80c6f04b', status: 'PASS', atMs: 1 }, { pr: 41085, head12: '7bda80c6f04b', status: 'RED', atMs: 2 }] }))).toBeNull();
  expect(autoParkOf(cell, facts({ verdicts: [{ pr: 41085, head12: '7bda80c6f04b', kind: 'jud', verdict: 'PASS' }, { pr: 41085, head12: '7bda80c6f04b', kind: 'judb', verdict: 'FAIL' }] }))).toBeNull();
});

test('autoParkOf: a cited merged/closed PR (not in the snapshot) is skipped · the open one decides', () => {
  expect(autoParkOf({ evidence: 'pr:40001\npr:41085' }, facts())?.pr).toBe(41085);
  expect(autoParkOf({ evidence: 'pr:40001' }, facts())).toBeNull();
});

test('parsePrRefs: <sha> <prefix>/<N> lines only', () => {
  const text = `${H} refs/remotes/pr/41085\nzzz refs/remotes/pr/1\n${'a'.repeat(40)} refs/remotes/origin/main\n${'B'.repeat(40)} refs/remotes/pr/7\n`;
  expect([...parsePrRefs(text).entries()]).toEqual([[41085, H], [7, 'b'.repeat(40)]]);
});

test('markAutoPark: first cell ⊕ pr ⊕ head writes one line · repeat → false · new head → true', () => {
  const d = mkdtempSync(join(tmpdir(), 'autopark-marks-')); dirs.push(d);
  const p = join(d, 'steward', 'auto-park.jsonl');
  const row = { at: '2026-12-01T06:20:00.000Z', seat: 'HAND-AGY-2', cell: 'LOOP-TAB-PARITY', pr: 41085, head12: '7bda80c6f04b', wait: 'awaiting-verdict', owner: 'JUDGE-BUTLER' };
  expect([markAutoPark(p, row), markAutoPark(p, row), markAutoPark(p, { ...row, head12: '000000000000' })]).toEqual([true, false, true]);
  expect(readFileSync(p, 'utf8').trim().split('\n').length).toBe(2);
  expect(readJsonlTail(p, 1_000_000).map((r) => r.head12)).toEqual(['7bda80c6f04b', '000000000000']);
});

test('handSwitch: p50 of closed episodes (even count = mean of the middle two) · open under the threshold is not slow', () => {
  const now = Date.parse('2026-12-01T06:00:00.000Z');
  const m = (x: number): number => now - x * 60_000;
  const h = handSwitch({ nowMs: now, windowMs: 86_400_000, slowMin: 10, raised: new Set(), pulls: [],
    claims: [{ seat: 'H1', atMs: m(50), cell: 'A' }, { seat: 'H1', atMs: m(38), cell: 'B' }, { seat: 'H2', atMs: m(50), cell: 'C' }, { seat: 'H2', atMs: m(36), cell: 'D' }, { seat: 'H3', atMs: m(50), cell: 'E' }],
    handoffs: [{ seat: 'H1', atMs: m(40), why: 'ready', ref: '#1', cells: ['A'] }, { seat: 'H2', atMs: m(40), why: 'block', ref: 'C' }, { seat: 'H3', atMs: m(5), why: 'block', ref: 'E' }] });
  expect([h.p50Min, h.closed, h.slow.length]).toEqual([3, 2, 0]);
});

test('slowReasonOf: ✋ first · newest pull row decides · none = 연료', () => {
  const rows = [{ seat: 'H', atMs: 10, outcome: 'empty' }, { seat: 'H', atMs: 20, outcome: 'wip' }];
  expect(slowReasonOf('H', 0, rows, new Set(['H']))).toBe('✋');
  expect(slowReasonOf('H', 0, rows, new Set())).toBe('WIP 막힘');
  expect(slowReasonOf('H', 15, [{ seat: 'H', atMs: 16, outcome: 'empty' }], new Set())).toBe('준비 칸 0');
  expect(slowReasonOf('H', 30, rows, new Set())).toBe('연료');
});
