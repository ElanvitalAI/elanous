import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit, type Job } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import { verdictHolds } from '../../../kit/gate-desk/verdict-wait.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-AB6693D6-5390-1-PROOF',
  title: 'Dispatch waiting reasons reflect observed outcomes',
  async run(ctx) {
    const kinds = loadJobKinds(), at = Date.parse('2026-12-28T01:00:00Z');
    const room = [{ host: 'vm1', free: 1 }];
    const deps = { nowMs: at, runnerHost: 'hq', alive: () => true, kill: () => {}, launch: (_job: Job) => 7, room: () => room, registryHosts: () => new Set(['vm1']) };
    const make = (name: string) => {
      const store = fileDeskStore(join(ctx.universeRoot, name));
      const job = submit(store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '12', head: 'a'.repeat(40) } }, at).job;
      return { store, job };
    };
    const a = make('answered'); let checking = false;
    const wrapped = { ...a.store, read: (key: string) => checking && key === a.job.key ? null : a.store.read(key), withLock: <T>(key: string, fn: () => T) => a.store.withLock(key, () => { checking = key === a.job.key; try { return fn(); } finally { checking = false; } }) };
    const ar = dispatchOnce(wrapped, kinds, { ...deps, answered: () => ({ receipt: 'receipt', why: 'found' }) });
    const b = make('claim'); let claiming = false;
    const claimStore = { ...b.store, withLock: <T>(key: string, fn: () => T) => b.store.withLock(key, () => { claiming = key === b.job.key; try { return fn(); } finally { claiming = false; } }) };
    const br = dispatchOnce(claimStore, kinds, { ...deps, spotSignal: () => claiming ? 'rebalance' : undefined });
    const c = make('changed');
    const cr = dispatchOnce(c.store, kinds, { ...deps, launch: j => { const { host: _host, runner: _runner, startedAt: _startedAt, ...queuedAgain } = c.store.read(j.key)!; c.store.write({ ...queuedAgain, status: 'queued' }); return 7; } });
    const d = make('unknown'); let added: Job | undefined;
    const dr = dispatchOnce(d.store, kinds, { ...deps, room: () => { added ??= submit(d.store, kinds, { kind: 'pregate-light', by: 'JUDGE', params: { pr: '13', head: 'b'.repeat(40) } }, at).job; return room; } });
    const actual = [ar.waiting?.find(w => w.key === a.job.key)?.why, br.waiting?.find(w => w.key === b.job.key)?.why, cr.waiting?.find(w => w.key === c.job.key)?.why, dr.waiting?.find(w => w.key === added?.key)?.why];
    const expected = ['answered check failed: job missing', 'claim check failed: host has spot signal', 'queue changed during dispatch', 'dispatch outcome unknown'];
    const holds = verdictHolds([d.store.read(added!.key)!], dr, []);
    ctx.recorder.event('dispatch-observations', { actual, holds });
    if (JSON.stringify(actual) !== JSON.stringify(expected) || holds !== null) return { ok: false, diff: `waiting reasons ${JSON.stringify(actual)}, unknown holds ${JSON.stringify(holds)}` };
    return { ok: true };
  },
}];
