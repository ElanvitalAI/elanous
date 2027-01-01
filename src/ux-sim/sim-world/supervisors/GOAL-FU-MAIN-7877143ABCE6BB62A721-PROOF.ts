import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { failures } from '../../../kit/failure-inbox/index.js';
import { hostObservation, liveHostHealthTick, loadHostObservationPolicy, recordHostObservations } from '../../../kit/host-liveness/observations.js';
import { openMsgStore } from '../../../msg/msg-store.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const testFile = 'src/ux-sim/sim-world/supervisors/GOAL-FAIL-STRUCT-CF2FF4040D75832106C8-1341-PROOF.test.ts';
const testName = '^repeated transport timeouts keep one owned failure per worker$';

function runTransportFixture(root: string, seed: number, repaired: boolean) {
  mkdirSync(root, { recursive: true });
  const ledgerPath = join(root, 'world.jsonl');
  const policy = loadHostObservationPolicy();
  const now = new Date();
  const [lost, stale, service, retired] = ['lost', 'stale', 'service', 'retired'].map(
    k => `sim-${k}-${repaired ? 'repaired' : 'unrepaired'}-${seed}`,
  ) as [string, string, string, string];

  for (const host of [lost, stale, service, retired]) {
    const args = { host, by: 'GUARDIAN', reason: 'synthetic transport fixture' };
    const added = writeHost(
      {
        ...args,
        op: 'add',
        addTags: [host === service ? 'role:service' : 'role:test'],
        health: host === lost ? policy.readyHealth : policy.downHealth,
      },
      { ledgerPath, now },
    );
    if (added.result !== 'applied') {
      throw new Error(`writeHost add failed: ${JSON.stringify(added)}`);
    }
    if (host === retired) {
      const ret = writeHost({ ...args, op: 'retire' }, { ledgerPath, now });
      if (ret.result !== 'applied') {
        throw new Error(`writeHost retire failed: ${JSON.stringify(ret)}`);
      }
    }
  }

  const stepMs = repaired ? policy.probeTimeoutSec * 1000 : 1000;
  const timeout = (host: string, at: Date) =>
    hostObservation({
      host,
      at: at.toISOString(),
      by: 'GUARDIAN',
      source: 'sim:transport',
      signal: 'ssh',
      ok: false,
      detail: repaired && host === lost ? 'class=timeout' : 'class=unknown timeout',
    });

  recordHostObservations(
    [lost, stale, service, retired].flatMap(host =>
      Array.from({ length: policy.downAfterConsecutiveFail }, (_, i) =>
        timeout(host, new Date(now.getTime() - (policy.downAfterConsecutiveFail - i) * stepMs)),
      ),
    ),
    ledgerPath,
  );

  const tick = (at: Date) =>
    liveHostHealthTick(at, {
      ledgerPath,
      stateRoot: root,
      leases: [],
      probe: host => [timeout(host, at)],
    });

  const first = tick(now);
  const journal = () => readFileSync(join(root, 'failure-inbox.jsonl'), 'utf8');
  const initial = journal();
  const later = tick(new Date(now.getTime() + (policy.silentDownRedMin + 1) * 60_000));
  const rows = failures(root);
  const store = openMsgStore(join(root, 'msg', 'messages.db'));
  try {
    return {
      checks: {
        lost: first.applied.some(t => t.host === lost && t.to === policy.downHealth),
        aged: Boolean(later.downAging?.some(d => d.host === stale && d.red && d.class === 'unknown')),
        scoped: rows.length === 2 && [lost, stale].every(h => rows.some(r => r.ref === h)),
        owned: rows.every(r => r.owner === 'HEAL' && r.status === 'routed' && r.count === 1),
        stable: journal() === initial,
        mail: store.list('HEAL').length === 2,
        retired: !later.probed.includes(retired),
      },
      rowCount: rows.length,
      mailCount: store.list('HEAL').length,
    };
  } finally {
    store.close();
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'GOAL-FU-MAIN-7877143ABCE6BB62A721-PROOF',
    title: 'Repeated transport timeouts keep one owned failure per worker and pin the #55570 repair',
    async run(ctx) {
      // 1. Pre-#55570 fixture (uniform class=unknown timeout + 1s spacing) must fail the invariant.
      const unrepaired = runTransportFixture(join(ctx.universeRoot, 'unrepaired'), ctx.seed, false);
      const unrepairedFailed = Object.keys(unrepaired.checks).filter(
        k => !unrepaired.checks[k as keyof typeof unrepaired.checks],
      );
      if (unrepairedFailed.length === 0) {
        return simWorldFailure(
          'pre-#55570 unrepaired fixture unexpectedly passed all checks',
          'unrepaired fixture did not reproduce failure',
        );
      }
      ctx.recorder.event('unrepaired-fixture-red', { failed: unrepairedFailed });

      // 2. Post-#55570 fixture (class=timeout for lost + probeTimeoutSec spacing) must pass all checks.
      const repaired = runTransportFixture(join(ctx.universeRoot, 'repaired'), ctx.seed, true);
      const repairedFailed = Object.keys(repaired.checks).filter(
        k => !repaired.checks[k as keyof typeof repaired.checks],
      );
      if (repairedFailed.length > 0) {
        return simWorldFailure(
          `repaired fixture failed checks: ${repairedFailed.join(', ')}`,
          'repaired transport fixture regressed',
        );
      }
      ctx.recorder.event('repaired-fixture-green', {
        rowCount: repaired.rowCount,
        mailCount: repaired.mailCount,
      });

      // 3. Exercise the pinned test through the real Bun entry point.
      const run = spawnSync(process.execPath, ['test', testFile, '-t', testName], {
        encoding: 'utf8',
        timeout: 90_000,
      });
      const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
      if (run.error || run.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
        return simWorldFailure(
          `exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`,
          'named 1341-PROOF test did not pass',
        );
      }
      ctx.recorder.event('named-test-green', {
        file: testFile,
        test: 'repeated transport timeouts keep one owned failure per worker',
        pass: 1,
        fail: 0,
      });
      return { ok: true };
    },
  },
];
