import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, liveDeps, nodeFacts, nodeOnboard, nodeReport, nodeStatus, saveFleet, withStepEvents } from '../../../res-graphs/spot-workers.js';
import { appendSpotEvent, onboardProgress, readStepRows } from '../../../res-graphs/spot-onboard-observe.js';
import { machineTrigger } from '../../../res-graphs/machine-trigger.js';
import { justifyExpansion } from './GOAL-MACHINE-LIFECYCLE-SCALE-OUT-PROOF.js';
import { consumeScale } from '../../../res-graphs/machine-scale.js';
import { setOpsValue } from '../../../kit/ops-values/door.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-SPOT-ONBOARD-STEP-OBSERVE-AND-CAP-PROOF',
  title: 'Bound onboarding, expose overdue steps and let supply decisions proceed during catchup',
  async run({ universeRoot, recorder }) {
    const w = spotWorld(universeRoot, { stageSlots: () => ({ stages: { test: { queueDepth: 4, lane: { roomAll: 0 } } } }) });
    const d = w.deps(), file = join(d.root, 'spot-workers/events.jsonl');
    const previous = process.env.ELANOUS_SPOT_ACTUATOR;
    const jobs: Promise<unknown>[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
      const offer = d.policy.offers[0]!;
      const workers = Array.from({ length: 3 }, (_, i) => ({ host: `spot-sim-${i}`, offerId: offer.id,
        provider: offer.provider, market: offer.market, region: offer.region, zone: offer.zone, type: offer.type,
        instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0,
        state: 'onboarding' as const, launchedAt: w.now.toISOString(), stateAt: w.now.toISOString() }));
      saveFleet(d, { ...emptyFleet(), workers });
      d.policy.onboard.concurrency = 2;
      let active = 0, peak = 0, entered = 0;
      let ready!: () => void;
      const twoEntered = new Promise<void>(resolve => { ready = resolve; });
      d.spotAsync = async (step, host, args) => {
        if (step === 'version') {
          peak = Math.max(peak, ++active); entered++;
          if (entered === 2) ready();
          await gate; active--;
        }
        return d.spot(step, host, args);
      };
      // Separate node callers share the same cap; no per-call Promise.all loophole.
      for (const worker of workers) jobs.push(nodeOnboard(d, worker.host));
      await twoEntered;
      assert.equal(entered, 2);
      const during = nodeReport({ ...d, now: new Date(Date.now() + 901_000) }, []);
      assert.equal((during.onboarding as ReturnType<typeof onboardProgress>).unfinished.filter(r => r.status === 'overdue').length, 2);
      const status = nodeStatus({ ...d, now: new Date(Date.now() + 901_000) });
      assert.match(String(status.body), /Onboarding overdue:.*catchup/);
      release(); await Promise.all(jobs);
      assert.equal(peak, 2);
      assert.equal(w.fleet().workers.filter(r => r.state === 'ready').length, 3);
      assert.equal(readStepRows(file).filter(r => r.step === 'catchup' && r.phase === 'end').length, 3);

      // Actual descendant-tree deadline: a child inherits stdout; killing only its parent would leave the pipe open.
      const actuator = join(universeRoot, 'deadline.sh');
      writeFileSync(actuator, '#!/bin/sh\nsleep 30 &\nwait\n', { mode: 0o700 });
      process.env.ELANOUS_SPOT_ACTUATOR = actuator;
      const policy = structuredClone(d.policy); policy.onboard.stepTimeoutS.catchup = 0.01;
      const live = liveDeps({ input: { vars: { stateRoot: universeRoot, seatState: d.seatState } }, policy });
      saveFleet(d, { ...emptyFleet(), workers: [workers[0]!] });
      // Only catchup uses the hanging actuator; failure cleanup still uses the simulated cloud.
      const timed = await nodeOnboard({ ...d, spotAsync: (step, host, args, signal) =>
        step === 'version' ? live.spotAsync!(step, host, args, signal) : d.spotAsync!(step, host, args, signal) }, workers[0]!.host);
      assert.equal(timed.outcome, 'fail');
      assert.equal(timed.step, 'catchup');
      assert.equal(readStepRows(file).filter(r => r.step === 'catchup' && r.phase === 'end').at(-1)?.rc, null);

      // End-write failure must be visible and must not turn success into a hung start.
      await withStepEvents(async () => ({ status: 0, stdout: '', stderr: '' }), row => {
        if (row.kind === 'onboard-step' && row.phase === 'end') throw Error('synthetic sink failure');
        appendSpotEvent(file, row, 100);
      })('catchup', workers[0]!.host, 'test');
      assert.equal(onboardProgress(file, Date.now(), () => 120_000).emitFailures.at(-1)?.count, 1);
      assert.equal(onboardProgress(file, Date.now(), () => 120_000).unfinished.length, 0);
      appendSpotEvent(file, { kind: 'onboard-step', host: workers[1]!.host, step: 'auth', phase: 'start', attempt: 'unclosed', at: w.now.toISOString() }, 100);
      for (let i = 0; i < 150; i++) appendSpotEvent(file, { kind: 'noise', i }, 100);
      const progress = onboardProgress(file, +w.now + 121_000, () => 120_000);
      assert.equal(readStepRows(file).length, 100);
      assert.deepEqual(progress.unfinished.map(r => [r.host, r.step, r.status]), [[workers[1]!.host, 'auth', 'overdue']]);

      // Facts return without entering the fixed VM door. The independent consumer can wait on verification.
      saveFleet(d, emptyFleet());
      for (const key of ['max_fixed_gate', 'max_fixed_test_shard', 'cooldown_min', 'demand_threshold'])
        assert.equal((await setOpsValue({ key: 'machine-lifecycle.yaml#' + key, value: 2, by: 'GUARDIAN', why: 'SimKit' }, { stateRoot: universeRoot })).ok, true);
      assert.equal((await setOpsValue({ key: 'machine-lifecycle.yaml#buy_fixed', value: 1, by: 'GUARDIAN', why: 'SimKit' }, { stateRoot: universeRoot })).ok, true);
      let provisioned = false, verified = false, finish!: () => void;
      const verification = new Promise<void>(resolve => { finish = resolve; });
      justifyExpansion(d, universeRoot, 'test');
      d.machineScale = { stateRoot: universeRoot, world: () => ({ hosts: [] }), doors: () => ({
        async provision() { provisioned = true; return 'fixed-sim'; }, async join() {},
        async verify() { await verification; verified = true; return true; }, live() {},
        withdraw() {}, busy: () => false, retire() {}, async deleteDevice() {}, async terminate() {}, async reuse() {}, escalate() {},
      }) };
      await nodeFacts(d, true);
      assert.equal(provisioned, false);
      saveFleet(d, { ...emptyFleet(), workers: [workers[0]!] });
      await consumeScale(d); assert.equal(provisioned, false);
      saveFleet(d, { ...emptyFleet(), workers: [{ ...workers[0]!, state: 'failed' }] });
      mkdirSync(join(universeRoot, 'host-readiness'), { recursive: true });
      writeFileSync(join(universeRoot, 'host-readiness/last.json'), '{"results":[]}');
      const scale = machineTrigger({ input: { stage: 'live', vars: { stateRoot: universeRoot, seatState: d.seatState } } }, false, d, () => []);
      try { await nodeFacts(d, true); assert.equal(verified, false); }
      finally { finish(); await scale; }
      assert.equal(provisioned, true); assert.equal(verified, true);
      // Replaying the same request, or a stale one, must not add paid capacity.
      provisioned = false; await consumeScale(d); assert.equal(provisioned, false);
      provisioned = false; await consumeScale({ ...d, now: new Date(+d.now + 3_600_000) });
      assert.equal(provisioned, false);
      recorder?.event('spot.onboard-proof', { peak, entered, timedStep: timed.step, retainedRows: readStepRows(file).length, liveMeasurement: 'unmeasured' });
      return { ok: true };
    } finally {
      release(); await Promise.allSettled(jobs);
      if (previous === undefined) delete process.env.ELANOUS_SPOT_ACTUATOR; else process.env.ELANOUS_SPOT_ACTUATOR = previous;
      w.restoreEnv();
    }
  },
}];
