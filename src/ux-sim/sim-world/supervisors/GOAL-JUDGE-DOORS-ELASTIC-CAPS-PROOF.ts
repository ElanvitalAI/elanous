import { spawnSync } from 'node:child_process';
import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { judgeCap, judgeGuards } from '../../../kit/elan-organ/judge-caps.js';
import { loadSelfAuthority, loadSelfBreachPolicy, selfBreachLogPath, selfBreachTick, type SelfRow } from '../../../kit/elan-organ/self-breach-act.js';
import type { SimWorldScenario } from '../types.js';
import { judgeWorld } from './dsp-tick-budget-resume.js';

const hourMs = 3_600_000;

export async function interruptSign(root: string) {
  const w = judgeWorld({ cells: 2, root });
  const sign = w.ports.sign;
  w.ports.sign = (...args) => {
    sign(...args);
    writeFileSync(join(root, 'ledger.json'), JSON.stringify({ ...w.cells.get(args[0]), updatedAt: new Date(w.now()).toISOString() }));
    process.kill(process.pid, 'SIGKILL');
  };
  await w.tick();
}

async function proveRestart(ceiling: number) {
  const w = judgeWorld({ cells: 2 });
  try {
    const mem = fileMemory(w.root);
    mem.writeState({ ...mem.readState(), signTimes: Array<number>(ceiling - 1).fill(w.now()) });
    const child = spawnSync(process.execPath, ['-e',
      `import { interruptSign } from ${JSON.stringify(import.meta.path)}; await interruptSign(process.argv[1]);`, w.root],
      { encoding: 'utf8', timeout: 15_000 });
    equal(child.signal, 'SIGKILL', child.stderr || String(child.error));
    const green = JSON.parse(readFileSync(join(w.root, 'ledger.json'), 'utf8'));
    equal(green.status, 'green');
    w.cells.set(green.id, green);
    w.advance(10_000);
    equal((await w.tick()).signed.length, 0, 'Restart must keep the last slot charged');
    equal(mem.readState().signTimes?.length, ceiling);
    equal((await w.tick()).signed.length, 0);
  } finally { w.dispose(); }
}

async function proveLostAcknowledgement(ceiling: number) {
  const w = judgeWorld({ cells: 2 });
  try {
    const mem = fileMemory(w.root);
    mem.writeState({ ...mem.readState(), signTimes: Array<number>(ceiling - 1).fill(w.now()) });
    const sign = w.ports.sign;
    w.ports.sign = (...args) => {
      sign(...args);
      throw new Error('Lost acknowledgement after green');
    };
    const tick = await w.tick();
    equal([...w.cells.values()].filter(c => c.status === 'green').length, 1, 'Only one hourly slot remained');
    equal(tick.signed.length, 1);
    equal(mem.cases().some(c => c.kind === 'sign-refused'), false);
    equal(mem.readState().signTimes?.length, ceiling);
    w.ports.sign = sign;
    equal((await w.tick()).signed.length, 0);
  } finally { w.dispose(); }
}

async function proveLateSign() {
  const w = judgeWorld({ cells: 1 });
  try {
    const mem = fileMemory(w.root);
    const sign = w.ports.sign;
    w.ports.sign = (...args) => { w.advance(90_000); sign(...args); };
    equal((await w.tick()).signed.length, 1);
    const completed = w.now();
    w.advance(hourMs - 1);
    await w.tick();
    deepStrictEqual(mem.readState().signTimes, [completed]);
    w.advance(1);
    await w.tick();
    deepStrictEqual(mem.readState().signTimes, []);
  } finally { w.dispose(); }
}

export async function proveCaps() {
  const w = judgeWorld({ cells: 30 });
  try {
    const mem = fileMemory(w.root);
    const first = await w.tick();
    equal(first.signed.length, 30);
    equal(new Set(first.signed).size, 30);
    equal((await w.tick()).signed.length, 0);
    const guards = loadSelfAuthority('tc', 'judge-sign')!.guards!;
    await proveLostAcknowledgement(guards.ceiling);
    await proveRestart(guards.ceiling);
    await proveLateSign();
    const budget = mem.cases().find(c => c.kind === 'sign')!.extra!.signBudget;
    deepStrictEqual(budget, { id: 'judge-sign', ...guards, demand: 30, used: 0, room: 0, cap: 30 });
    equal(judgeCap('judge-sign', guards, 0, 0, 30).cap, guards.floor);
    equal(judgeCap('judge-sign', guards, 1000, 0).cap, guards.ceiling);
    ok(guards.ceiling < 1000);
    const spike = judgeWorld({ cells: 1000 });
    try {
      const memory = fileMemory(spike.root);
      const recent = Array<number>(guards.ceiling - 1).fill(Date.parse(first.at));
      memory.writeState({ ...memory.readState(), signTimes: [...recent, Date.parse(first.at) - 3_600_000] });
      equal((await spike.tick()).signed.length, 1);
      equal((await spike.tick()).signed.length, 0);
    } finally { spike.dispose(); }
    deepStrictEqual(judgeGuards({ owner: 'JUDGE-BUTLER', per_hour_floor: 8, per_hour_ceiling: 3.8 }), { floor: 3, ceiling: 3 });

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
        return { ok: false, why: 'Synthetic refusal to visit the next lever' };
      } }]));
      selfBreachTick({ stateRoot: w.root, actor, now, levers, flow: { kpi: 'greens_per_hour', dir: 'at_least', target: 10, value: 0 } });
      const log = readFileSync(selfBreachLogPath(w.root, actor), 'utf8').trim().split('\n').map(l => JSON.parse(l) as SelfRow);
      return Object.fromEntries(log.filter(r => r.at === now.toISOString() && r.budget).map(r => [r.budget!.id, r.budget!.cap]));
    }
    deepStrictEqual(exercise(1, 3, true), Object.fromEntries(rules.map(r => [r.authority, loadSelfAuthority('tc', r.authority)!.guards!.floor])));
    equal(calls.length, 4);
    deepStrictEqual(exercise(2, 3), { 'judge-review-core-request': 8, 'judge-scene-request': 7,
      'judge-rerequest': 33, 'judge-defect-bundle': 3 });
    equal(calls.length, 8);
    const busy = exercise(3, 10);
    equal(busy['judge-scene-request'], loadSelfAuthority('tc', 'judge-scene-request')!.guards!.floor);
    return { signed: first.signed.length, busy };
  } finally { w.dispose(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-JUDGE-DOORS-ELASTIC-CAPS-PROOF',
  title: 'Judge doors follow their queue and available runners',
  async run(ctx) {
    ctx.recorder.event('judge.caps', await proveCaps());
    return { ok: true };
  },
}];
