// BLOCK-CHURN-AT-DOOR sim scene under bun test (seeds 1–5 inside one run) — the pack row in sim-world-supervisors.yaml runs
// the same module through `eln sim world run supervisors`.
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './block-churn.js';
import { climbTarget, parsePullPolicy } from '../../../kit/work-pull/index.js';
import { blockWipRefusal } from '../../../kit/work-pull/seat-wip.js';
import { buildHandPool } from '../../../seat/hand-pool.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

test('SUP-BLOCK-CHURN-AT-DOOR · seeds 1–5 green', async () => {
  const events: Array<{ kind: string; data: unknown }> = [];
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-block-churn-')); dirs.push(universeRoot);
  const ctx = {
    world: 'supervisors', scenarioId: 'SUP-BLOCK-CHURN-AT-DOOR', seed: 1, engine: 'legacy', universeRoot,
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
    random: () => 0.5, device: () => { throw new Error('no device'); },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((s) => s.id)).toEqual(['SUP-BLOCK-CHURN-AT-DOOR']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  const rows = (events.find((e) => e.kind === 'block-churn-at-door')?.data as { rows: Array<{ seed: number }> }).rows;
  expect(rows.map((r) => r.seed)).toEqual([1, 2, 3, 4, 5]);
});

test('climb ladder: the first rung that is not the owner · none above → undefined', () => {
  expect(climbTarget('OP', ['OP', 'SHADOW'])).toBe('SHADOW');
  expect(climbTarget('tc', ['OP', 'SHADOW'])).toBe('OP');
  expect(climbTarget('OP', ['OP'])).toBeUndefined();
});

test('policy: escalate_to list · open_blocks_per_hand · reoffer_after_reblock parse; bad values throw', () => {
  const base = `version: 1
coordinator_depths: [1, 2]
order: { priorities: [P0] }
writer: { lease_min: 45, progress: [claim] }
`;
  const p = parsePullPolicy(`${base}block:
  resolve_on: [reply-to]
  clock: { answer_min: 45, escalate_min: 65, release_min: 90, escalate_to: [op, shadow], sender: block-clock }
  open_blocks_per_hand: 3
  reoffer_after_reblock: false
`);
  expect([p.blockClock?.escalateTo, p.blockClock?.escalateLadder, p.blockMaxOpenPerHand, p.reofferAfterReblock]).toEqual(['OP', ['OP', 'SHADOW'], 3, false]);
  const plain = parsePullPolicy(`${base}block: { resolve_on: [reply-to] }\n`);
  expect([plain.blockMaxOpenPerHand, plain.reofferAfterReblock]).toEqual([null, true]);
  expect(() => parsePullPolicy(`${base}block: { resolve_on: [reply-to], open_blocks_per_hand: 0 }\n`)).toThrow('open_blocks_per_hand');
  expect(() => parsePullPolicy(`${base}block: { resolve_on: [reply-to], reoffer_after_reblock: maybe }\n`)).toThrow('reoffer_after_reblock');
});

test('block refusal order: own PR cell → other WIP → cap · nothing held → undefined', () => {
  const p = { blockMaxOpenPerHand: 3 };
  expect(blockWipRefusal('H-1', 'C-1', { heldActive: [], prCells: [{ pr: 7, cell: 'C-1' }], activePrCells: [], openBlocksByMe: 9 }, p)).toContain('#7');
  expect(blockWipRefusal('H-1', 'C-1', { heldActive: ['C-2'], prCells: [], activePrCells: [], openBlocksByMe: 0 }, p)).toContain('eln work release C-1');
  expect(blockWipRefusal('H-1', 'C-1', { heldActive: [], prCells: [], activePrCells: [], openBlocksByMe: 3 }, p)).toContain('max 3');
  expect(blockWipRefusal('H-1', 'C-1', { heldActive: [], prCells: [], activePrCells: [], openBlocksByMe: 2 }, p)).toBeUndefined();
  expect(blockWipRefusal('H-1', 'C-1', { heldActive: [], prCells: [], activePrCells: [], openBlocksByMe: 99 }, { blockMaxOpenPerHand: null })).toBeUndefined();
});

test('hand pool: an old (alias) name is not a pool row', () => {
  const ladder = { hq: 'HQ', depthOf: (s: string) => (s === 'HQ' ? 1 : s === 'CO' ? 2 : 3), parentOf: (s: string) => (s === 'HQ' ? '' : s === 'CO' ? 'HQ' : 'CO') };
  const pool = buildHandPool({ now: Date.parse('2026-11-29T20:00:00Z'), seats: new Set(['HQ', 'CO', 'HAND-1', 'OLD-1', 'HAND-2']), ladder, cells: [], history: [],
    aliases: new Map([['OLD-1', 'HAND-1']]) });
  expect(pool.map((h) => h.seat)).toEqual(['HAND-1', 'HAND-2']);
});
