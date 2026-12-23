/** 12-23 18:10 to 18:40: one spot a pass was given back, four passes in a row. Ending it took the pass, so none was launched while 144
 *  checks waited, and 24 places held 19 spots. The real facts, guard and decide steps run here; the cloud, the desk and the answer are fakes. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, loadSpotPolicy, runSpotNode, saveFleet, type SpotCandidate, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

const MIN = 60_000; // not-policy: ms in a minute
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-FILL-BEFORE-GONE', title: 'A spot whose time is over does not take the pass a wanted machine needs, and does not wait for ever',
  async run(ctx) {
    const policy = loadSpotPolicy(), t0 = Date.parse('2026-12-23T09:10:00Z');
    const pass = async (dir: string, minute: number, goneMinAgo: number | null, o: { waiting?: number; failed?: boolean } = {}) => {
      const root = join(ctx.universeRoot, dir), now = new Date(t0 + minute * MIN), ago = (m: number) => new Date(now.getTime() - m * MIN).toISOString();
      const row = (host: string, extra: object = {}) => ({ host, offerId: 'offer', provider: 'gcp', market: 'spot', region: 'r', zone: 'z', type: 'n2-standard-16', instanceId: `i-${host}`, publicIp: null, tailnetIp: null,
        hourlyUsd: 0.3, state: 'ready', stateAt: ago(300), launchedAt: ago(300), lastBusyAt: now.toISOString(), ...extra }) as unknown as SpotWorker;
      const workers = [row('spot-a'), row('spot-b')];
      if (goneMinAgo !== null) workers.push(row('spot-gone', { state: 'draining', notice: { goneBy: ago(goneMinAgo), noticeAt: ago(goneMinAgo + 2) } }));
      if (o.failed) workers.push(row('spot-failed', { state: 'failed' }));
      const d = { root, now, policy, res: () => ({ status: 0, stdout: '0.9 0 0\n1\n', stderr: '' }), leases: () => [], deskRunning: () => ({ 'spot-a': 3, 'spot-b': 3 }), placedBatches: () => ({}), worldHosts: () => null,
        deskRows: () => o.waiting === 0 ? [] : [{ type: 'request', id: 'req', at: now.toISOString(), kind: 'scale-up', lane: 'test', slots: 4, reason: { queued: 144, room: 0 }, ttlMin: 30, expiresAt: new Date(now.getTime() + 30 * MIN).toISOString() }],
        rosterSampleMin: () => 5, runRateUsd: () => 0, facts: { register: () => undefined, retire: () => undefined },
        jev: async () => ({ ok: true, probabilities: goneMinAgo === null ? { launch: 0.92 } : { retire: 0.77, launch: 0.2 }, threshold: 0.7, model: 'sim' }) } as unknown as SpotDeps;
      saveFleet(d, { ...emptyFleet(), workers });
      const dir2 = join(root, policy.launchWhen.autoscaleDir); mkdirSync(dir2, { recursive: true });
      writeFileSync(join(dir2, 'candidates.json'), JSON.stringify({ ts: now.toISOString(), pressure: { on: o.waiting !== 0, sustained: o.waiting !== 0, why: 'sim' }, candidates: [] }));
      await runSpotNode('facts', d); await runSpotNode('guard', d);
      const rows = (JSON.parse(readFileSync(join(root, 'spot-workers/candidates.json'), 'utf8')) as { candidates: SpotCandidate[] }).candidates;
      const r = await runSpotNode('decide', d);
      return `${r.outcome}${r.host ? ` ${r.host}` : ''} of ${rows.filter(c => c.allowed).map(c => c.action).sort().join('+')}`;
    };
    const wait = policy.fleet.idleMin;
    const seen = {
      real: [await pass('real', 0, 1), await pass('real', 8, 3), await pass('real', 16, 4), await pass('real', 24, 4)],   // C1
      late: await pass('late', 0, wait),                                       // E1 it waited as long as an idle one may: now it ends
      none: await pass('none', 0, 3, { waiting: 0 }),                          // E2 nobody wants a machine: it ends at once
      failed: await pass('failed', 0, 3, { failed: true }),                    // E3 a failed launch is cleaned up first, as before
      alone: await pass('alone', 0, null),                                     // E4 no spot to end
    };
    ctx.recorder.event('spot.fill', seen);
    const want = { real: Array(4).fill('launch of launch+retire'), late: 'retire spot-gone of launch+retire', none: 'retire spot-gone of retire', failed: 'retire spot-failed of launch+retire+retire', alone: 'launch of launch' };
    return JSON.stringify(seen) === JSON.stringify(want) ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(want)}, got ${JSON.stringify(seen)}` };
  },
}];
