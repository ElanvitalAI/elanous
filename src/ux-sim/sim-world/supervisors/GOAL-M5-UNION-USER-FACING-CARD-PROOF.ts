import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runUnionCli } from '../../../kit/elan-organ/union-live.js';
import type { SubagentEnvelope } from '../../../worker/subagent-scale-out.js';
import facts from '../elan-organ/elan-organ-cross-host.facts.yaml';
import type { SimWorldScenario } from '../types.js';

const cases = [
  ['GOAL-M5-UNION-USER-FACING-CARD-PROOF', 'Verified workers produce one PASS card'],
  ['M5-UNION-CARD-SINGLE-HOST', 'One host requires capacity recovery'],
  ['M5-UNION-CARD-STALE', 'A stale worker reply leaves a missing check'],
] as const;

export const simWorldScenarios: readonly SimWorldScenario[] = cases.map(([id, title]) => ({
  id, title,
  async run(ctx) {
    const hosts = (facts as { hosts: string[] }).hosts;
    const single = id === 'M5-UNION-CARD-SINGLE-HOST';
    const stale = id === 'M5-UNION-CARD-STALE';
    let pid = 0;
    let run: string | undefined;
    let first: string | undefined;
    const reply = (env: SubagentEnvelope, machine: string) => {
      const check = env.argv!.at(-1)!;
      run ??= env.argv!.at(-3)!;
      first ??= check;
      const host = createHash('sha256').update(single ? hosts[0]! : machine).digest('hex');
      return { ok: true, output: [stale && first === check ? 'previous' : run, check, host, ++pid].join('|') };
    };
    const messages: string[] = [];
    const code = await runUnionCli([], ctx.universeRoot, { tty: true, write: text => messages.push(text) }, {
      localCeiling: 1,
      hosts: () => hosts.map((name, index) => ({ name, target: 'child-harness', online: true, freeSlots: 5 - index })),
      async runLocal(env) { await Bun.sleep(0); return reply(env, hosts[1]!); },
      async runRemote(env, host) { return reply(env, host); },
    });
    ctx.recorder.event('union.card', { code, messages });
    assert.equal(code, single || stale ? 1 : 0);
    assert.equal(messages.length, 1);
    const card = messages[0]!;
    assert.ok(card.startsWith(`Union verification · ${single || stale ? 'FAIL' : 'PASS'}\nRun ${run}\n`));
    if (single) assert.match(card, /Hosts 1 .*\nNext · Restore worker capacity/);
    else if (stale) {
      assert.ok(card.includes(`Missing checks 1 · Open leases 0\nMissing · ${first}\nNext · re-author`));
    } else assert.ok(card.endsWith('Workers 5 · Hosts 2 · Missing checks 0 · Open leases 0'));
    return { ok: true };
  },
}));
