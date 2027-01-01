// Partial TEMPLATE-PROMOTE evidence: reject failed measurements and exercise the promotion helper.
// The production supervisor entry is not yet covered by this scene.
import assert from 'node:assert/strict';
import { compareArgVariantRuns, type ArgVariantTrialResult } from '../../../graph-runner/arg-variant-ab.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as promotionScenarios } from './promise-kept-template-promote.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEMPLATE-PROMOTE-WINNER',
  title: 'Failed A/B measurements cannot promote a variant',
  async run(ctx) {
    const baseline: ArgVariantTrialResult[] = [{ seed: 1, ok: false, status: 'timeout', throughput: 0, path: [], error: 'timed out' }];
    const candidate: ArgVariantTrialResult[] = [{ seed: 1, ok: true, status: 'done', throughput: 10, path: [] }];
    const result = compareArgVariantRuns(baseline, candidate, { tieBand: 0.1, minThroughputRatio: 1.1 });
    assert.equal(result.verdict, 'invalid');
    assert.equal(result.promote, false);
    ctx.recorder.event('failed-measurement-rejected', { verdict: result.verdict });
    return await promotionScenarios[0]!.run(ctx);
  },
}];
