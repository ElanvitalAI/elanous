// CASE-REPAIR-126D4E4D-14498-1-REST-OPEN — Body-wrap failure reason identifies last specific self-check refusal, limit, and attempt history
import assert from 'node:assert/strict';
import { selfCheckInstruction } from '../../../worker/self-check.js';
import { simWorldScenarios as originalProof } from './goal-case-repair-126d4e4d-14498-1-proof.js';
import { loadWrapPolicy, runBodyWrap, type WrapRow } from '../../../worker/body-wrap.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'CASE-REPAIR-126D4E4D-14498-1-REST-OPEN',
    title: 'Body-wrap failure reason identifies last specific self-check refusal, limit, and attempt history',
    async run(ctx) {
      try {
        const policy = loadWrapPolicy();
        const checkReasons = [
          'self-check: cut "fix" stayed green without the change\nCommit your work;',
          'self-check: cut "unread" stayed green without the change\nCommit your work;',
          'self-check: callers missing for src/worker/body-wrap.ts#runBodyWrap\nCommit your work;',
        ];
        let checkCalls = 0;
        const rows: WrapRow[] = [];
        const asks: string[] = [];

        const result = await runBodyWrap({
          acts: ['continue'],
          record: row => rows.push(row),
          step: async name => (name === 'check' ? (checkReasons[checkCalls++] ?? checkReasons.at(-1)!) : null),
          repair: async (_refusal, ask) => {
            asks.push(ask);
            return null;
          },
        }, policy);

        ctx.recorder.event('body-wrap.self-check.limit', {
          ok: result.ok,
          limit: result.limit,
          repairs: result.repairs,
          checkCalls,
          why: result.why,
        });

        assert.equal(policy.maxSame, 2, 'existing maxSame continuation limit stays 2');
        assert.equal(result.ok, false, 'run must fail when continuation limit is reached');
        assert.equal(result.limit, 'same', 'run must report continuation limit kind "same"');
        assert.equal(result.repairs, 2, 'existing continuation limit allows exactly 2 repairs');
        assert.equal(checkCalls, 3, 'check runs once initially and once after each of the 2 continuations');
        assert.equal(result.refusal?.code, 'self-check', 'refusal code must remain self-check');
        assert.equal(result.why.split(' · ')[0], 'limit reached: «continue» 2 times for self-check', 'why must keep the limit segment first');
        assert.ok(result.why.includes('last: self-check: callers missing for src/worker/body-wrap.ts#runBodyWrap'), `why must identify the last specific refusal: ${result.why}`);
        assert.ok(
          result.why.includes('tried: ')
          && result.why.includes('self-check: cut "fix" stayed green without the change')
          && result.why.includes('self-check: cut "unread" stayed green without the change'),
          `why must include the attempt history with distinct reasons: ${result.why}`,
        );
        assert.equal(asks.length, 2, 'two continuation repairs were attempted');
        return await mainProof.run(ctx);
      } catch (error) {
        return simWorldFailure(
          'body-wrap failure reason did not report last specific self-check refusal, limit, and attempt history',
          error instanceof Error ? error.message : String(error),
        );
      }
    },
  },
];
// Verify the continuation-limit result through the shipped body-wrap entry, and retain the original repair's proof.
const mainProof: SimWorldScenario = {
  id: 'CASE-REPAIR-126D4E4D-14498-1-REST-OPEN',
  title: 'Continuation limit reports the latest self-check refusal',
  async run(ctx) {
    const refusals = [
      'self-check: self-check.json is missing',
      'self-check: no cut for «unread» and no reason in `none`',
      'self-check: «was» of the cut for «fix» is not exactly once in src/app.ts',
    ];
    let checks = 0, continues = 0;
    const result = await runBodyWrap({
      acts: ['continue'],
      record: () => {},
      step: async step => step === 'check' ? `${refusals[checks++] ?? 'unexpected extra check'}\n${selfCheckInstruction(ctx.universeRoot)}` : null,
      repair: async () => { continues++; return null; },
    });
    ctx.recorder.event('continuation-limit', { checks, continues, ok: result.ok, limit: result.limit, why: result.why });
    if (result.ok || result.limit !== 'same' || result.repairs !== 2 || checks !== 3 || continues !== 2
      || !result.why.includes('limit reached: «continue» 2 times for self-check')
      || !result.why.includes(refusals[2]!) || !result.why.includes('tried:')
      || result.why.includes('Commit your work; do not push it')) {
      return simWorldFailure(`continuation limit: ${JSON.stringify({ checks, continues, result })}`);
    }
    // Pin the existing bounded-history and fleet-harness behavior as well as the direct path.
    const pinned = await originalProof[0]!.run(ctx);
    if (!pinned.ok) return pinned;
    return { ok: true, detail: 'Latest refusal, limit and attempt history survive the continuation limit; existing proof remains green.' };
  },
};
