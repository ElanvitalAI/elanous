import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { runUnionVerification } from '../../../kit/elan-organ/union-live.js';
import { readReceiptRows } from '../../../kit/receipt/index.js';
import type { SubagentEnvelope } from '../../../worker/subagent-scale-out.js';
import type { SimWorldScenario } from '../types.js';
import world from './capsule-spot-union.facts.yaml';

export const simWorldScenarios: readonly SimWorldScenario[] = ['PROOF', 'HOST-LOSS', 'DUPLICATE'].map(mode => ({
  id: `GOAL-M5-UNION-N10-HOSTS3-${mode}`,
  title: `Ten-member three-host verification: ${mode}`,
  async run(ctx) {
    const hosts = world.hosts as string[];
    assert.ok(hosts.length >= 3);
    const runId = `n10-${mode}-${ctx.seed}`;
    let serial = 0;
    const answer = async (env: SubagentEnvelope, machine: string) => {
      const pid = mode === 'DUPLICATE' ? 1 : ++serial;
      await Bun.sleep(0);
      const host = createHash('sha256').update(machine).digest('hex');
      return { ok: true, output: [runId, env.argv!.at(-1), host, pid].join('|') };
    };
    const result = await runUnionVerification(ctx.universeRoot, {
      localCeiling: 1,
      hosts: () => hosts.slice(1, mode === 'HOST-LOSS' ? 2 : 3).map(name => ({
        name, target: 'child-harness', online: true, freeSlots: 5,
      })),
      runLocal: env => answer(env, hosts[0]!),
      runRemote: (env, host) => answer(env, host),
    }, runId, 'n10-hosts3');
    assert.equal(result.goal, 'M5-UNION-N10-HOSTS3');
    assert.equal(result.leasesLeft, 0);
    assert.deepEqual(result.missing, []);
    assert.equal(result.ok, mode === 'PROOF', JSON.stringify(result));
    const receipts = readReceiptRows(join(ctx.universeRoot, 'union-receipts.jsonl'));
    assert.equal(receipts.length, mode === 'PROOF' ? 1 : 0);
    if (mode === 'PROOF') {
      assert.equal(result.members, 10);
      assert.equal(result.hosts, 3);
      assert.equal(receipts[0]!.status, 'PASS');
    } else if (mode === 'HOST-LOSS') {
      assert.equal(result.members, 10);
      assert.equal(result.hosts, 2);
    } else assert.ok(result.members < 10);
    ctx.recorder.event('union.n10', result);
    return { ok: true };
  },
}));
