import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runBothHands, type BothHandsPart } from '../../../rtcu/multi-os/both-hands.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as parentScenarios } from './WINMAC-BOTH-HANDS-AT-ONCE.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WINMAC-BOTH-HANDS-AT-ONCE-REST-C2',
  title: 'A dependent part runs only after its result digest matches',
  async run(ctx) {
    const parent = await parentScenarios[0]!.run(ctx);
    assert(parent.ok, `Expected existing scenario to pass; observed ${JSON.stringify(parent)}`);
    const bytes = Buffer.from('synthetic result');
    const digest = createHash('sha256').update(bytes).digest('hex');
    const plan = (sha256: string): BothHandsPart[] => [
      { id: 'source', hand: 'windows' },
      { id: 'consumer', hand: 'mac', dependsOn: { id: 'source', sha256 } },
    ];
    let clock = 0;
    const calls: string[] = [];
    const ports = {
      signal: new AbortController().signal,
      now: () => ++clock,
      windows: async () => { calls.push('source'); return bytes; },
      mac: async (_part: BothHandsPart, input: Buffer | undefined) => {
        calls.push('consumer');
        assert.deepEqual(input, bytes, `Expected verified input; observed ${input?.toString()}`);
        return Buffer.from('used');
      },
    };
    const good = await runBothHands(plan(digest), ports);
    assert.deepEqual(good.map(row => row.status), ['done', 'done'], `Expected both parts done; observed ${JSON.stringify(good)}`);
    assert.deepEqual(calls, ['source', 'consumer'], `Expected source before consumer; observed ${JSON.stringify(calls)}`);
    assert(good[1]!.startedAt! > good[0]!.endedAt!, `Expected consumer after source; observed ${JSON.stringify(good)}`);
    calls.length = 0;
    const bad = await runBothHands(plan('0'.repeat(64)), ports);
    assert.deepEqual(bad.map(row => row.status), ['done', 'blocked'], `Expected mismatched result blocked; observed ${JSON.stringify(bad)}`);
    assert.deepEqual(calls, ['source'], `Expected consumer never called on mismatch; observed ${JSON.stringify(calls)}`);
    assert.equal(bad[1]!.startedAt, null, `Expected no consumer start on mismatch; observed ${JSON.stringify(bad[1])}`);
    assert(bad[1]!.why.includes(digest), `Expected observed digest in reason; observed ${bad[1]!.why}`);
    ctx.recorder.event('desktop.both-hands.rest-c2', { seed: ctx.seed, good, bad });
    return { ok: true };
  },
}];
