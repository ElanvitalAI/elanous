import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, loadSpotPolicy, runSpotNode, saveFleet, type SpotCandidate, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

/** SPOT-IDLE-DESK-EXEC-HOST (12-17 02:01Z live): the desk's job row carries `host` = the spot that executes it and
 *  `runner.host` = the desk machine that launched it. Facts must book the job under the spot — otherwise a spot running a
 *  sim-scene reads «no desk job» and the idle rule retires it mid-run (11 retired · userns room 0 · 113 queued). */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-IDLE-DESK-EXEC-HOST',
  title: 'A spot executing a desk job launched from the desk machine is busy, not idle',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'spot');
    const now = new Date('2026-12-17T02:01:50Z');
    const policy = loadSpotPolicy();
    const spot = 'spot-aws-sim-exec';
    const idleSince = new Date(now.getTime() - (policy.fleet.idleMin + 2) * 60_000).toISOString();
    const worker = { host: spot, offerId: 'offer', provider: 'aws', market: 'spot', region: 'r', zone: 'z', type: 'r7g.2xlarge', instanceId: null,
      publicIp: null, tailnetIp: null, hourlyUsd: 0.1115, state: 'ready', launchedAt: '2026-12-17T00:56:00Z', stateAt: '2026-12-17T00:58:00Z',
      idleSince, lastBusyAt: idleSince } as SpotWorker;
    const deskJobs = () => [{ status: 'running', host: spot, runner: { host: 'desk-machine.local', pid: 1 }, updatedAt: now.toISOString() }];
    const d = { root, now, policy, res: () => ({ status: 0, stdout: '0.02 0 0\n1\nhand-work 0\n', stderr: '' }), leases: () => [],
      deskJobs, placedBatches: () => ({}), worldHosts: () => null, deskRows: () => [],
      rosterSampleMin: () => 5, runRateUsd: () => 0, facts: { register: () => undefined, retire: () => undefined } } as unknown as SpotDeps;
    saveFleet(d, { ...emptyFleet(), workers: [worker] });
    await runSpotNode('facts', d);
    await runSpotNode('guard', d);
    const facts = JSON.parse(readFileSync(join(root, 'spot-workers/facts.json'), 'utf8')) as { desk: Record<string, number> | null };
    const candidates = (JSON.parse(readFileSync(join(root, 'spot-workers/candidates.json'), 'utf8')) as { candidates: SpotCandidate[] }).candidates;
    const observed = {
      deskOnSpot: facts.desk?.[spot] ?? 0,
      deskOnRunner: facts.desk?.['desk-machine.local'] ?? 0,
      idleRetire: candidates.some(c => c.action === 'retire' && c.host === spot && c.allowed),
    };
    ctx.recorder.event('spot-desk-exec-host', observed);
    const expected = { deskOnSpot: 1, deskOnRunner: 0, idleRetire: false };
    return JSON.stringify(observed) === JSON.stringify(expected)
      ? { ok: true }
      : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
