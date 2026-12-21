import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { runUnionVerification } from '../../../kit/elan-organ/union-live.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import { HostOfflineError, type SubagentEnvelope } from '../../../worker/subagent-scale-out.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as crossHost } from './elan-organ-cross-host.js';
import world from './elan-organ-cross-host.facts.yaml';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-UNION-LIVE-RUN-5X2',
  title: 'One union goal requires five successful workers across two machines',
  async run(ctx) {
    const recovery = await crossHost[0]!.run(ctx);
    if (!recovery.ok) return recovery;
    const hosts = [...(world as { hosts: string[] }).hosts];
    if (ctx.seed % 2 === 0) hosts.reverse();
    const ledger = join(ctx.universeRoot, 'union-receipts.jsonl');
    for (const mode of ['single', 'duplicate', 'partial', 'preempt'] as const) {
      const run = `union-${ctx.seed}-${mode}`;
      let pid = 0;
      let failedCheck: string | undefined;
      const dispatches: string[] = [];
      const answer = (env: SubagentEnvelope, machine: string) => {
        const check = env.argv!.at(-1)!;
        const host = createHash('sha256').update(mode === 'single' ? hosts[0]! : machine).digest('hex');
        if (mode === 'partial' && check === (failedCheck ??= check)) return { ok: false, output: 'test failed' };
        return { ok: true, output: [run, check, host, mode === 'duplicate' ? 1 : ++pid].join('|') };
      };
      const result = await runUnionVerification(ctx.universeRoot, {
        localCeiling: 5,
        hosts: () => hosts.map((name, index) => ({ name, target: 'child-harness', online: true, freeSlots: 5 - index })),
        async runLocal(env) {
          // Keep the local slot occupied through the preemption notification.
          await Bun.sleep(0);
          return answer(env, hosts[1]!);
        },
        runRemote: async (env, host) => {
          dispatches.push(host);
          if (mode === 'preempt' && dispatches.length === 1) throw new HostOfflineError(host);
          return answer(env, host);
        },
      }, run);
      ctx.recorder.event('union.result', result);
      assert.equal(result.leasesLeft, 0);
      const receipts = readReceiptRows(ledger);
      if (mode === 'preempt') {
        assert.equal(new Set(dispatches).size, 2);
        assert.deepEqual([result.ok, result.members, result.hosts, result.repeatedFailures], [true, 5, 2, 0]);
        assert.deepEqual(receipts.map(r => [r.runId, r.status, r.members, r.hosts]), [[run, 'PASS', 5, 2]]);
      } else {
        assert.equal(result.ok, false);
        assert.equal(receipts.length, 0);
        if (mode === 'partial') {
          assert.ok('autopsy' in result);
          assert.equal(result.autopsy, 're-author');
          assert.deepEqual([result.missing, result.repeatedFailures, result.next], [[failedCheck], 1, 'needs-human']);
        }
      }
    }
    return { ok: true };
  },
}];
