// Reuse the existing six-way boundary scene and enter the document door independently.
import assert from 'node:assert/strict';
import { runUnionDocument } from '../../../kit/union-spec/document.js';
import { simWorldScenarios as sixWays } from '../fleet/six-ways-one-answer-at-the-end.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REBUILD-PR-62836-PROOF',
  title: 'Six ways end with one answer and open points',
  async run(ctx) {
    try {
      // E1: run the original boundary checks, including synthesis failure, timeout and cancellation.
      const boundaries = await sixWays[0]!.run(ctx);
      assert.equal(boundaries.ok, true, `six-way boundary scene failed: ${JSON.stringify(boundaries)}`);
      // C1 / U1: enter the real document path with a fake, unavailable external checker.
      const document = JSON.stringify({ apiVersion: 'elanous/v1', kind: 'Union', metadata: { name: 'proof' }, spec: {
        goal: 'Check the result', bodies: { maker: { needs: { verbs: ['make'] } }, checker: { needs: { verbs: ['verify'] } } },
        topology: { pattern: 'generator-verifier', make: { body: 'maker' }, verify: { body: 'checker', checks: ['tests'] }, maxRounds: 2 },
        failure: { retry: 0 },
      } });
      const result = await runUnionDocument(document, {
        now: Date.now, record() {},
        async launch() { return { ok: true, output: 'The proposed answer.' }; },
        async check() { return { status: 'not checked', evidence: 'measurement unavailable' }; },
      });
      assert.equal(result.final?.answer, 'The proposed answer.');
      assert.ok(result.final?.open.some(item => item.includes('tests') && item.includes('measurement unavailable')), `missing open check: ${JSON.stringify(result.final)}`);
      ctx.recorder.event('one-answer-proof', { checked: true });
      return { ok: true as const };
    } catch (error) {
      return simWorldFailure(`One answer and open points: ${String(error)}`, 'one-answer proof failed');
    }
  },
}];
