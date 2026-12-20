import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { appendRx, cardRx, cardedRxState, loadElanLedgerPolicy, rxPath, rxRow } from '../../../kit/elan-ledger/index.js';
import { selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { postToDecideInbox, runOpDecide } from '../../../kit/op-decide/live.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-OP-DECIDE-RESOLVE-AFTER-VERIFY-PROOF',
  title: 'OP waits for a sub-loop restart and KPI recovery before resolving cover cards',
  async run(ctx) {
    const p = loadElanLedgerPolicy();
    const vars = { organ: 'tc' };
    const key = 'breach:TRAIN-MANAGER';
    const now = new Date('2026-12-19T10:00:00Z');
    const ref = 'super-cover:TC:breach:TRAIN-MANAGER:2026-12-19T10:00:00.000Z';
    const id = 'tc:self-breach:train-manager:lands_per_hour@2026-12-19T10:00:00Z';
    for (const edge of ['stale', 'breached', 'unmeasured', 'healthy']) {
      const root = join(ctx.universeRoot, edge);
      appendRx(rxPath(root, 'organ', vars, p), [rxRow({ id, elan: 'train-manager', kpi: 'lands_per_hour', symptom: 'low throughput',
        actor: 'TC', door: 'relaunch', due: '2026-12-19T10:30:00Z', verify: 'lands_per_hour >= 30', succession: ['OP'] }, now, p)], () => ({ organ: 'tc', owner: 'TC' }));
      cardRx(root, 'organ', vars, { rx: id, by: 'TC', card: ref, to: 'OP', why: key, seen: { actor: 'TC', step: 0 } }, now, p);
      const log = selfBreachLogPath(root, 'TC');
      mkdirSync(dirname(log), { recursive: true });
      writeFileSync(log, JSON.stringify({ at: now.toISOString(), result: 'cover-card', case: key, sub: 'TRAIN-MANAGER', carded: [{ id, family: 'organ', vars }] }) + '\n');
      postToDecideInbox(root, { at: now.toISOString(), from: 'TC', key, ref, body: 'Please recover throughput' });
      const file = join(root, 'loop-agents/train-manager/last-tick.json');
      mkdirSync(dirname(file), { recursive: true });
      const calls: string[] = [];
      const tick = (at: string) => {
        runOpDecide({ root, nowMs: Date.parse(at), heal: null, door: argv => {
          if (argv[0] === 'loop') calls.push(argv[0]);
          return { rc: 0, out: 'accepted' };
        }, ports: { triggerOf: () => 'train-manager-agent', deputyOf: () => 'TC', crownConflict: () => false, worktrees: () => null } });
        const state = cardedRxState(root, 'organ', vars, id, p);
        ctx.recorder.event('cover', { edge, at, state, launches: calls.length });
        return state;
      };
      if (tick('2026-12-19T10:01:00Z')?.pending !== true || calls.length !== 1) return simWorldFailure('rc=0 must leave the card pending');
      writeFileSync(file, JSON.stringify({ at: edge === 'stale' ? '2026-12-19T10:00:00Z' : '2026-12-19T10:02:00Z',
        kpiOk: true, flowKpiOk: edge === 'unmeasured' ? null : edge === 'stale' || edge === 'healthy' }));
      if (edge === 'healthy') {
        if (tick('2026-12-19T10:03:00Z')?.outcome !== 'resolved' || calls.length !== 1) return simWorldFailure('recovery must resolve on the next tick');
        continue;
      }
      if (tick('2026-12-19T10:03:00Z')?.pending !== true) return simWorldFailure(edge + ' evidence must leave the card pending');
      writeFileSync(file, JSON.stringify({ at: '2026-12-19T10:04:00Z', kpiOk: true, flowKpiOk: true }));
      if (tick('2026-12-19T10:05:00Z')?.outcome !== 'resolved' || calls.length !== 1) return simWorldFailure('verified recovery must close without another relaunch');
    }
    return { ok: true };
  },
}];
