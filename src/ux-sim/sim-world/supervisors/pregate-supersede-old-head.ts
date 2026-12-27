import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, submit } from '../../../kit/gate-desk/index.js';
import { loadJobKinds } from '../../../kit/gate-desk/live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-SUPERSEDE-OLD-HEAD',
  title: 'New PR head supersedes queued pregate jobs',
  async run(ctx) {
    const now = Date.parse('2026-12-23T00:00:00Z');
    const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => now);
    const kinds = loadJobKinds();
    const add = (pr: string, head: string, main?: string) => submit(store, kinds, { kind: 'pregate-light', by: 'sim', params: { pr, head, ...(main ? { main } : {}) } }, now).job;
    const running = add('1', 'a'.repeat(40), 'm1');
    dispatchOnce(store, kinds, { nowMs: now, runnerHost: 'sim', alive: () => false, kill: () => {}, loadPerCore: () => 0,
      room: () => [{ host: 'worker', free: 100, slotCap: 100 }], poll: () => null, launch: () => 12345 });
    const queued = add('1', 'a'.repeat(40), 'm2');
    add('1', 'a'.repeat(40)); // the same head without a named main leaves the named one in the queue
    const kept = store.read(queued.key)?.status;
    const other = add('2', 'a'.repeat(40));
    const next = add('1', 'b'.repeat(40));
    add('1', 'b'.repeat(40));
    const observed = [kept, store.read(queued.key)?.status, store.read(queued.key)?.cancellation?.why, store.read(running.key)?.status, store.read(other.key)?.status, store.read(next.key)?.status];
    const expected = ['queued', 'cancelled', 'superseded:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'running', 'queued', 'queued'];
    ctx.recorder.event('supersede', { observed });
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: `supersede expected ${JSON.stringify(expected)} observed ${JSON.stringify(observed)}` };
  },
}];
