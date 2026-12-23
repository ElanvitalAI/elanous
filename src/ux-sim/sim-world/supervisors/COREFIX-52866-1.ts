// COREFIX-52866-1 — Finding 1: a max-lifetime idle test-stage spot with hand role + proven image retires even when impl goals wait.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyFleet, nodeGuard, nodeRetire, saveFleet, type SpotFacts, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'COREFIX-52866-1',
  title: 'Max-lifetime idle test-stage spot with hand role and proven image retires despite waiting impl goals',
  async run(ctx) {
    const dir = join(ctx.universeRoot || tmpdir(), `corefix-52866-1-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    try {
      const now = new Date('2026-12-23T12:00:00Z');
      const world = spotWorld(dir, { now, placedBatches: () => ({}), deskRunning: () => ({}) });
      const d = world.deps(), p = d.policy;
      const offer = p.offers.find(o => o.provider === 'aws' && o.market === 'spot' && o.imageFamily)!;
      const handRole = p.onboard.hand!.role;
      const oldAt = new Date(+now - (p.fleet.maxLifeH + 1) * 3_600_000).toISOString();
      const youngAt = new Date(+now - (p.fleet.idleMin + 10) * 60_000).toISOString();

      const oldSpot: SpotWorker = {
        host: 'sim-test-old', offerId: offer.id, provider: offer.provider, market: offer.market,
        region: offer.region, zone: offer.zone, type: offer.type, instanceId: 'i-test-old',
        publicIp: null, tailnetIp: null, hourlyUsd: offer.maxHourlyUsd, state: 'ready', stage: 'test',
        roles: [handRole, 'test', 'gate'], launchedAt: oldAt, stateAt: oldAt, readyAt: oldAt,
        firstWorkAt: oldAt, idleSince: oldAt, zeroWorkSince: oldAt, lastBusyAt: oldAt,
      };
      const youngSpot: SpotWorker = {
        ...oldSpot, host: 'sim-test-young', instanceId: 'i-test-young',
        launchedAt: youngAt, stateAt: youngAt, readyAt: youngAt, firstWorkAt: youngAt,
        idleSince: youngAt, zeroWorkSince: youngAt, lastBusyAt: youngAt,
      };
      saveFleet(d, { ...emptyFleet(), workers: [oldSpot, youngSpot] });

      const stateDir = join(d.root, 'spot-workers');
      mkdirSync(stateDir, { recursive: true });
      const facts: SpotFacts = {
        at: now.toISOString(), autoscale: null, monthSpendUsd: 0,
        load: { 'sim-test-old': 0, 'sim-test-young': 0 }, leases: [], placed: {}, desk: {},
        provenImages: [offer.imageFamily!],
        demand: {
          extra: 0, why: 'impl goals waiting',
          plan: [
            { stage: 'test', forecast: 0, servable: 0, workers: 0 },
            { stage: 'impl', forecast: 10, servable: 0, workers: 0 },
          ],
        },
      };
      writeFileSync(join(stateDir, 'facts.json'), JSON.stringify(facts));

      nodeGuard(d);
      const candidates = (JSON.parse(readFileSync(join(stateDir, 'candidates.json'), 'utf8')) as {
        candidates: Array<{ action: string; host?: string; allowed: boolean; why?: string; deny?: string }>;
      }).candidates;
      const oldCand = candidates.find(c => c.action === 'retire' && c.host === 'sim-test-old');
      const youngCand = candidates.find(c => c.action === 'retire' && c.host === 'sim-test-young');
      ctx.recorder.event('corefix.52866-1.guard', { oldCand, youngCand });
      if (!oldCand?.allowed) {
        return { ok: false, diff: `expected sim-test-old retire allowed, got ${JSON.stringify(oldCand)}` };
      }
      if (youngCand?.allowed !== false || !youngCand.deny?.includes('goals wait')) {
        return { ok: false, diff: `expected sim-test-young held by goalsForIt, got ${JSON.stringify(youngCand)}` };
      }

      writeFileSync(join(stateDir, 'decision.json'), JSON.stringify({
        choice: 'retire', host: 'sim-test-old', why: oldCand.why ?? 'maximum lifetime reached',
      }));
      await nodeRetire(d);
      const terminated = world.calls.filter(c => c.startsWith('terminate:'));
      ctx.recorder.event('corefix.52866-1.retire', { terminated });
      if (!terminated.includes('terminate:sim-test-old') || terminated.includes('terminate:sim-test-young')) {
        return { ok: false, diff: `expected only terminate:sim-test-old, got ${JSON.stringify(terminated)}` };
      }
      return { ok: true };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
}];
