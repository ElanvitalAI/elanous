import { join } from 'node:path';
import { decideSet } from '../../../kit/op-phase/index.js';
import { appendRow, liveCaps, livePhasePolicy, standingTargets } from '../../../kit/op-phase/live.js';
import { stageCapacityTick, stageFlowRead } from '../../../kit/stage-capacity/live.js';
import { selfBreachTick } from '../../../kit/elan-organ/self-breach-act.js';
import { landOrderPinLever, liveOrderPinPorts } from '../../../kit/elan-organ/self-levers-train.js';
import { readRuntimePins } from '../../../kit/lane-pins/index.js';
import type { SimWorldScenario } from '../types.js';

const id = 'GOAL-TM-SILENT-AND-TARGET-50-PROOF';
const actor = 'TRAIN-MANAGER';
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'TRAIN-MANAGER recalculates queue pressure when OP changes the target between ticks',
  async run(ctx) {
    const now = new Date('2026-12-18T07:27:00Z');
    const policy = livePhasePolicy();
    const standing = standingTargets();
    const change = decideSet({ phase: 'ACCEL', by: 'OP', why: id, land: 30, budgets: {},
      untilMs: Date.parse('2026-12-18T09:26:00Z') }, policy, standing, liveCaps(policy), new Date('2026-12-18T07:26:00Z'));
    if (!change.ok) throw new Error(change.error);
    // Replay 13/h. Ten waiting cars clear the queue threshold at 30/h but not at 50/h.
    for (const trainQueue of [10, 0]) {
      const stateRoot = join(ctx.universeRoot, String(trainQueue));
      const table = stageCapacityTick(stateRoot, Date.parse('2026-12-18T07:25:00Z'), standing.landsPerHour,
        { landsPerHour: 13, trainQueue, idleWithWork: null, pregateWaiting: null, pregateRoom: null });
      appendRow(stateRoot, change.row);
      const flow = stageFlowRead(stateRoot, actor, 'train_throughput', now);
      const stale = stageFlowRead(stateRoot, actor, 'train_throughput', new Date('2026-12-18T08:27:00Z'));
      if (stale !== null) return { ok: false, diff: 'Phase change revived an expired sample' };
      const pin = landOrderPinLever({
        ...liveOrderPinPorts(stateRoot),
        ledger: () => [{ event: 'refused', cls: 'merge-conflict', at: now.toISOString(), pr: 2, head: 'h2' }],
        prs: () => [1, 2].map(number => ({ number, head: 'h' + number, base: 'main', state: 'OPEN' as const,
          draft: false, title: id, files: [id] })),
      });
      const tick = () => selfBreachTick({ stateRoot, actor, now, flow, levers: { 'land-order-pin': pin } });
      const first = tick();
      const duplicate = tick();
      const pins = readRuntimePins(stateRoot, now.getTime());
      const evidence = { trainQueue, before: table.landTarget, flow, pulls: first.pulled.length, pins };
      ctx.recorder.event('train.phase-change', evidence);
      if (table.landTarget !== 50 || flow?.target !== 30 || duplicate.pulled.length ||
          (trainQueue ? flow.value !== 13 || first.pulled.length !== 1 || pins.length !== 1 || pins[0]?.prs.join() !== '2,1'
            : flow.value !== null || !flow.held || first.pulled.length || pins.length))
        return { ok: false, diff: JSON.stringify(evidence) };
    }
    return { ok: true };
  },
}];
