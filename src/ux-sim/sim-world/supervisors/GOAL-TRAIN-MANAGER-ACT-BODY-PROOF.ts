// Process lifecycle: setsid/double-fork/sync-busy/reaper/Windows/inherited-fd N/A: existing doors own their lifecycle.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ManagerDoors } from '../../../land-graph/train/manager-act.js';
import { liveDeps } from '../../../loop-agent/bodies/train-manager.js';
import { mainRatchetGate } from '../../../land-graph/train/live.js';
import { watchMainStatus } from '../../../land-graph/train/main-status.js';
import { selfBreachLogPath } from '../../../kit/elan-organ/lever-pulls.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { simWorldFailure, type SimWorldScenarioContext, type SimWorldScenario } from '../types.js';

export async function runProof(ctx: SimWorldScenarioContext, disabled = false) {
  const root = ctx.universeRoot;
  let now = new Date('2026-12-21T10:00:00Z');
  const codes = ['no-receipt', 'pregate-red', 'no-free-slot', 'review-required', 'tsc-preflight-red'];
  const doors = ['re-pregate', 'judge-request', 'fail-host', 'review-request', 'fail-repair'];
  const owners = ['GATE-DESK', 'REVIEW-LOOP', 'GUARDIAN', 'REVIEW-LOOP', 'RUN-DOCTOR'];
  const calls: string[] = [], escalations: string[] = [];
  const device: ManagerDoors = {
    async execute(t) { calls.push(t.door); return 'request:' + t.id; },
    escalate(key, to, evidence) { escalations.push(to); ctx.recorder.event('escalation', { key, to, evidence }); return 'mail:' + key; },
  };
  const file = join(root, 'land-graph', 'ledger.jsonl');
  mkdirSync(join(root, 'land-graph'), { recursive: true });
  const inject = (multiplier = 1) => writeFileSync(file, codes.flatMap((cls, rank) =>
    Array.from({ length: (5 - rank) * multiplier }, () => JSON.stringify({ at: new Date(+now - 1000).toISOString(), event: 'refused', cls, pr: rank + 101 }))).join('\n'));
  const rows = () => {
    const path = join(root, 'land-graph', 'manager-prescriptions.jsonl');
    return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
  };
  const fail = (why: string) => simWorldFailure(JSON.stringify(rows()), why);
  // Ops-value read/clamp is the real production read. Two door calls per tick must carry all five.
  const setting = await setOpsValue({ key: 'train-manager-act.yaml#per_tick', value: 2, by: 'OP', why: 'Synthetic carry-over proof' }, { stateRoot: root });
  if (!setting.ok) return fail('policy override unavailable');
  inject();
  const live = liveDeps(root, undefined, { managerDoors: device });
  const tick = () => disabled ? Promise.resolve() : live.refusals!(now);
  await tick();
  if (calls.length !== 2) return fail('act body must execute exactly the tick budget');
  await tick(); await tick(); await tick();
  const rx = rows().filter(r => r.event === 'prescription');
  if (rx.length !== 5 || Number(calls.length) !== 5) return fail('missing or duplicate prescriptions');
  for (let i = 0; i < 5; i++) if (rx[i].reason !== codes[i] || rx[i].count !== 5 - i || rx[i].door !== doors[i]
    || rx[i].owner !== owners[i] || !rx[i].requestId || rx[i].deadline !== '2026-12-21T11:00:00.000Z') return fail('incorrect door receipt');
  now = new Date(+now + 3_600_000); inject();
  await tick(); await tick(); await tick();
  if (escalations.join(',') !== 'TC' || rows().filter(r => r.event === 'escalation').length !== 1) return fail('one escalation to owner up required');
  now = new Date(+now + 60_000); inject(3); await tick(); await tick(); await tick();
  if (rows().filter(r => r.event === 'prescription').length !== 15 || escalations.length !== 1) return fail('spike did not execute or reset escalation');
  let head = 'a'.repeat(40), checks = 0;
  const gate = mainRatchetGate(root, () => head, async () => [], undefined, undefined, undefined, () => now);
  await gate.measured(head, { rc: 0, out: '' });
  head = 'b'.repeat(40);
  watchMainStatus(root, now, head); watchMainStatus(root, now, head);
  const manager = liveDeps(root, undefined, { verifier: { gate, ready: () => true, clock: () => now,
    check: async () => { checks++; return { rc: 0, out: '' }; } } });
  await manager.mainRed!(now, []); await manager.mainRed!(now, []);
  const info = readFileSync(join(root, 'land-graph', 'main-status-info.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  const breach = selfBreachLogPath(root, 'TRAIN-MANAGER');
  if (checks !== 1 || info.length !== 1 || info[0].result !== 'info' || !info[0].requestId
    || (existsSync(breach) && readFileSync(breach, 'utf8').includes('main_status_stale'))) return fail('stale GREEN spam or missing measurement');
  ctx.recorder.event('prescriptions', { rows: rows(), checks });
  return { ok: true as const };
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GOAL-TRAIN-MANAGER-ACT-BODY-PROOF',
  title: 'TRAIN-MANAGER executes hourly and spike doors, carries work and escalates once', run: runProof }];
