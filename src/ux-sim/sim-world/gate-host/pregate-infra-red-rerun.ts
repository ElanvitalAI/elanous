import { readFileSync } from 'node:fs';
import { dispatchOnce, parseJobKinds, submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, runJobOnce } from '../../../kit/gate-desk/live.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext, mode: 'empty' | 'real' | 'event'): Promise<SimWorldScenarioOutcome> {
  const kinds = parseJobKinds(readFileSync('graphs/policies/job-kinds.yaml', 'utf8'));
  const store = liveDeskStore(ctx.universeRoot);
  const hosts = DEFAULT_HOSTS.slice(0, 2).map(({ host }) => host);
  const input = { kind: 'pregate-light', by: 'OP', params: { pr: String(ctx.seed), head: 'a'.repeat(40) } };
  const initial = submit(store, kinds, input, 0).job;
  const deps = { nowMs: 0, runnerHost: hosts[0]!, alive: () => true, kill: () => {}, launch: () => 1,
    room: () => hosts.map((host) => ({ host, free: 1 })), registryHosts: () => new Set(hosts) };
  dispatchOnce(store, kinds, deps);
  const prior = store.read(initial.key)!;
  const receiptEvent = { rc: 1, outTail: mode === 'real' ? 'changed-tsc failed' : '' };
  ctx.recorder.event('pregate.receipt', { ...receiptEvent, host: prior.host });
  const finished = runJobOnce(ctx.universeRoot, initial.key, () => 0, { execPregateLight: () => receiptEvent, onPregateLightDone: () => {} });
  if (finished?.status !== 'done' || finished.result?.rc !== receiptEvent.rc || finished.result.outTail !== receiptEvent.outTail) {
    return { ok: false, reason: 'receipt processing mismatch', diff: JSON.stringify(finished) };
  }
  const next = submit(store, kinds, input, 0);
  const valid = mode === 'real'
    ? next.reused && !next.requeued && next.job.status === 'done' && next.job.attempt === initial.attempt
    : !next.reused && next.requeued && next.job.status === 'queued' && next.job.attempt === initial.attempt + 1
      && !!prior.host && (next.job.params.avoid_hosts ?? '').split(',').includes(prior.host);
  if (!valid) return { ok: false, reason: 'resubmission mismatch', diff: JSON.stringify(next) };
  if (mode === 'event') {
    dispatchOnce(store, kinds, deps);
    const placed = store.read(initial.key)!;
    if (placed.status !== 'running' || placed.host === prior.host || !placed.host) return { ok: false, reason: 'placement mismatch', diff: JSON.stringify(placed) };
    ctx.recorder.event('pregate.reassigned', { previous: prior.host, host: placed.host });
  }
  ctx.recorder.event('pregate.resubmit', { reused: next.reused, requeued: next.requeued, attempt: next.job.attempt });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'PREGATE-INFRA-RED-RERUN', title: 'Outputless RED is rerun', run: (ctx) => run(ctx, 'empty') },
  { id: 'PREGATE-REAL-RED-REUSED', title: 'Measured RED is reused', run: (ctx) => run(ctx, 'real') },
  { id: 'PREGATE-INFRA-RED-EVENT', title: 'Outputless receipt is reassigned', run: (ctx) => run(ctx, 'event') },
];
