import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runGreenCommand } from '../../../kit/grid/green-command.js';
import type { MeasurementResult, Proposal } from '../../../kit/undo-records/measure.js';
import type { SimWorldScenario } from '../types.js';
import { saw } from './saw.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-COMMAND-FALSE-GOES-DOWN', title: 'A false cell lowers the running command once',
  async run(ctx) {
    try {
      let now = 1_000, stored = 0;
      const proposal: Proposal = { cell: 'FALSE', row: 'C1', text: 'The scene proves the cell', scene: 'fleet/FALSE', parts: [{ text: 'the promise', patch: 'synthetic' }] };
      const measured: MeasurementResult = { reason: '', withRunId: 'with', withoutRunId: 'without', record: { cell: proposal.cell, row: proposal.row, part: proposal.parts[0]!.text, rowHash: 'hash', scene: proposal.scene, sceneFiles: {}, productFiles: {}, commit: 'main', patch: 'synthetic', firstRedLine: '', greenSeeds: [1, 2, 3, 4, 5], without: 'green', server: 'other-server', time: 'now' } };
      const doors = { dir: join(ctx.universeRoot, 'doors'), now: () => now, hosts: () => ['other-server'], start: () => {},
        answer: () => [measured], store: () => { stored++; } };
      const request = { root: ctx.universeRoot, now: () => now, state: () => { if (now > 100_000) throw Error('the board is locked'); return { at: now, main: 'main', yellow: 0, cells: [], tookMs: 0, unavailable: now > 60_000 ? ['the stamps'] : [] }; },
        ended: () => [{ batch: 'false-batch', endedAt: 500, past: ['captain'], money: null, proposals: [proposal], cells: ['FALSE'], givenUp: [] }], doors,
        doorPolicy: { doors: 1, attempts: 1, doorMs: 60_000, cells: 1 },
        history: { step: 3, changedAt: 0, outcomes: [], lowered: [], lost: [] }, policy: { sample: 5, share: 0.9, stepMax: 5 },
        steps: [{ step: 1, chunks: 1, cells: 5, hqLoad: 70 }, { step: 2, chunks: 1, cells: 20, hqLoad: 70 }, { step: 3, chunks: 3, cells: 20, hqLoad: 70 }], width: 3 };
      const first = await runGreenCommand(request); assert.equal(first.step.step, 3); assert.equal(stored, 0);
      now += 60_000;
      const second = await runGreenCommand(request); assert.equal(second.step.step, 2); assert.match(second.step.why, /FALSE/u); assert.equal(stored, 0);
      assert.deepEqual(second.plan.chunks, []); assert.match(second.plan.why, /cannot read: the stamps/u, 'what cannot be read lends nothing, and the false cell still lowers the step');
      now += 60_000;
      const third = await runGreenCommand(request); assert.equal(third.step.step, 2); assert.equal(stored, 0); assert.match(third.plan.why, /the board is locked/u); assert.equal(third.plan.at, now, 'the old plan is replaced at once');
      return { ok: true };
    } catch (error) { return { ok: false, reason: 'false cell did not lower the graph', diff: saw(error) }; }
  },
}];
