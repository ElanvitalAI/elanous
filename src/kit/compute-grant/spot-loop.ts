import type { SpotSubagentPort } from './spot-subagent.js';
import { loadSpotCheckpointPolicy, spotCheckpointPolicyPath } from '../../worker/spot-checkpoint.js';
import { join } from 'node:path';
import { runAssignment, type Assignment } from './spot-run.js';
import type { WorkerHooks } from './spot-fleet.js';

// The seat heartbeat stays independent of long polls, uploads and the child process.
export function pullLoop(base: string, token: string, send: (url: string, init: RequestInit) => Promise<Response>,
  execute = runAssignment, subagent?: SpotSubagentPort, lane?: { reviewBackend: string }) {
  let current: { id: string; lease: string } | undefined;
  let running: Promise<void> | undefined;
  let stop = false, retired = false, nextSave = 0;
  const controller = new AbortController();
  const period = loadSpotCheckpointPolicy(spotCheckpointPolicyPath(join(import.meta.dir, '../../..'))).capsule.everyMin * 60_000;
  async function call(path: string, data?: object, signal = controller.signal) {
    const r = await send(base + '/v1/spot/' + path, { redirect: 'error', signal,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      method: data ? 'POST' : 'GET', body: JSON.stringify(data) });
    if (!r.ok) throw Error('Spot ' + path.split('?')[0] + ' refused (' + r.status + ')');
    return r.json();
  }
  let partial: { id: string; kind: string; head: string; completed: number[] } | undefined;
  const hooks: WorkerHooks = { base, subagent, step: rc => partial?.completed.push(rc), save: async data => {
    const receipt = partial && 'park' in data && data.park
      ? { ...partial, partial: true, outcome: 'infra-retry' } : undefined;
    await call('checkpoint', { ...current, ...data, receipt });
  } };
  async function park() {
    retired = stop = true;
    try {
      if (hooks.checkpoint) await hooks.checkpoint(true);
      else if (current) await hooks.save({ park: true });
    } finally { controller.abort(); }
  }
  async function pull() {
    const job = await call(lane ? 'lease?' + new URLSearchParams(lane) : 'lease') as Assignment | null;
    if (!job || stop) return;
    current = { id: job.id, lease: job.lease };
    if (job.kind) partial = { id: job.id, kind: job.kind, head: job.head, completed: [] };
    const local = new AbortController();
    const signal = AbortSignal.any([controller.signal, local.signal, AbortSignal.timeout(Math.max(1, Math.min(job.budget ?? Infinity, job.deadline - Date.now())))]);
    const events = async () => {
      while (!signal.aborted) {
        const event = await call('events?' + new URLSearchParams(current), undefined, signal);
        if (event === 'drain') return park();
        if (event === 'cancel' || event === 'revoke') { local.abort(); return; }
        if (event) await Bun.sleep(job.heartbeatMs);
      }
    };
    void events().catch(() => { if (!signal.aborted) local.abort(); });
    try {
      await execute(job, signal, async data => {
        signal.throwIfAborted();
        if (!stop) await call('result', { ...current, ...data }, signal);
      }, hooks);
    } finally {
      local.abort();
      current = undefined;
      partial = undefined;
      if (job.risk) retired = stop = true;
    }
  }
  return {
    retired: () => retired,
    busy: () => !!running,
    ticket: () => stop ? undefined : current,
    async tick(notice: unknown, acceptWork = true) {
      if (stop) return;
      if (notice) return park();
      if (hooks.checkpoint && Date.now() >= nextSave) {
        nextSave = Date.now() + period;
        await hooks.checkpoint(false);
      }
      if (!acceptWork) return;
      running ??= pull().catch(() => {
        if (!stop) process.stderr.write('Spot job interrupted. The relay retains the lease until expiry.\n');
      }).finally(() => { running = undefined; });
    },
    close() { stop = true; controller.abort(); },
  };
}
