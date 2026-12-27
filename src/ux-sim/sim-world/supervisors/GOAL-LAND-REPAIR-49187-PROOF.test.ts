import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';

test('49187 land tick requires a green receipt for the repaired supply head', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-supply-'));
  const pr: PrInfo = { number: 49187, head: 'b'.repeat(40), base: 'main', draft: false, state: 'OPEN',
    title: '[OP] Gate paid supply and score placement', author: 'COS', files: ['src/res-graphs/spot-workers.ts', 'src/kit/gate-desk/placement.ts'] };
  const receipts = new Map<string, ReturnType<LandDeps['receipt']>>();
  const deps: LandDeps = {
    stateRoot, mode: 'live', synthetic: true, slots: 1, now: () => new Date('2026-12-22T10:00:00Z'),
    listPrs: async () => [pr], prNow: async () => pr, receipt: (n, head) => receipts.get(n + '/' + head) ?? null,
    olderReceiptHead: () => null, focused: () => ({ pass: 5, fail: 0 }), security: () => [],
    land: async () => ({ rc: 0, text: '' }), post() {}, record() {},
  };
  try {
    receipts.set('49187/' + pr.head, { dir: stateRoot, head: pr.head, host: 'sim', rawDir: stateRoot,
      focused: ['src/ux-sim/sim-world/supervisors/GOAL-VALUE-RUBRIC-SUPPLY-PROOF.test.ts'], contractScenes: 'green' });
    const revised = { ...pr, head: 'c'.repeat(40) };
    expect((await tickLand({ ...deps, listPrs: async () => [revised], prNow: async () => revised })).decisions[0])
      .toMatchObject({ action: 'wait', cls: 'no-receipt' });
    expect((await tickLand(deps)).decisions[0]).toMatchObject({ action: 'land', pr: 49187 });
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});

test('50827 land tick accepts a green receipt for the repaired head', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'land-50827-'));
  const head = 'd'.repeat(40);
  const pr: PrInfo = { number: 50827, head, base: 'main', draft: false, state: 'OPEN',
    title: 'Repair supply merge', author: 'COS', files: ['src/res-graphs/spot-workers.ts'] };
  let receipt: ReturnType<LandDeps['receipt']> = null;
  let landCalls = 0;
  const deps: LandDeps = {
    stateRoot, mode: 'live', synthetic: true, slots: 1, now: () => new Date('2026-12-22T10:00:00Z'),
    listPrs: async () => [pr], prNow: async () => pr, receipt: (n, h) => n === 50827 && receipt?.head === h ? receipt : null,
    olderReceiptHead: () => null, focused: () => ({ pass: 5, fail: 0 }), security: () => [],
    land: async () => { landCalls++; return { rc: 0, text: '' }; }, post() {}, record() {},
  };
  try {
    const green = { dir: stateRoot, head: 'e'.repeat(40), host: 'sim', rawDir: stateRoot,
      focused: ['src/ux-sim/sim-world/supervisors/GOAL-VALUE-RUBRIC-SUPPLY-PROOF.test.ts'], contractScenes: 'green' as const };
    receipt = green;
    expect((await tickLand(deps)).decisions[0]).toMatchObject({ action: 'wait', cls: 'no-receipt' });
    expect(landCalls).toBe(0);
    receipt = { ...green, head, red: { failed: [{ name: 'merge-main', exit: 1 }], failure: 'MAIN_MERGE_CONFLICT' } };
    expect((await tickLand(deps)).decisions[0]).toMatchObject({ action: 'refuse', cls: 'merge-conflict' });
    expect(landCalls).toBe(0);
    receipt = { ...green, head };
    expect((await tickLand(deps)).decisions[0]).toMatchObject({ action: 'land', pr: 50827 });
    expect(landCalls).toBe(1);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
