import { strict as assert } from 'node:assert';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { reviewScenePass } from '../../../kit/review-loop/proof.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, projectReviewLedger } from '../../../kit/stage-ledger/review.js';
import { dispatchTrainReview, reviewSettledOn } from '../../../land-graph/train/review-dispatch.js';
import { harness, HEAD_NORMAL, OPTS } from './review-verdict-devices.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-READS-GOAL-EDGES',
  title: 'Listed edges with PASS proof settle in one review',
  async run(ctx) {
    const body = ['## CONTRACT', '```yaml', 'contract: goal-contract@1',
      'core:', '  - {id: C1, claim: Save records, security4: none, proof: {kind: sim, ref: judge/SAVE, status: exists}}',
      'edges:', '  - {id: E1, case: Empty ledger, expect: pinned, proof: {kind: sim, ref: judge/EMPTY, status: exists}}',
      '  - {id: E2, case: Missing id, expect: pinned, proof: {kind: sim, ref: judge/MISSING, status: exists}}',
      '```'].join('\n');
    const pr = 60106, head = HEAD_NORMAL;
    const receipt = (scenario: string) => ({
      runId: `${pr}-${head.slice(0, 12)}-${scenario}`,
      summary: { sourceHead: head, scenarios: [1, 2, 3, 4, 5].flatMap(seed => (['legacy', 'graph'] as const).map(engine => ({
        world: 'judge' as const, scenario, seed, engine, verdict: 'pass' as const, expected: 'green' as const,
        actual: 'pass' as const, diffFirstLine: null, observedReason: null, dir: '', wallMs: 1,
      }))) },
    });
    const receipts = ['SAVE', 'EMPTY', 'MISSING'].map(receipt);
    const store = fileReviewLedgerStore(ctx.universeRoot);
    const io = { store, policy: loadReviewStagePolicy().policy! };
    const h = harness();
    const gh = h.deps.gh;
    let calls = 0;
    const old = process.env.ELANOUS_STATE_DIR;
    process.env.ELANOUS_STATE_DIR = ctx.universeRoot;
    try {
      assert.equal(dispatchTrainReview(io, pr, head).state, 'asked');
      const result = await runSelfReviewCliCommand([String(pr)], { ...OPTS, json: true, noContextPack: true }, {
        ...h.deps,
        gh: (args, timeout) => args.includes('title,body')
          ? { status: 0, stdout: JSON.stringify({ title: 'Save records', body }), stderr: '' }
          : gh(args, timeout),
        reviewPullRequest,
        reviewScenePass: (n, sha) => reviewScenePass(n, sha, receipts, new Map()),
        makeApiLlm: (model, options) => async () => {
          calls++;
          options?.onResolved?.('sim', model);
          return ['VERDICT: FAIL', 'securityClear: true', 'REQUIREMENT-CHECK:',
            '- goal: Save records with observable proof', '- split: One goal without duplicate implementation',
            '- universe: Isolated synthetic receipts', '- coreEdge: Core proof and listed edge cases are separate',
            'MUST-FIX:', '- [core] Empty ledger', '- [core] Missing id'].join('\n');
        },
      });
      assert.equal(result.failed, 0, JSON.stringify(result));
      assert.equal(calls, 1);
      const rows = store.read().rows;
      const ledger = projectReviewLedger(rows);
      const entry = [...ledger.entries.values()][0];
      assert.ok(entry, JSON.stringify(rows));
      assert.deepEqual(entry.findings, [
        { text: 'Empty ledger', class: 'edge', scene: 'judge/EMPTY', fixed: true },
        { text: 'Missing id', class: 'edge', scene: 'judge/MISSING', fixed: true },
      ]);
      assert.deepEqual(entry.coreProofs,
        [{ id: 'C1', proof: { kind: 'sim', ref: 'judge/SAVE', status: 'exists' }, passed: true }]);
      assert.equal(reviewSettledOn(ledger, pr, head), true);
      assert.equal(dispatchTrainReview(io, pr, head).state, 'result');
      assert.equal(store.read().rows.length, rows.length, 'second dispatch must not enqueue another request');
      ctx.recorder.event('review-settlement', { rows: rows.length, settled: true, findings: entry.findings });
      return { ok: true };
    } finally {
      if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
    }
  },
}];
