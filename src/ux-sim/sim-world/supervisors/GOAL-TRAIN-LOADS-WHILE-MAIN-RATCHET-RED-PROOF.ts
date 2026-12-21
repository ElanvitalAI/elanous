import { join } from 'node:path';
import { readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { loadPipelineCheckPolicy } from '../../../kit/pipeline-check/index.js';
import * as live from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { pickTrain } from '../../../land-graph/train/queue.js';
import { emptyTrainResult } from '../../../land-graph/train/body.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-TRAIN-LOADS-WHILE-MAIN-RATCHET-RED-PROOF',
  title: 'Main ratchet RED prefers the repair and routes the cause repair once',
  async run(ctx) {
    const policy = parseLandTrainPolicy(live.loadLandTrainPolicyFile());
    const main = 'a'.repeat(40);
    const actual = [];
    for (const fixPr of [47531, undefined]) {
      const root = join(ctx.universeRoot, fixPr ? 'pin' : 'dispatch');
      const dir = loadPipelineCheckPolicy().sources.paths.conductor_dir!.replace('{stateRoot}', root);
      let tip = main;
      const gate = () => live.mainRatchetGate(root, () => tip, async () => fixPr
        ? [{ number: fixPr, title: '[OP] MAIN-RED-' + main.slice(0, 12).toUpperCase(), state: 'OPEN' as const }] : []);
      const rows = [1, 2, ...(fixPr ? [fixPr] : [])].map(pr => ({ pr, note: 'p0' }));
      const active = gate();
      const red = { event: 'train.main-red', main, signature: '[["ratchet","invariant failed"]]' };
      await Promise.all([active.observe(red), active.observe(red)]);
      const immediate = Object.keys(readLedger({ dir }).goals).length;
      const pick = async () => (await pickTrain({
        queue: { read: () => rows, take: prs => { for (const pr of prs) rows.splice(rows.findIndex(r => r.pr === pr), 1); }, requeue: () => {} },
        mainRatchet: gate(), // fresh serve process reads the persisted verdict
        resolve: async prs => ({ cars: prs.map(pr => ({ pr, head: String(pr), files: [String(pr)], changedLines: 1, priorRefusals: 0, receipt: 'green' })), skipped: [] }),
        ledger() {}, wait: async () => {}, runTrain: async () => emptyTrainResult(),
      }, policy, new Set(), new Set())).map(c => c.pr);
      const first = await pick();
      const second = await pick();
      const goals = Object.values(readLedger({ dir }).goals).map(g => [g.kind, g.status, g.priority]);
      const held = rows.map(r => r.pr);
      tip = 'b'.repeat(40);
      const resumed = await pick();
      actual.push([first, second, held, goals, immediate, resumed]);
    }
    ctx.recorder.event('main-ratchet', { actual });
    const expected = [[[47531, 1, 2], [], [], [], 0, []], [[1, 2], [], [], [['main-red', 'verified', 'P0']], 1, []]];
    return JSON.stringify(actual) === JSON.stringify(expected) ? { ok: true }
      : { ok: false, reason: 'repair-first boarding and one dispatch', diff: JSON.stringify({ actual, expected }) };
  },
}];
