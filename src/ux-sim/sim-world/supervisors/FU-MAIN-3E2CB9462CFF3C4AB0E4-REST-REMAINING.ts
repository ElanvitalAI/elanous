import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeFacts, nodeGuard, nodeLaunch, nodePrepare, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../scenario.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-MAIN-3E2CB9462CFF3C4AB0E4-REST-REMAINING',
  title: 'Preparation receives hosts handed over as the last running host finishes',
  async run(ctx) {
    const dir = mkdtempSync(join(tmpdir(), 'spot-handover-scene-'));
    const w = spotWorld(dir, { gateMinutes: 9, firstTries: 9, stageSlots: () => ({ stages: { land: { blocked: 'host-room', cap: 1, kpi: { waitPerSlot: 42 } } } }) });
    let releaseLaunch!: () => void, releaseJoin!: () => void, joined!: () => void;
    const launchGate = new Promise<void>(resolve => { releaseLaunch = resolve; });
    const joinGate = new Promise<void>(resolve => { releaseJoin = resolve; });
    const joining = new Promise<void>(resolve => { joined = resolve; });
    try {
      w.setPressure(true);
      const base = w.deps(), plain = base.spotAsync!.bind(base);
      const d: SpotDeps = { ...base, spotAsync: async (step, host, offer) => {
        if (step === 'launch' && host !== 'spot-aws-sim-1') await launchGate;
        if (step === 'join' && host === 'spot-aws-sim-1') { joined(); await joinGate; }
        return plain(step, host, offer);
      } };
      await nodeFacts(d);
      nodeGuard(d);
      const launching = nodeLaunch(d);
      for (let i = 0; i < 400 && !w.fleet().workers.some(row => row.host === 'spot-aws-sim-1' && row.state === 'joining'); i++) await Bun.sleep(10);
      assert.equal(w.fleet().workers.find(row => row.host === 'spot-aws-sim-1')?.state, 'joining');
      const preparing = nodePrepare(d, 10_000);
      await joining;
      releaseLaunch();
      assert.equal((await launching).outcome, 'ok');
      assert.ok(w.fleet().workers.some(row => row.host !== 'spot-aws-sim-1' && row.state === 'joining'));
      releaseJoin();
      assert.equal((await preparing).outcome, 'ok');
      assert.deepEqual(w.fleet().workers.map(row => [row.host, row.state]), [
        ['spot-aws-sim-1', 'ready'], ['spot-aws-sim-2', 'ready'],
        ['spot-aws-sim-3', 'ready'], ['spot-aws-sim-4', 'ready'],
      ]);
      ctx.recorder.event('spot.handover.proof', { readyHosts: 4 });
      return { ok: true };
    } catch (error) {
      return { ok: false, diff: String(error) };
    } finally {
      releaseLaunch(); releaseJoin(); w.restoreEnv(); rmSync(dir, { recursive: true, force: true });
    }
  },
}];
