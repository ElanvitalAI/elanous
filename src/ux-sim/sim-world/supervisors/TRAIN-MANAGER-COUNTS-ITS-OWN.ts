// TRAIN-MANAGER-COUNTS-ITS-OWN. 12-24 15:09: 75 landed in the hour, 16 of them by the system and 59 by the hand line. The organ read
// «75 ≥ 50, met» and did nothing. It is judged by what the system merged itself. No shadow mode: the shipped readers on a real train ledger,
// the shipped policy, the shipped door.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { organFlow } from '../../../kit/stage-capacity/index.js';
import { stageCapacityTick, stageFlowRead } from '../../../kit/stage-capacity/live.js';
import { loadSelfBreachPolicy, selfBreachTick } from '../../../kit/elan-organ/self-breach-act.js';
import type { SimWorldScenario } from '../types.js';

const id = 'TRAIN-MANAGER-COUNTS-ITS-OWN', NOW = Date.parse('2026-12-24T06:09:00.000Z'), MIN = 60_000;
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id, title: 'Landings by the hand line do not meet the train manager\'s goal',
  async run(ctx) {
    const fails: string[] = [];
    const read = (name: string, system: number, all: number, queue: number, ledger = true) => {
      const root = join(ctx.universeRoot, name);
      const row = (min: number, r: object) => JSON.stringify({ at: new Date(NOW - min * MIN).toISOString(), ...r });
      if (ledger) {
        mkdirSync(join(root, 'land-graph'), { recursive: true });
        writeFileSync(join(root, 'land-graph', 'train.jsonl'), [row(90, { event: 'individual.landed', lane: 'individual', pr: 900 }),
          // one of them is written by both doors: one landing
          ...Array.from({ length: system }, (_, i) => row(50 - i, { event: 'individual.landed', lane: 'individual', pr: 1000 + i })),
          row(1, { event: 'train.landed', pr: 1000 }), row(1, { event: 'train.landed', pr: 7, synthetic: true })].join('\n') + '\n');
      }
      const table = stageCapacityTick(root, NOW, 50, { landsPerHour: all, trainQueue: queue, idleWithWork: null, pregateWaiting: null, pregateRoom: null });
      const flow = stageFlowRead(root, 'TRAIN-MANAGER', 'train_throughput', new Date(NOW));
      const pulls: string[] = [];
      const act = selfBreachTick({ stateRoot: root, actor: 'TRAIN-MANAGER', now: new Date(NOW), flow, policy: loadSelfBreachPolicy(),
        levers: { 'land-order-pin': { pull: () => { pulls.push('pin'); return { ok: true, why: 'sim' }; } } } });
      ctx.recorder.event('own.read', { name, flow, land: table.stages.find(s => s.id === 'land')!.value, breached: act.breached });
      return { value: flow?.value ?? null, target: flow?.target, held: flow?.held, breached: act.breached, pulls: pulls.length, land: table.stages.find(s => s.id === 'land')!.value,
        same: JSON.stringify(flow) === JSON.stringify(organFlow(table, 'TRAIN-MANAGER', 'train_throughput')) };
    };
    const want = (name: string, got: ReturnType<typeof read>, w: Partial<ReturnType<typeof read>>) => {
      for (const [k, v] of Object.entries(w)) if (got[k as keyof typeof got] !== v) fails.push(`${name}.${k} ${String(got[k as keyof typeof got])}, want ${String(v)}`);
    };
    want('today', read('today', 16, 75, 38), { value: 16, target: 50, breached: true, pulls: 1, land: 75, same: true });
    want('met', read('met', 50, 75, 38), { value: 50, breached: false, pulls: 0 });
    // nothing waits for the train: short, but not its own jam
    want('empty', read('empty', 16, 75, 0), { value: null, held: 'starved:land', pulls: 0 });
    // the ledger is not there: 75 landings prove nothing about the system, 13 prove the shortfall
    want('unread', read('unread', 0, 75, 38, false), { value: null, pulls: 0 });
    want('unreadShort', read('unreadShort', 0, 13, 38, false), { value: 13, breached: true, pulls: 1 });
    return fails.length ? { ok: false, diff: fails.join(' · ') } : { ok: true };
  },
}];
