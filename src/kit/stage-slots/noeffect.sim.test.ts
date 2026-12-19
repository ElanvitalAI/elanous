import { expect, test } from 'bun:test';
import { expectedGuardian, replayGuardian } from '../../ux-sim/sim-world/supervisors/guardian-knob-noeffect.js';
import { loadJobKinds } from '../gate-desk/live.js';
import type { Job } from '../gate-desk/index.js';
import { stageVerification } from './verify-demand.js';

test('GUARDIAN-KNOB-NOEFFECT-FALSE-FREEZE · two raises at flat throughput', () => {
  expect(replayGuardian()).toEqual(expectedGuardian);
});

test('in-flight slots reduce the cap budget, and land ignores moved and parked heads', () => {
  const head = 'a'.repeat(40);
  const kinds = loadJobKinds();
  const now = Date.parse('2026-12-19T13:17:00+09:00');
  const queued: Job = { schema: 1, key: 'q', kind: 'pregate-light', by: 'sim', status: 'queued', attempt: 1,
    submittedAt: new Date(now).toISOString(), queuedAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
    params: { pr: '1', head } };
  const verify = stageVerification(() => ({
    kinds, heads: new Map([[1, head], [2, head], [3, head]]), held: () => null,
    train: [{ pr: 1, note: 'head=' + head }, { pr: 2, note: 'head=' + 'b'.repeat(40) }, { pr: 3, note: 'parked: repair-lane' }],
    jobs: [queued, { ...queued, key: 'r', status: 'running', host: 'fixture' }],
    hosts: [{ host: 'fixture', free: 2, slotCap: 3 }],
  }), now);
  const stageCap = 2;
  const runningPregates = 1;
  expect(verify('test', stageCap, null, 3)).toEqual({ demand: 1, hostRoom: 2, capRoom: stageCap - runningPregates });
  expect(verify('land', stageCap, 3, 3)).toEqual({ demand: 1, hostRoom: 3, capRoom: stageCap });
});

test('land reserves only running and runnable queued slots alongside stale, cancelled and expired jobs', () => {
  const now = Date.parse('2026-12-19T13:17:00+09:00');
  const at = new Date(now).toISOString();
  const head = 'a'.repeat(40);
  const base = loadJobKinds();
  const kinds = new Map(base.kinds);
  kinds.set('land-run', { ...kinds.get('land-run')!, queuedMaxMin: 10 });
  const job = (pr: number): Job => ({ schema: 1, key: String(pr), kind: 'land-run', by: 'sim',
    status: 'queued', attempt: 1, submittedAt: at, queuedAt: at, updatedAt: at, params: { pr: String(pr), head } });
  const verify = stageVerification(() => ({
    kinds: { ...base, kinds }, held: () => null, hosts: [],
    heads: new Map([1, 2, 3, 4, 5, 6].map(pr => [pr, pr === 3 ? 'b'.repeat(40) : head] as const)),
    train: [{ pr: 6, note: 'head=' + head }],
    jobs: [job(1), { ...job(2), status: 'running' }, job(3),
      { ...job(4), cancellation: { by: 'sim' } }, { ...job(5), queuedAt: new Date(0).toISOString() }],
  }), now);
  const stageCap = 5;
  const reservedSlots = 2; // Runnable PR 1 and running PR 2.
  expect(verify('land', stageCap, 3, 1)).toEqual({ demand: 1, hostRoom: 3, capRoom: stageCap - reservedSlots });
});
