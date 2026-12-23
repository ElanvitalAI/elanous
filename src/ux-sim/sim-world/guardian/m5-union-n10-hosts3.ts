// M5-UNION-N10-HOSTS3 — M5 union N=10 across 3 hosts live run verification
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { runUnionVerification } from '../../../kit/elan-organ/union-live.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import type { SubagentEnvelope } from '../../../worker/subagent-scale-out.js';
import type { SimWorldScenario } from '../types.js';
import world from '../supervisors/capsule-spot-union.facts.yaml';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'M5-UNION-N10-HOSTS3',
    title: 'M5 union N=10 across 3 hosts live run verification',
    async run(ctx) {
      const hosts = [...(world.hosts as string[])];
      assert.ok(hosts.length >= 3, 'world facts must provide at least 3 hosts');
      if (ctx.seed % 2 === 0) hosts.reverse();

      const ledger = join(ctx.universeRoot, 'union-receipts.jsonl');

      const makeAnswer = (runId: string, opts?: { duplicatePid?: boolean; failCheck?: string }) => {
        let serial = 0;
        return async (env: SubagentEnvelope, machine: string) => {
          await Bun.sleep(0);
          const check = env.argv!.at(-1)!;
          if (opts?.failCheck && check === opts.failCheck) {
            return { ok: false, output: 'check failed' };
          }
          const pid = opts?.duplicatePid ? 1 : ++serial;
          const host = createHash('sha256').update(machine).digest('hex');
          return { ok: true, output: [runId, check, host, pid].join('|') };
        };
      };

      // Edge 1: 2 hosts only (host loss) must fail the 3-host contract with 0 leases left and 0 receipts.
      const hostLossRunId = `m5-n10-host-loss-${ctx.seed}`;
      const hostLossAnswer = makeAnswer(hostLossRunId);
      const hostLoss = await runUnionVerification(ctx.universeRoot, {
        localCeiling: 1,
        hosts: () => hosts.slice(1, 2).map(name => ({ name, target: 'child-harness', online: true, freeSlots: 5 })),
        runLocal: env => hostLossAnswer(env, hosts[0]!),
        runRemote: (env, host) => hostLossAnswer(env, host),
      }, hostLossRunId, 'n10-hosts3');
      assert.equal(hostLoss.ok, false);
      assert.equal(hostLoss.hosts, 2);
      assert.equal(hostLoss.leasesLeft, 0);
      assert.equal(readReceiptRows(ledger).length, 0);

      // Edge 2: duplicate worker identity must fail the 10-member contract with 0 receipts.
      const dupRunId = `m5-n10-dup-${ctx.seed}`;
      const dupAnswer = makeAnswer(dupRunId, { duplicatePid: true });
      const dup = await runUnionVerification(ctx.universeRoot, {
        localCeiling: 1,
        hosts: () => hosts.slice(1, 3).map(name => ({ name, target: 'child-harness', online: true, freeSlots: 5 })),
        runLocal: env => dupAnswer(env, hosts[0]!),
        runRemote: (env, host) => dupAnswer(env, host),
      }, dupRunId, 'n10-hosts3');
      assert.equal(dup.ok, false);
      assert.ok(dup.members < 10);
      assert.equal(dup.leasesLeft, 0);
      assert.equal(readReceiptRows(ledger).length, 0);

      // Edge 3: partial check failure triggers autopsy and leaves 0 receipts.
      const partialRunId = `m5-n10-partial-${ctx.seed}`;
      const failedCheck = 'src/kit/hetero-body/contract.test.ts';
      const partialAnswer = makeAnswer(partialRunId, { failCheck: failedCheck });
      const partial = await runUnionVerification(ctx.universeRoot, {
        localCeiling: 1,
        hosts: () => hosts.slice(1, 3).map(name => ({ name, target: 'child-harness', online: true, freeSlots: 5 })),
        runLocal: env => partialAnswer(env, hosts[0]!),
        runRemote: (env, host) => partialAnswer(env, host),
      }, partialRunId, 'n10-hosts3');
      assert.equal(partial.ok, false);
      assert.equal(partial.leasesLeft, 0);
      assert.ok(partial.missing.includes(failedCheck));
      assert.equal(readReceiptRows(ledger).length, 0);

      // Core: clean N=10 across 3 hosts produces a PASS receipt.
      const liveRunId = `m5-n10-live-${ctx.seed}`;
      const liveAnswer = makeAnswer(liveRunId);
      const live = await runUnionVerification(ctx.universeRoot, {
        localCeiling: 1,
        hosts: () => hosts.slice(1, 3).map(name => ({ name, target: 'child-harness', online: true, freeSlots: 5 })),
        runLocal: env => liveAnswer(env, hosts[0]!),
        runRemote: (env, host) => liveAnswer(env, host),
      }, liveRunId, 'n10-hosts3');
      assert.equal(live.ok, true, JSON.stringify(live));
      assert.equal(live.goal, 'M5-UNION-N10-HOSTS3');
      assert.equal(live.members, 10);
      assert.equal(live.hosts, 3);
      assert.equal(live.leasesLeft, 0);
      assert.deepEqual(live.missing, []);
      assert.equal(live.repeatedFailures, 0);

      const receipts = readReceiptRows(ledger);
      assert.equal(receipts.length, 1);
      assert.equal(receipts[0]!.runId, liveRunId);
      assert.equal(receipts[0]!.status, 'PASS');
      assert.equal(receipts[0]!.members, 10);
      assert.equal(receipts[0]!.hosts, 3);

      ctx.recorder.event('union.n10.hosts3', { hostLoss, dup, partial, live });
      ctx.recorder.event('simkit.metric', { tasks: 10, completed: 10, hints: 0, calls: 10, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
