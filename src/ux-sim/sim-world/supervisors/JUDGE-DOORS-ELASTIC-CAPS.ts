import { deepStrictEqual, equal } from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { loadSelfBreachPolicy, selfBreachLogPath, selfBreachTick, type SelfRow } from '../../../kit/elan-organ/self-breach-act.js';
import type { SimWorldScenario } from '../types.js';
import { judgeWorld } from './dsp-tick-budget-resume.js';

export async function proveElasticCaps(root: string) {
  mkdirSync(root, { recursive: true });
  const w = judgeWorld({ cells: 30, root });
  const mem = fileMemory(root);
  const first = await w.tick();
  equal(first.signed.length, 30, 'demand above the old fixed sign limit must drain');
  equal(new Set(first.signed).size, 30);
  equal((await w.tick()).signed.length, 0);
  deepStrictEqual(mem.cases().find(c => c.kind === 'sign')?.extra?.signBudget,
    { id: 'judge-sign', demand: 30, room: 0, used: 0, floor: 6, ceiling: 500, cap: 30 });

  const actor = 'JUDGE-BUTLER';
  const rules = loadSelfBreachPolicy().actors[actor]!.levers;
  const rows = (n: number, why: string) => Array.from({ length: n }, (_, i) => ({ cell: why + i, lane: 'evidence', why }));
  const scaleQueue = rows(9, 'contract scene unregistered').map(r => ({ ...r, reason: 'sign-refused', pr: 1, head: 'a'.repeat(40) }));
  const queue = [...rows(11, 'scene receipt'), ...rows(8, 'core review'), ...rows(5, 'synthetic'), ...scaleQueue];
  const calls: string[] = [];
  function exercise(hour: number, occupied: number, empty = false) {
    writeFileSync(join(mem.root, 'last-scale.json'), JSON.stringify({ maxParallel: 10, capsules: occupied }));
    writeFileSync(join(mem.root, 'last-tick.json'), JSON.stringify(empty ? { queue: [] } : { queue, scaleQueue }));
    const now = new Date(Date.parse(first.at) + hour * 3_600_000);
    const levers = Object.fromEntries(rules.map(({ lever }) => [lever, { pull() {
      calls.push(lever);
      return { ok: false, why: 'Synthetic refusal' };
    } }]));
    selfBreachTick({ stateRoot: root, actor, now, levers, flow: { kpi: 'greens_per_hour', dir: 'at_least', target: 10, value: 0 } });
    const log = readFileSync(selfBreachLogPath(root, actor), 'utf8').trim().split('\n').map(l => JSON.parse(l) as SelfRow);
    return Object.fromEntries(log.filter(r => r.at === now.toISOString() && r.budget).map(r => [r.budget!.id, r.budget!.cap]));
  }
  deepStrictEqual(exercise(1, 3, true), { 'judge-review-core-request': 0, 'judge-scene-request': 0, 'judge-scene-author': 0, 'judge-rerequest': 0, 'judge-defect-bundle': 0 });
  equal(calls.length, 0);
  deepStrictEqual(exercise(2, 3), { 'judge-review-core-request': 8, 'judge-scene-request': 7, 'judge-scene-author': 7, 'judge-rerequest': 33, 'judge-defect-bundle': 3 });
  equal(calls.length, 5);
  const busy = exercise(3, 10);
  equal(busy['judge-scene-request'], 4);
  equal(busy['judge-scene-author'], 4);
  return { signed: first.signed.length, busy };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'JUDGE-DOORS-ELASTIC-CAPS',
  title: 'Judge doors adapt to synthetic demand and runner capacity',
  async run(ctx) {
    ctx.recorder.event('judge.elastic-caps', await proveElasticCaps(join(ctx.universeRoot, 'judge-caps')));
    return { ok: true };
  },
}];
