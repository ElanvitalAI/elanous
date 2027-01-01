import assert from 'node:assert/strict';
import { join } from 'node:path';
import { exercise } from './goal-case-repair-734be81b-5270-1-proof.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FAIL-STRUCT-734BE81B10C63E6B7D21-5270-PROOF',
  title: 'Repeated fleet body-time-limit outcomes escalate once with investigation evidence',
  async run(ctx) {
    try {
      const report = exercise(join(ctx.universeRoot, 'with-reason'));
      assert.equal(report.signature, 'body-time-limit');
      assert.match(report.evidence ?? '', /batch:batch-latest-5270/);
      assert.match(report.evidence ?? '', /outcome reason: compiler waited for a locked artifact/);
      assert.match(report.done ?? '', /Investigate the repeated «body-time-limit» outcome/);
      assert.doesNotMatch(report.done ?? '', /fault of the fleet itself/);
      ctx.recorder.event('repeated-outcome-repair', { signature: report.signature, evidence: report.evidence });

      const empty = exercise(join(ctx.universeRoot, 'empty-reason'), '');
      assert.equal(empty.signature, 'body-time-limit');
      assert.match(empty.evidence ?? '', /batch:batch-latest-5270/);
      assert.doesNotMatch(empty.evidence ?? '', /outcome reason:/);
      ctx.recorder.event('empty-reason-repair', { signature: empty.signature, evidence: empty.evidence });
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error), 'repeated outcome investigation evidence was not preserved');
    }
  },
}];
