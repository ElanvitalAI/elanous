import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { emptyFleet, loadFleet, runSpotNode, saveFleet, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from './guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

// 12-24 19:38 to 12-25 20:05 KST: 168 decisions in a row chose one spot that was declared off and could not leave. No other spot was started or
// returned, among them one with a full disk that did no work.
const HELD = 'spot-sim-off', FULL = 'spot-sim-full', SHORT = 'spot-sim-short', GOOD = 'spot-sim-good';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'ONE-HELD-SPOT-STOPS-NO-OTHER',
  title: 'A spot that cannot leave rests after three tries, a full one leaves although work waits, and an hour without a finished round is told',
  engines: ['graph'],
  async run({ universeRoot }) {
    const worldLedgerPath = resourceLedgerPath(universeRoot);
    const world = spotWorld(universeRoot, { worldLedgerPath });
    const offer = world.deps().policy.offers.find(o => o.market === 'spot')!, limits = world.deps().policy.retireCheck;
    const start = +world.now, at = (min: number) => new Date(start + min * 60_000).toISOString();
    const row = (host: string, more: Partial<SpotWorker> = {}): SpotWorker => { world.cloud[host] = { state: 'running' }; return { ...offer, host, offerId: offer.id, instanceId: `i-${host}`, publicIp: null, tailnetIp: null,
      hourlyUsd: offer.maxHourlyUsd, state: 'ready', stage: 'pregate', launchedAt: at(-120), stateAt: at(-110), firstWorkAt: at(-100), ...more }; };
    mkdirSync(dirname(worldLedgerPath), { recursive: true });
    writeFileSync(worldLedgerPath, JSON.stringify({ event: 'world-actor', at: at(-60), by: 'OP', actor: { id: `host:${HELD}`, kind: 'host', host: HELD, mode: 'owner', registered: true, declaredState: 'off' } }) + '\n');
    saveFleet(world.deps(), { ...emptyFleet(), workers: [row(HELD, { quarantineRetiring: true }), row(FULL, { zeroWorkSince: at(-45), lastDeskObservationAt: at(0) }),
      row(SHORT, { zeroWorkSince: at(-10), lastDeskObservationAt: at(0) }), row(GOOD)] });
    const cloud = (host: string): string | undefined => world.cloud[host]?.state;
    let leaves = false;
    const deps = (): SpotDeps => { const d = world.deps(), ask = d.spotAsync!.bind(d);
      return { ...d, spotAsync: async (step: string, host: string, o: unknown) => step === 'terminate' && host === HELD && !leaves ? { status: 1, stdout: '', stderr: 'its work is not handed over' } : ask(step as never, host, o as never) } as SpotDeps; };
    const round = async () => {
      const d = deps(), now = d.now.toISOString();
      writeFileSync(join(world.root, 'spot-workers/facts.json'), JSON.stringify({ at: now, autoscale: null, monthSpendUsd: 0, load: { [HELD]: 0, [FULL]: 0, [SHORT]: 0, [GOOD]: 8 }, leases: [], runRateUsd: 0, hoursLeft: 400, spotMonthUsd: 0,
        placed: { [GOOD]: 2 }, desk: {}, worldHosts: [HELD, FULL, SHORT, GOOD], readinessReplace: { [FULL]: 'spot-vm not-ready 45m (disk)', [SHORT]: 'spot-vm registry health degraded' },
        demand: { plan: [{ stage: 'pregate', servable: 40, forecast: 40, workers: 4 }] } }));
      await runSpotNode('guard', d);
      const decided = await runSpotNode('decide', d);
      if (decided.outcome === 'retire') await runSpotNode('retire', d);
      world.tick(6);
      return `${decided.decidedBy ?? '-'}:${decided.host ?? '-'}`;
    };
    const first: string[] = [];
    for (let i = 0; i < limits.heldTries; i++) first.push(await round());
    if (first.some(x => x !== `quarantine-policy:${HELD}`)) return { ok: false, diff: `The first rounds must ask the spot that is off: ${first.join()}` };
    if (cloud(FULL) !== 'running') return { ok: false, diff: 'The full spot left before its turn' };
    if (!world.incidents.some(x => x.startsWith(`${HELD} could not be returned ${limits.heldTries} times in a row`))) return { ok: false, diff: `The held spot was not named: ${world.incidents.join(' | ')}` };
    const next = await round();
    if (next.endsWith(HELD) || cloud(FULL) !== 'terminated') return { ok: false, diff: `The full spot did not get its turn: ${next}` };
    const rows = () => loadFleet(world.root).workers;
    if (!rows().find(w => w.host === FULL)?.replacedAt) return { ok: false, diff: 'The day count does not hold the spot that left' };
    // Edge: quiet for a short time only, and one at work: both stay while work waits.
    if (cloud(SHORT) !== 'running' || cloud(GOOD) !== 'running') return { ok: false, diff: 'A spot that is quiet for a short time, or at work, was returned' };
    // Edge: after the rest it is asked once more, and leaves when what held it is gone.
    leaves = true;
    world.tick(limits.againMin);
    const last = await round();
    return last === `quarantine-policy:${HELD}` && cloud(HELD) === 'terminated' ? { ok: true } : { ok: false, diff: `The held spot was not tried again: ${last}` };
  },
}];
