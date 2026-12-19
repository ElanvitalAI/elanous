import { join } from 'node:path';
import { tickLand, type LandDeps, type PrInfo, type Receipt } from '../../../land-graph/land-graph.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-46324-PROOF',
  title: 'Scale dispatch repair clears the refusal with a same-head green receipt',
  async run(ctx) {
    let pr: PrInfo = {
      number: 46324, head: 'a'.repeat(40), base: 'main', draft: false, state: 'OPEN',
      title: 'Split scale dispatch by responsibility', author: 'fixture',
      files: ['src/loop-agent/v3/scale-dispatch.test.ts'],
    };
    let receipt: Receipt = {
      head: pr.head, dir: ctx.universeRoot, rawDir: ctx.universeRoot, host: 'fixture',
      focused: ['src/loop-agent/v3/scale-dispatch.test.ts'],
      red: { failed: [{ name: 'rules', exit: 1 }] },
    };
    const landed: string[] = [];
    const deps: LandDeps = {
      stateRoot: join(ctx.universeRoot, 'scale-dispatch-repair'),
      mode: 'live', slots: 1, now: () => new Date('2026-12-14T10:00:00Z'),
      listPrs: async () => [pr], prNow: async () => pr,
      receipt: (number, head) => number === pr.number && head === receipt.head ? receipt : null,
      olderReceiptHead: () => null,
      focused: () => ({ pass: 21, fail: 0 }), security: () => [],
      land: async (candidate) => {
        landed.push(candidate.head);
        return { rc: 0, text: '' };
      },
      post: () => {}, record: () => {},
    };
    const refused = (await tickLand(deps)).decisions[0];
    pr = { ...pr, head: 'b'.repeat(40) };
    const waiting = (await tickLand(deps)).decisions[0];
    receipt = { ...receipt, head: pr.head, red: undefined };
    const admitted = (await tickLand(deps)).decisions[0];
    const outcomes = { refused: refused?.cls, waiting: waiting?.cls, admitted: admitted?.action, landed };
    ctx.recorder.event('land.repair.admission', outcomes);
    return refused?.cls === 'pregate-red' && waiting?.cls === 'no-receipt'
      && admitted?.action === 'land' && landed.length === 1 && landed[0] === pr.head
      ? { ok: true } : { ok: false, diff: JSON.stringify(outcomes) };
  },
}];
