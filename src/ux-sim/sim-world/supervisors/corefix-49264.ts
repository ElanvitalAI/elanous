import { atOnce } from '../fleet/guardian-spot-workers.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, loadFleet, loadSpotPolicy, runSpotNode, saveFleet, type SpotCandidate, type SpotDeps, type SpotFacts, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-49264',
  title: 'A batch finishing between grace samples restarts retirement idleness',
  async run(ctx) {
    const failures: string[] = [];
    const start = new Date('2026-12-21T12:00:00Z');
    const at = (m: number) => new Date(+start + m * 60_000);
    for (const part of ['C1', 'E1', 'U1']) {
      for (const completed of [true, false]) {
        const root = join(ctx.universeRoot, part, completed ? 'batch' : 'ordinary');
        const policy = atOnce(loadSpotPolicy());
        policy.fleet = { ...policy.fleet, minWorkers: 0, joinGraceMin: 20, idleMin: 10, retireStepMax: 1, firstWork: null, unusedTtlMin: 0 };
        policy.phases.hq_on_cloud = { ...policy.phases.hq_on_cloud, minWorkers: 0 };
        const worker: SpotWorker = { host: 'spot-a', offerId: 'offer', provider: 'aws', market: 'spot', region: 'r', zone: 'z', type: 'r8g.2xlarge', instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0, state: 'ready', launchedAt: start.toISOString(), stateAt: start.toISOString() };
        const deps = { root, now: start, policy } as SpotDeps;
        saveFleet(deps, { ...emptyFleet(), workers: [worker] });
        const dir = join(root, 'spot-workers');
        mkdirSync(dir, { recursive: true });
        const sample = async (minute: number) => {
          const now = at(minute);
          const facts: SpotFacts = { at: now.toISOString(), autoscale: null, monthSpendUsd: 0, load: { 'spot-a': 0 }, leases: [], placed: {}, desk: {}, ...(completed && minute >= 21 ? { batchCompletedAt: { 'spot-a': at(18).toISOString() } } : {}) };
          writeFileSync(join(dir, 'facts.json'), JSON.stringify(facts));
          await runSpotNode('guard', { ...deps, now });
          const rows = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')).candidates as SpotCandidate[];
          return { retired: rows.some(c => c.action === 'retire' && c.host === 'spot-a' && c.allowed), idleSince: loadFleet(root).workers[0]?.idleSince };
        };
        const grace = await sample(0);
        const before = await sample(21);
        const after = await sample(28);
        const expected = completed ? { grace: false, before: false, after: true, idleSince: at(18).toISOString() } : { grace: false, before: true, after: true, idleSince: start.toISOString() };
        const observed = { grace: grace.retired, before: before.retired, after: after.retired, idleSince: before.idleSince };
        if (JSON.stringify(observed) !== JSON.stringify(expected)) failures.push(`${part}: ${completed ? 'batch completion during grace' : 'ordinary idle worker'} expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}.`);
      }
    }
    return failures.length ? simWorldFailure(failures.join('\u2028')) : { ok: true };
  },
}];
