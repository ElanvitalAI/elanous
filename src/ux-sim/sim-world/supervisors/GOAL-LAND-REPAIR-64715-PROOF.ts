import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { emptyFleet, loadSpotPolicy, nodeRetire, saveFleet, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { simWorldScenarios as original } from './spot-failed-hold-for-look.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

// Exercise both failed-spot hold and secret-redaction paths through their real doors.
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-64715-PROOF',
  title: 'Failed spot inspection expires and failed authentication keeps no secret',
  async run(ctx) {
    for (const id of ['SPOT-FAILED-HOLD-FOR-LOOK', 'SPOT-FAILED-OUTPUT-KEEPS-NO-KEY']) {
      const scene = original.find(candidate => candidate.id === id);
      if (!scene) return simWorldFailure(`Missing scenario: ${id}`);
      const result = await scene.run(ctx);
      if (!result.ok) return result;
    }
    const root = join(ctx.universeRoot, 'forced-inspection');
    const now = new Date('2026-12-26T12:00:00Z');
    const policy = loadSpotPolicy();
    const offer = policy.offers.find(x => x.provider === 'gcp' && x.market === 'spot');
    if (!offer) return simWorldFailure('Missing spot offer');
    const host = 'spot-forced-inspection';
    const worker: SpotWorker = { host, offerId: offer.id, provider: 'gcp', market: 'spot', region: offer.region, zone: offer.zone, type: offer.type, instanceId: 'id-force', publicIp: null, tailnetIp: null, hourlyUsd: offer.maxHourlyUsd, state: 'failed', launchedAt: now.toISOString(), stateAt: now.toISOString() };
    let ended = 0;
    const act = (step: string) => { if (step === 'terminate') ended++; return { status: 0, stdout: '{}', stderr: '' }; };
    const deps: SpotDeps = { root, stateRoot: root, seatState: root, now, policy, leases: () => [], jev: async () => { throw Error('unexpected decision'); }, incident: null, ratesTsv: () => '', rosterSampleMin: () => 0, facts: { register() {}, retire() {} }, meter() {}, spot: act, spotAsync: async step => act(step), res: act };
    saveFleet(deps, { ...emptyFleet(), workers: [worker] });
    // source: #64715 — the bounded hold is active for both requests.
    const hold = await setOpsValue({ key: 'guardian-spot-workers.yaml#failed_hold.host', value: host, by: 'GUARDIAN', why: 'inspect', untilMs: +now + 60_000 }, { stateRoot: root, now });
    if (!hold.ok) return simWorldFailure('Could not set inspection hold');
    const automatic = await nodeRetire(deps, host);
    if (automatic.outcome !== 'fail' || !Array.isArray(automatic.held) || !automatic.held.includes(host) || ended !== 0) return simWorldFailure('Automatic retirement did not wait');
    const forced = await nodeRetire(deps, host, false, { force: true });
    if (forced.outcome !== 'ok' || Number(ended) !== 1) return simWorldFailure('Forced retirement did not end the held spot');
    await nodeRetire(deps, host, false, { force: true });
    if (Number(ended) !== 1) return simWorldFailure('Repeated forced retirement ended the spot twice');
    return { ok: true };
  },
}];
