// Done-when: HQ census selects worker-b rather than HQ or worker-a.
// Done-when: the assignment door claims CELL-1 before the selected host starts its child harness for "build feature".
// Done-when: the child is collected to completion and the claim is released; HQ never starts it locally.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runFleetBatch, type RunFleetBatchInput } from '../../../worker/fleet-batch.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CHILD-HARNESS-BATCH-REMOTE-SPAWN',
  title: 'Placed batch work starts a child harness on its assigned host',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'fleet-devices');
    mkdirSync(root, { recursive: true });
    const log = join(root, 'actions.jsonl');
    const record = (action: string, host: string, detail: string) => {
      appendFileSync(log, JSON.stringify({ action, host, detail }) + '\n');
      ctx.recorder.event('fleet.device', { action, host, detail });
    };
    let childHost = 'hq';
    const fleet: RunFleetBatchInput['fleet'] = {
      async spawn(request) {
        // A fake transport routes only an explicit targetHost; absent a target it is HQ-local.
        const target = (request as typeof request & { targetHost?: string }).targetHost;
        childHost = target ?? 'hq';
        record('spawn', childHost, request.goal ?? '');
        return { ok: true, workerId: 'child-1', selection: null } as Awaited<ReturnType<RunFleetBatchInput['fleet']['spawn']>>;
      },
      async collect(id) {
        record('collect', childHost, id);
        return { workerId: id, final: true, state: 'done', result: { ok: true, summary: 'completed' }, tail: null, cleanup: { salvaged: [], removed: [id], left: [] } };
      },
      async stop(id) { record('stop', 'hq', id); return { ok: true } as Awaited<ReturnType<RunFleetBatchInput['fleet']['stop']>>; },
    };
    const result = await runFleetBatch({
      goals: [{ goal: 'build feature', cellId: 'CELL-1' }], kind: 'child-harness', fleet,
      host: { hostname: 'hq', totalRamMb: 32768, freeRamMb: 32768, cpus: 8, load1: 0 }, hqHost: 'hq',
      byHost: { hq: { idle: 9, working: 0 }, 'worker-a': { idle: 1, working: 0 }, 'worker-b': { idle: 2, working: 0 } },
      policy: { capsuleRssMb: 450, testPeakMb: 3100, osReserveMb: 4096, cpuPerCapsule: 1, maxParallel: 8, pollMs: 1, goalTimeoutMin: 90, refuseLocalOnHq: true },
      cellDoor: {
        claim(req) { record('claim', 'door', req.cellId); return { ok: true }; },
        bind(req, id) { record('bind', 'door', `${req.cellId}:${id}`); },
        release(req) { record('release', 'door', req.cellId); },
      },
    });
    ctx.recorder.event('fleet.batch', { placement: result.plan.placement, envelopes: result.envelopes });
    const actions: Array<{ action: string; host: string; detail: string }> = (() => {
      try { return readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)); } catch { return []; }
    })();
    const checks: Array<[boolean, string, string]> = [
      [result.plan.placement.mode === 'placed' && result.plan.placement.host === 'worker-b', 'census did not select worker-b', JSON.stringify(result.plan.placement)],
      [actions.some((a) => a.action === 'claim' && a.detail === 'CELL-1') && actions.some((a) => a.action === 'spawn' && a.host === 'worker-b' && a.detail === 'build feature') && actions.findIndex((a) => a.action === 'claim') < actions.findIndex((a) => a.action === 'spawn'), 'placed batch does not claim and spawn a child on the selected host', JSON.stringify(actions)],
      [actions.some((a) => a.action === 'collect' && a.host === 'worker-b') && actions.some((a) => a.action === 'release' && a.detail === 'CELL-1') && !actions.some((a) => a.action === 'spawn' && a.host === 'hq') && result.envelopes[0]?.state === 'done', 'remote child is not collected and claim released without HQ spawn', JSON.stringify({ actions, envelopes: result.envelopes })],
    ];
    for (const [passed, reason, observed] of checks) {
      ctx.recorder.event('fleet.check', { passed, reason, observed });
      if (!passed) return { ok: false, reason, diff: `${reason}: ${observed}` };
    }
    return { ok: true };
  },
}];
