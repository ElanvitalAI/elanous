import { existsSync, readFileSync, rmSync } from 'node:fs';
import { healSpot } from '../../../worker/spot-park.js';
import { simCli } from '../../in-process-cli.js';
import { finish } from '../../../kit/gate-desk/index.js';
import { join } from 'node:path';
import { dispatchOnce, fileDeskStore, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import type { SimWorldScenario } from '../types.js';

export function reclaimLossScenario(runCommand: typeof simCli = simCli): SimWorldScenario {
return {
  id: 'GATE-JOB-RECLAIM-LOSS-LEDGER',
  title: 'A reclaimed spot records the lost attempt and retries elsewhere',
  async run(ctx) {
    const now = Date.parse('2026-06-12T01:02:03.000Z');
    const store = fileDeskStore(join(ctx.universeRoot, 'desk'), () => Date.parse('2026-06-13T04:05:06.000Z'));
    const kinds = parseJobKinds(readFileSync(join(import.meta.dir, '../../../../graphs/policies/job-kinds.yaml'), 'utf8'));
    // Exercise the real notice-to-desk handoff independently of the older direct dispatch check.
    const root = join(ctx.universeRoot, 'notice-door');
    const at = Date.parse('2026-06-12T01:02:03.000Z');
    const doorStore = fileDeskStore(join(root, 'gate-desk'), () => Date.parse('2026-06-13T04:05:06.000Z'));
    const doorDeps = { nowMs: at, runnerHost: 'sim-runner', alive: () => true, kill: () => {}, launch: () => 123,
      room: () => [{ host: 'spot-c', free: 1 }], registryHosts: () => new Set(['spot-c', 'worker-d']) };
    try {
      const reclaimed = submit(doorStore, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '1001', head: 'b'.repeat(40) } }, at).job;
      dispatchOnce(doorStore, kinds, doorDeps);
      const failed = submit(doorStore, kinds, { kind: 'pregate-light', by: 'SIM', params: { pr: '1002', head: 'c'.repeat(40) } }, at).job;
      dispatchOnce(doorStore, kinds, { ...doorDeps, room: () => [{ host: 'worker-d', free: 1 }] });
      if (doorStore.read(reclaimed.key)?.host !== 'spot-c' || doorStore.read(failed.key)?.host !== 'worker-d')
        return { ok: false, diff: 'expected both synthetic jobs to start on their respective hosts' };
      finish(doorStore, failed.key, 1, { rc: null, why: 'infra push-failed', failed: true }, at);
      dispatchOnce(doorStore, kinds, { ...doorDeps, room: () => [] });
      await healSpot(root, 'spot-c', 'interrupt', '2026-06-12T01:02:03.000Z', { goingAwayDir: join(root, 'going-away'), now: () => at, reserve: () => {} });
      await healSpot(root, 'spot-c', 'interrupt', '2026-06-12T01:02:03.000Z', { goingAwayDir: join(root, 'going-away'), now: () => at, reserve: () => {} });
      const rows = readFileSync(join(doorStore.root, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const loss = rows.filter(row => row.ev === 'infra_interrupted' && row.key === reclaimed.key);
      const failure = rows.find(row => row.ev === 'failed' && row.key === failed.key);
      const requeue = rows.find(row => row.ev === 'requeued' && row.key === failed.key);
      const queuedDoor = doorStore.read(reclaimed.key);
      const runningThere = doorStore.open().filter(row => row.status === 'running' && row.host === 'spot-c');
      const partialDoor = JSON.parse(readFileSync(join(doorStore.root, 'receipts', reclaimed.key, '1.partial.json'), 'utf8'));
      if (loss.length !== 1 || loss[0]?.reason !== 'spot-reclaimed' || loss[0]?.host !== 'spot-c' || loss[0]?.kind !== 'pregate-light' ||
          loss[0]?.attempt !== 1 || loss[0]?.at !== '2026-06-12T01:02:03.000Z' || partialDoor.endedAt !== '2026-06-12T01:02:03.000Z' ||
          queuedDoor?.status !== 'queued' || queuedDoor.attempt !== 2 || runningThere.length !== 0)
        return { ok: false, diff: `notice loss/host/time/retry mismatch: ${JSON.stringify({ loss, partialDoor, queuedDoor, runningThere })}` };
      if (failure?.why !== 'infra push-failed' || failure?.host !== 'worker-d' || failure?.attempt !== 1 || requeue?.attempt !== 2 ||
          rows.some(row => row.ev === 'infra_interrupted' && row.key === failed.key) || doorStore.read(failed.key)?.attempt !== 2)
        return { ok: false, diff: `other failure was not distinguished: ${JSON.stringify({ failure, requeue })}` };
      dispatchOnce(doorStore, kinds, { ...doorDeps, room: () => [{ host: 'worker-d', free: 2 }] });
      const retried = doorStore.read(reclaimed.key);
      if (retried?.key !== reclaimed.key || retried.status !== 'running' || retried.attempt !== 2 || retried.host !== 'worker-d')
        return { ok: false, diff: `expected reclaimed job retry on worker-d: ${JSON.stringify(retried)}` };
      const result = await runCommand(['--config-dir', root, 'job', 'losses', '2026-06-12', '--json'], {
        mode: 'spawn', injectTestFlag: false, stateRoot: root, cwd: ctx.universeRoot, allowPaths: [['job']],
      });
      let summary: unknown;
      try { summary = JSON.parse(result.stdout); } catch { return { ok: false, diff: `loss command returned invalid JSON: ${result.stdout} ${result.stderr}` }; }
      ctx.recorder.event('desk.loss-command', { summary, loss, failure, requeue, retried });
      if (result.exitCode !== 0 || JSON.stringify(summary) !== JSON.stringify({ day: '2026-06-12', lost: 1, byKind: { 'pregate-light': 1 }, byHost: { 'spot-c': 1 } }))
        return { ok: false, diff: `expected one loss in daily command: ${JSON.stringify({ result, summary })}` };
    } finally {
      if (existsSync(root)) rmSync(root, { recursive: true, force: true });
    }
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
        runningOnSpot.length !== 0 || event?.reason !== 'spot-reclaimed' || event?.at !== '2026-06-12T01:02:03.000Z' || partial.reason !== 'spot-reclaimed')
      return { ok: false, diff: JSON.stringify({ queued, event, partial, runningOnSpot }) };
    const retry = dispatchOnce(store, kinds, { ...deps, room: () => [{ host: other, free: 1 }] });
    const running = store.read(job.key);
    ctx.recorder.event('desk.retry', { retry, running });
    if (running?.status !== 'running' || running.attempt !== 2 || running.host !== other)
      return { ok: false, diff: JSON.stringify({ retry, running }) };
    return { ok: true };
  },
};
}

export const simWorldScenarios: readonly SimWorldScenario[] = [reclaimLossScenario()];
