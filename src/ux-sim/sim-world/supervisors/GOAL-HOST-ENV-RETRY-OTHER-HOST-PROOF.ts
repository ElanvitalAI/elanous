import { writeHostFacts } from '../../../guardian-agent/hosts.js';
import { strict as assert } from 'node:assert';
import { readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { defaultLandDeps, pickLandPregateReceipt } from '../../../cli/land-graph-cli.js';
import { failures } from '../../../kit/failure-inbox/index.js';
import { submit, type Job } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds, runPregateLightJob } from '../../../kit/gate-desk/live.js';
import { indexPregateReceiptDirs, writePregateReceipt } from '../../../kit/receipt/index.js';
import { runLandTrain } from '../../../land-graph/train/body.js';
import { resolveCars } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy } from '../../../land-graph/train/plan.js';
import { sameHeadFixture } from '../../../land-graph/train/same-head-retry.fixture.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-HOST-ENV-RETRY-OTHER-HOST-PROOF',
  title: 'Remeasure a host-specific RED through the live train and gate desk',
  async run(ctx) {
    const root = ctx.universeRoot;
    const { pr, head, paths, main } = sameHeadFixture(root);
    const previous = process.env.RESOURCE_FACTS_LEDGER;
    const ledgerPath = process.env.RESOURCE_FACTS_LEDGER = resourceLedgerPath(root);
    try {
      const now = Date.now();
      const hosts = [0, 1].map(i => ['fixture', ctx.seed, i].join('-'));
      const bad = hosts[0]!, good = hosts[1]!;
      for (const host of hosts) writeHost({ op: 'add', host, health: 'ready', addTags: ['role:gate', 'role:test'], by: 'GUARDIAN', reason: 'simulation' },
        { ledgerPath, now: new Date(now) });
      writeHostFacts(hosts.map(host => ({ host, reachable: true, load1: 0, ncpu: 16, memAvailGb: 64, diskFreeMb: 60000 })), new Date(now), ledgerPath);
      const focused = ['a.test.ts'];
      const publish = (host: string, green: boolean, baseline: boolean) => {
        const dir = join(root, 'RES/evidence', green ? 'PREGATE-GREEN' : 'PREGATE-RED', [pr.number, head.slice(0, 12), host].join('-'));
        const file = writePregateReceipt(dir, { pr: pr.number, head, host, focused,
          status: green ? 'LIGHT_PASS_NOT_FULL_GATE' : 'RED', steps: [{ name: 'focused', exit: green ? 0 : 1 }],
          ...(baseline ? { focusedBaseline: { mine: 1, onMain: 1, newFailures: [] } } : {}) });
        utimesSync(file, new Date(now - 1000), new Date(now - 1000));
      };
      const deps = defaultLandDeps({ stateRoot: root, prNow: async () => pr, listPrs: async () => [pr],
        receipt: (n, h) => pickLandPregateReceipt(n, h, root, root, indexPregateReceiptDirs(root, 'PREGATE-GREEN').get(n) ?? [],
          indexPregateReceiptDirs(root, 'PREGATE-RED').get(n) ?? []),
        reviewHold: () => ({ admit: true, via: 'clear', why: 'fixture review' }) });
      const rows: Record<string, unknown>[] = [];
      const ledger = (row: Record<string, unknown>) => { rows.push(row); };
      const resolve = () => resolveCars([pr.number], paths, deps, undefined, () => null, { ledger });
      publish(bad, false, false);
      assert.equal((await resolve()).skipped[0]?.repair?.cls, 'baseline-failing-focused');
      assert.equal(failures(root).length, 0);
      if (ctx.seed % 2) publish(bad, false, true);
      else publish(good, true, false);
      const store = liveDeskStore(root);
      const kinds = loadJobKinds();
      const { job } = submit(store, kinds, { kind: 'pregate-light', by: 'TRAIN', params: { pr: String(pr.number), head } }, now);
      store.write({ ...job, host: bad, status: 'done', attempt: kinds.kinds.get(job.kind)!.maxAttempts,
        result: { rc: 1, outTail: 'focused failed' } });
      for (const result of [await resolve(), await resolve()]) {
        assert.equal(result.skipped[0]?.why, 'host-environment');
        assert.equal(result.skipped[0]?.repair, undefined);
        assert.equal(result.skipped[0]?.wait, 'receipt-regate');
      }
      assert.deepEqual(failures(root).map(r => [r.kind, r.ref, r.count]), [['host', bad, 1]]);
      const launches: Job[] = [];
      const dispatch = (room: string[]) => liveDispatch(root, Date.now(), { room: lane => lane === 'pregate' ? room.map(host => ({ host, free: 1, tscSlots: 1 })) : [],
        launch: j => { launches.push(j); return process.pid; } });
      dispatch([bad]);
      assert.equal(launches.length, 0, 'never relax onto the broken host');
      dispatch(hosts);
      assert.deepEqual(launches.map(j => j.host), [good], readFileSync(join(root, 'gate-desk/events.jsonl'), 'utf8'));
      const payload = { head, focused, steps: [{ name: 'focused', exit: 0 }, { name: 'ratchet', exit: 0 }], focusedRaw: '1 pass\n0 fail\n' };
      const result = runPregateLightJob(launches[0]!, { stateRoot: root, seatState: root, timeoutMs: kinds.kinds.get(job.kind)!.timeoutMin * 60000,
        ensureCommit: () => ({ ok: true }), runRemote: () => ({ kind: 'done', rc: 0, stderr: '',
          stdout: '__GATE_DESK_PREGATE_BEGIN__\n' + JSON.stringify(payload) + '\n__GATE_DESK_PREGATE_END__' }) });
      assert.ok('rc' in result && result.rc === 0);
      const after = await resolve();
      assert.deepEqual(after.skipped, []);
      const policy = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
      const train = await runLandTrain(after.cars, { now: Date.now, main: async () => main, ledger,
        build: async (_, cars) => ({ commit: head, merged: [...cars], conflicts: [] }),
        check: async () => ({ verdict: 'green', detail: 'fixture' }),
        land: async car => ({ landed: car.head === head && car.receipt?.endsWith(good) === true, detail: 'fixture' }),
        predictor: () => ({ cars: {}, paths: {} }) }, policy, { root: join(root, 'trains') });
      assert.deepEqual(train.landed.map(c => c.head), [head]);
      assert.ok(!rows.some(row => row.event === 'train.queue-drop'));
      ctx.recorder.event('train.host-environment', { host: bad, retry: good, landed: train.landed });
      return { ok: true };
    } finally {
      if (previous === undefined) delete process.env.RESOURCE_FACTS_LEDGER;
      else process.env.RESOURCE_FACTS_LEDGER = previous;
    }
  },
}];
