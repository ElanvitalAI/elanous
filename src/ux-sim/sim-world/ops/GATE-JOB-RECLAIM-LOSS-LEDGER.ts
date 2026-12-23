import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GATE-JOB-RECLAIM-LOSS-LEDGER',
  title: 'A reclaimed spot records the lost attempt and retries elsewhere',
  async run(ctx) {
    const now = Date.now();
    const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => now);
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    const spot = 'spot-a', other = 'worker-b';
    const deps = { nowMs: now, runnerHost: 'runner', alive: () => true, kill: () => {}, launch: () => 1,
      room: () => [{ host: spot, free: 1 }], registryHosts: () => new Set([spot, other]) };
    const job = submit(store, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: String(ctx.seed), head: 'a'.repeat(40) } }, now).job;
    const initial = dispatchOnce(store, kinds, deps);
    if (store.read(job.key)?.status !== 'running' || store.read(job.key)?.host !== spot)
      return { ok: false, diff: JSON.stringify({ initial, job: store.read(job.key) }) };
    dispatchOnce(store, kinds, { ...deps, room: () => [], spotSignal: host => host === spot ? 'interrupt' : undefined });
    const queued = store.read(job.key);
    const event = readFileSync(join(store.root, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).find(row => row.ev === 'infra_interrupted');
    const partial = JSON.parse(readFileSync(join(store.root, 'receipts', job.key, '1.partial.json'), 'utf8'));
    const runningOnSpot = store.open().filter(row => row.status === 'running' && row.host === spot);
    ctx.recorder.event('desk.reclaimed', { queued, event, partial, runningOnSpot });
    if (queued?.status !== 'queued' || queued.attempt !== 2 || !queued.params.avoid_hosts?.split(',').includes(spot) ||
        runningOnSpot.length !== 0 || event?.reason !== 'spot-reclaimed' || partial.reason !== 'spot-reclaimed')
      return { ok: false, diff: JSON.stringify({ queued, event, partial, runningOnSpot }) };
    const retry = dispatchOnce(store, kinds, { ...deps, room: () => [{ host: other, free: 1 }] });
    const running = store.read(job.key);
    ctx.recorder.event('desk.retry', { retry, running });
    if (running?.status !== 'running' || running.attempt !== 2 || running.host !== other)
      return { ok: false, diff: JSON.stringify({ retry, running }) };
    return { ok: true };
  },
}];
