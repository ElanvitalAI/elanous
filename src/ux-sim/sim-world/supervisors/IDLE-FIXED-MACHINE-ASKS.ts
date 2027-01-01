// IDLE-FIXED-MACHINE-ASKS: the real supply guard and retirement doors, with a synthetic cloud.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, loadFleet, nodeDecide, nodeFacts, nodeGuard, nodeRetire, saveFleet, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'IDLE-FIXED-MACHINE-ASKS', title: 'An expired idle fixed server asks once; expired spots are cleaned up',
  async run(ctx) {
    const asked: string[] = [], deleted: string[] = [];
    const w = spotWorld(ctx.universeRoot), d = w.deps();
    try {
      d.stateRoot = ctx.universeRoot;
      d.placedBatches = () => ({}); d.deskJobs = () => []; d.askOp = key => { asked.push(key); };
      d.spotAsync = async (step, host, offer) => {
        if (step === 'terminate') { deleted.push(host); return { status: 0, stdout: '{}', stderr: '' }; }
        return d.spot(step, host, offer);
      };
      const now = d.now.toISOString();
      const worker = (host: string, market: 'spot' | 'on-demand'): SpotWorker => ({ host, market, offerId: 'synthetic', provider: 'aws', region: 'region', zone: 'zone', type: 'synthetic', instanceId: 'instance-' + host, publicIp: null, tailnetIp: null, hourlyUsd: 0.1, state: 'ready', launchedAt: now, stateAt: now, supplyExpiresAt: '2020-01-01T00:00:00.000Z' });
      const fleet = emptyFleet(); fleet.workers = [worker('fixed', 'on-demand'), worker('spot', 'spot')]; saveFleet(d, fleet);
      await nodeFacts(d);
      const path = join(d.root, 'spot-workers/facts.json'), facts = JSON.parse(readFileSync(path, 'utf8'));
      facts.at = now; facts.placed = {}; facts.desk = {}; facts.demand = { ...facts.demand, plan: [], measuredStages: [], extra: 0 }; writeFileSync(path, JSON.stringify(facts));
      for (const by of [undefined, undefined, 'fixed']) { nodeGuard(d); await nodeDecide(d); await nodeRetire(d, by); }
      const states = loadFleet(d.root).workers.map(row => [row.host, row.state]);
      ctx.recorder.event('idle.retirement', { asked, deleted, states });
      assert.deepEqual(asked, ['machine:fixed']);
      assert.deepEqual(deleted, ['spot']);
      assert.deepEqual(states, [['fixed', 'ready'], ['spot', 'retired']]);
      return { ok: true };
    } catch (e) { return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e)); }
    finally { w.restoreEnv(); }
  },
}];