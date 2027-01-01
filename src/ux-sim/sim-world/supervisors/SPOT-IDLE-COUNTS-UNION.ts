import { atOnce } from '../fleet/guardian-spot-workers.js';
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { captainCodeStart } from '../../../kit/elan-organ/captain-code.js';
import { recordWorking, workingHosts } from '../../../kit/elan-organ/captain-working.js';
import { emptyFleet, loadSpotPolicy, nodeFacts, nodeGuard, placedOn, saveFleet } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-IDLE-COUNTS-UNION',
  title: 'A spot running a union body is not an idle candidate for retirement',
  async run(ctx) {
    const root = join(ctx.universeRoot, `seed-${ctx.seed}`);
    const ledgerDir = join(root, 'loop-agents', 'fleet-conductor');
    mkdirSync(ledgerDir, { recursive: true });
    writeFileSync(join(ledgerDir, 'ledger.json'), JSON.stringify({ goals: {}, pregates: {}, batches: {} }));

    const basePolicy = atOnce(loadSpotPolicy());
    const policy = {
      ...basePolicy,
      fleet: { ...basePolicy.fleet, minWorkers: 0 },
      phases: {
        hq_on_cloud: { ...basePolicy.phases.hq_on_cloud, minWorkers: 0 },
        hq_local: { ...basePolicy.phases.hq_local, minWorkers: 0 },
      },
    };
    const prices = Object.fromEntries(policy.offers.filter(o => o.provider === 'aws').map(o => [o.id, 0.05]));
    const w = spotWorld(root, {
      prices,
      placedBatches: completed => placedOn(root, completed),
      stageSlots: () => ({ stages: { land: { cap: 0, localRoom: 8, signalAgeMin: 0, kpi: { waitPerSlot: 0 } } } }),
    });

    try {
      w.setPressure(false);
      // Seed two ready spot workers past joinGrace (45m) and idleMin (30m), with low load.
      const launchedAt = new Date(+w.now - 120 * 60_000).toISOString();
      const readyAt = new Date(+w.now - 110 * 60_000).toISOString();
      const observedAt = new Date(+w.now - 5 * 60_000).toISOString();
      const hostA = 'spot-aws-union-a';
      const hostB = 'spot-aws-idle-b';
      const offer = policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
      const makeWorker = (host: string, instanceId: string) => ({
        host,
        offerId: offer.id,
        provider: offer.provider,
        market: offer.market,
        region: offer.region,
        zone: offer.zone,
        type: offer.type,
        imageFamily: offer.imageFamily,
        instanceId,
        publicIp: null,
        tailnetIp: '100.64.0.10',
        hourlyUsd: 0.05,
        state: 'ready' as const,
        launchedAt,
        stateAt: readyAt,
        readyAt,
        idleSince: readyAt,
        lastDeskObservationAt: observedAt,
        roles: ['hand'],
      });
      w.cloud[hostA] = { state: 'running' };
      w.cloud[hostB] = { state: 'running' };
      const deps = () => ({ ...w.deps(), policy, stateRoot: root, deskJobs: () => [], leases: () => [] });
      saveFleet(deps(), { ...emptyFleet(), workers: [makeWorker(hostA, 'i-union-a'), makeWorker(hostB, 'i-idle-b')] });

      // Place a union body on hostA through the shipped captainCodeStart + recordWorking path.
      let releaseBody!: () => void;
      const bodyHeld = new Promise<void>(resolve => { releaseBody = resolve; });
      const start = captainCodeStart(
        async () => { throw new Error('local must not run'); },
        {
          code: () => true,
          source: () => ({ branch: 'member', base: 'a'.repeat(40) }),
          room: () => ({ slots: { [hostA]: 1 }, skipped: [] }),
          localHost: 'hq-captain',
          sleep: async () => {},
          working: recordWorking(root, `union-run-${ctx.seed}`, process.pid),
          remote: {
            leaseMs: 60_000,
            ready: async () => true,
            run: async () => {
              await bodyHeld;
              return { state: 'finished', envelope: { state: 'done', summary: 'ok' } } as never;
            },
          },
        },
      );
      const member = await start({
        template: 'code',
        goal: 'implement',
        units: [{ id: 'u1' }],
        brain: { model: 'codex:test' },
      } as never);
      if ('refused' in member) {
        return simWorldFailure(`captainCodeStart refused: ${member.refused}`);
      }

      // Verify captain-working recorded hostA and placedOn counts it.
      const working = workingHosts(root);
      const placedWhileBusy = placedOn(root);
      ctx.recorder.event('spot.idle.union-working', { working, placedWhileBusy });
      assert.deepEqual(placedWhileBusy, { [hostA]: 1 });

      const cloudState = (host: string): string | undefined => w.cloud[host]?.state;
      // Verify nodeFacts + nodeGuard exclude hostA (union body) from idle-retirement candidates while including hostB.
      await nodeFacts(deps());
      const guard = nodeGuard(deps());
      if (!Array.isArray(guard.allowed) || !guard.allowed.every(a => typeof a === 'string')) {
        return simWorldFailure(`spot guard returned invalid allowed candidates: ${JSON.stringify(guard)}`);
      }
      const retireCandidates = guard.allowed.filter((a: string) => a.startsWith('retire:'));
      ctx.recorder.event('spot.idle.guard-candidates', { retireCandidates });
      if (retireCandidates.includes(`retire:${hostA}`)) {
        return simWorldFailure(`spot ${hostA} running a union body appeared in idle-retirement candidates: ${JSON.stringify(retireCandidates)}`);
      }
      if (!retireCandidates.includes(`retire:${hostB}`)) {
        return simWorldFailure(`idle spot ${hostB} without union work was excluded from idle-retirement candidates: ${JSON.stringify(retireCandidates)}`);
      }

      // Walk the guardian: hostB (no union body) is idle and retired; hostA (union body) stays running.
      await w.walk('guardian-spot-workers', deps());
      ctx.recorder.event('spot.idle.after-guard-while-busy', {
        hostA: cloudState(hostA),
        hostB: cloudState(hostB),
      });
      if (cloudState(hostA) !== 'running') {
        return simWorldFailure(`spot ${hostA} running a union body was retired (cloud=${cloudState(hostA)})`);
      }
      if (cloudState(hostB) !== 'terminated') {
        return simWorldFailure(`idle spot ${hostB} without union work was not retired (cloud=${cloudState(hostB)})`);
      }

      // Finish the union body: hostA is no longer working and becomes an idle candidate after idleMin.
      const busyCandidateRows = (JSON.parse(readFileSync(join(w.root, 'spot-workers/candidates.json'), 'utf8')) as {
        candidates?: Array<{ action?: string; host?: string | null; allowed?: boolean; idle?: boolean }>;
      }).candidates ?? [];
      const allowedRetireHosts = busyCandidateRows
        .filter(candidate => candidate.action === 'retire' && candidate.allowed === true)
        .map(candidate => candidate.host)
        .filter((host): host is string => typeof host === 'string');
      const expectedC1 = ['spot-aws-idle-b'];
      if (JSON.stringify(allowedRetireHosts) !== JSON.stringify(expectedC1)) {
        return simWorldFailure(`C1 expected idle-retirement candidates ${JSON.stringify(expectedC1)}, observed ${JSON.stringify(allowedRetireHosts)}`);
      }

      const observedE1 = busyCandidateRows
        .filter(candidate => candidate.host === 'spot-aws-idle-b')
        .map(candidate => [candidate.host, candidate.action, candidate.allowed, candidate.idle]);
      const expectedE1 = [['spot-aws-idle-b', 'retire', true, true]];
      if (JSON.stringify(observedE1) !== JSON.stringify(expectedE1)) {
        return simWorldFailure(`E1 expected idle spot candidate rows ${JSON.stringify(expectedE1)}, observed ${JSON.stringify(observedE1)}`);
      }

      const observedU1 = {
        host: hostA,
        workingBodies: working.hosts[hostA] ?? 0,
        cloud: cloudState(hostA),
        idleRetirementCandidate: allowedRetireHosts.includes(hostA),
      };
      const expectedU1 = {
        host: 'spot-aws-union-a',
        workingBodies: 1,
        cloud: 'running',
        idleRetirementCandidate: false,
      };
      if (JSON.stringify(observedU1) !== JSON.stringify(expectedU1)) {
        return simWorldFailure(`U1 expected synthetic union event to keep ${JSON.stringify(expectedU1)}, observed ${JSON.stringify(observedU1)}`);
      }
      releaseBody();
      await member.done;
      const placedAfterDone = placedOn(root);
      assert.deepEqual(placedAfterDone, {});
      for (const stepMin of [0, 10, 10, 12]) {
        if (stepMin) w.tick(stepMin);
        await w.walk('guardian-spot-workers', deps());
      }
      ctx.recorder.event('spot.idle.after-done', {
        placedAfterDone,
        hostA: cloudState(hostA),
      });
      if (cloudState(hostA) !== 'terminated') {
        return simWorldFailure(`spot ${hostA} stayed running after union body finished (cloud=${cloudState(hostA)})`);
      }

      return { ok: true };
    } finally {
      w.restoreEnv();
    }
  },
}];
