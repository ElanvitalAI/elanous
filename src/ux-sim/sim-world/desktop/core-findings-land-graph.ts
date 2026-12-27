// CORE-FINDINGS-LAND-GRAPH — Core findings in land-graph: guest.ready without retry rejects empty nonzero; guard rc 124/signal stops train
import { strict as assert } from 'node:assert';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prlctlTransport, withSnapshot, type PrlRun } from '../../../land-graph/win-scenario-prlctl-transport.js';
import { deploySettings } from '../../../land-graph/win-scenario-runner.js';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { landMergeLocked } from '../../../land-graph/train/live.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario } from '../types.js';
import { fakePrl } from './win-scenario-prlctl-transport.js';

const STEPS = [{ id: 'install' }, { id: 'first-window' }] as never;

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CORE-FINDINGS-LAND-GRAPH',
    title: 'Core findings in land-graph: guest.ready without retry rejects empty nonzero; guard rc 124/signal stops train',
    async run(ctx) {
      // C1 · PRL-TRANSPORT-DEPLOY-RETRY: guest.ready() without a retry policy must immediately reject empty-output nonzero exits
      // so a later success cannot permit deployment.
      {
        const target = { host: 'local', vm: 'vm', snapshot: 'base' };
        const fake = fakePrl();
        const dir = join(ctx.universeRoot, 'prl-empty-nonzero');
        mkdirSync(dir, { recursive: true });
        let calls = 0;
        const run: PrlRun = (args, ms) => {
          const body = args.at(-1) ?? '';
          if (args[0] === 'exec' && body === 'exit 0') {
            calls++;
            // First probe returns empty-output nonzero; subsequent probes return success.
            if (calls === 1) return { status: 1, stdout: '', stderr: '' };
          }
          return fake.run(args, ms);
        };
        const transport = prlctlTransport({
          run, vm: target.vm, dir, timeoutMs: 1000, python: 'py', config: () => ({ ok: 1 }),
        });
        const out = await withSnapshot(target, run, () => transport.deploy(STEPS, deploySettings('a'.repeat(40))));
        ctx.recorder.event('c1.empty-nonzero-no-retry', { error: out.error, calls, files: fake.files.size, restore: out.restore.ok });
        assert.equal(out.error, 'guest readiness', 'empty-output nonzero without retry must fail immediately');
        assert.equal(calls, 1, 'must not poll after empty-output nonzero failure');
        assert.equal(fake.files.size, 0, 'later success must not permit deployment');
        assert.equal(out.restore.ok, true, 'snapshot must be restored');
      }

      // C1 edge · recognized transient conditions without retry still poll and succeed on a later success.
      {
        const target = { host: 'local', vm: 'vm', snapshot: 'base' };
        const fake = fakePrl();
        const dir = join(ctx.universeRoot, 'prl-transient-no-retry');
        mkdirSync(dir, { recursive: true });
        let calls = 0;
        const run: PrlRun = (args, ms) => {
          const body = args.at(-1) ?? '';
          if (args[0] === 'exec' && body === 'exit 0') {
            calls++;
            if (calls === 1) return { status: 1, stdout: '', stderr: 'Unable to open new session' };
          }
          return fake.run(args, ms);
        };
        const transport = prlctlTransport({
          run, vm: target.vm, dir, timeoutMs: 1000, python: 'py', config: () => ({ ok: 1 }),
        });
        const out = await withSnapshot(target, run, () => transport.deploy(STEPS, deploySettings('a'.repeat(40))));
        ctx.recorder.event('c1.transient-no-retry', { error: out.error ?? null, calls, files: fake.files.size });
        assert.equal('error' in out, false, 'recognized transient condition should still poll and succeed');
        assert.equal(calls, 2);
        assert.equal(fake.files.has('uia_runner.py'), true);
      }

      // C2 · LAND-REFUSAL-GUARD-CRASH-AS-INFRA: markerless rc 124 and signal exits (rc > 128) in landMergeLocked must set
      // guardInfra=true and stop further landing attempts in the same train.
      const policy = parseLandTrainPolicy(readFileSync(join(process.cwd(), 'graphs/policies/land-train.yaml'), 'utf8'));
      for (const [label, rc] of [['markerless-124', 124], ['signal-143', 143]] as const) {
        const caseDir = join(ctx.universeRoot, `train-${label}`);
        mkdirSync(caseDir, { recursive: true });
        const head = 'b'.repeat(40);
        const cars: Car[] = [201, 202].map((pr) => {
          const receipt = join(caseDir, `GREEN-${pr}`);
          writeFileSync(receipt, head);
          return { pr, head, receipt, files: [`src/${pr}.ts`], changedLines: 1, priorRefusals: 0 };
        });
        let attempts = 0;
        const rows: Record<string, unknown>[] = [];
        const ports: TrainPorts = {
          main: async () => 'c'.repeat(40),
          build: async (_, batch) => ({ commit: head, merged: [...batch], conflicts: [] }),
          check: async () => ({ verdict: 'green', detail: 'passed' }),
          land: async () => {
            attempts++;
            return landMergeLocked({
              argv: ['bash', '-c', `exit ${rc}`],
              env: process.env,
              lockFile: join(caseDir, 'merge.lock'),
              timeoutMs: 10_000,
              retryMs: 1,
            });
          },
          now: () => 0,
          ledger: (row) => { rows.push(row); },
        };
        const res = await runLandTrain(cars, ports, policy, {
          root: join(caseDir, 'state'),
        });
        ctx.recorder.event(`c2.${label}`, { attempts, landed: res.landed.length, refused: res.refused.length, sentBack: res.sentBack });
        assert.equal(attempts, 1, `${label}: must stop further landing attempts in the same train`);
        assert.equal(res.landed.length, 0);
        assert.equal(res.refused.length, 0);
        assert.deepEqual(res.sentBack.map((x) => ({ pr: x.pr, infra: x.infra })), [
          { pr: 201, infra: true },
          { pr: 202, infra: true },
        ]);
        assert.equal(rows.some((r) => r.event === 'train.land-held'), true);
        assert.equal(rows.some((r) => r.event === 'train.land-refused'), false);
      }

      return { ok: true };
    },
  },
];
