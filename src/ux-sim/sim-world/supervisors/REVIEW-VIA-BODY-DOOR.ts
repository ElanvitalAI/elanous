import { fixtureConfigRoot } from './fixture-config-root.js';
import { strict as assert } from 'node:assert';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { harness, HEAD_NORMAL, REVIEW_FIXTURE_MODEL } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { loadHeteroBodyContract, writeHandoffManifest } from '../../../kit/hetero-body/contract.js';
import { fileReviewLedgerStore } from '../../../kit/stage-ledger/review.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-VIA-BODY-DOOR',
  title: 'One PR and head yield the same verdict receipt through each review body',
  async run(ctx) {
    const prior = process.env.ELANOUS_STATE_DIR;
    const contract = loadHeteroBodyContract();
    const reply = 'VERDICT: FAIL\nREQUIREMENT-CHECK:\n- goal: preserve writes\n- split: single change\n- universe: isolated\n- coreEdge: lost writes are core\nMUST-FIX:\n- Concurrent writes lose the previous result';
    const id = (door: string) => Object.keys(contract.doors).find(k => contract.doors[k] === door)!;
    async function round(mode: string, body?: string) {
      const root = join(ctx.universeRoot, mode);
      mkdirSync(root, { recursive: true });
      process.env.ELANOUS_STATE_DIR = root;
      const restoreConfig = fixtureConfigRoot(root);
      try {
      const { deps } = harness({});
      deps.reviewPullRequest = reviewPullRequest;
      let api = 0;
      deps.makeApiLlm = (model, options) => async () => {
        api++;
        options?.onResolved?.('fixture', model);
        return reply;
      };
      const calls: string[] = [];
      deps.bodyDoor = async req => {
        calls.push(req.door);
        assert.equal(req.body, body);
        assert.match(req.goal, /diff --git a\/x b\/x/);
        if (mode === 'timeout') return { ended: 'timeout', text: 'VERDICT: PASS' };
        if (mode === 'empty') return { ended: 'ok', text: 'No result' };
        if (req.door !== 'fleet-child-harness') return { ended: 'ok', text: reply };
        writeFileSync(join(req.workdir, 'review.txt'), reply);
        writeFileSync(join(req.workdir, 'review.artifact.json'), JSON.stringify({
          apiVersion: 'elanous/elan-artifact@1', id: 'review.report', kind: 'doc', title: 'Review', path: 'review.txt',
          producedBy: { elan: 'review', template: 'report', role: 'reviewer' }, version: 1, facts: {},
        }));
        const artifactsDir = join(root, 'artifacts');
        const ref = writeHandoffManifest(contract, { artifactsDir, sourceDir: req.workdir, node: req.node,
          body: req.body, files: ['review.txt'], partial: mode === 'partial' });
        assert.ok(ref.ok, JSON.stringify(ref));
        return { ended: 'ok', text: 'VERDICT: PASS', handoff: { artifactsDir, ...ref } };
      };
      const out = await runSelfReviewCliCommand(['5502'], {
        intent: 'Preserve concurrent writes', json: true, noContextPack: true,
        ...(body ? { body } : { model: REVIEW_FIXTURE_MODEL }),
      }, deps);
      const row = out.results[0]!;
      assert.equal(api, body ? 0 : 1);
      assert.deepEqual(calls, body && mode !== 'unknown' ? [contract.doors[body]] : []);
      const rows = fileReviewLedgerStore(root).read().rows.filter(r => r.phase === 'result');
      assert.equal(rows.length, 1, JSON.stringify(row)?.slice(0, 500));
      const meta = rows[0]!.meta!;
      if (body) {
        assert.equal(row.reviewRoute, 'body');
        assert.equal(meta.reviewer, 'body:' + body);
        assert.ok(row.bodyRunId);
        assert.equal(meta.runId, row.bodyRunId);
      }
      if (['timeout', 'empty', 'unknown', 'partial'].includes(mode)) {
        assert.deepEqual([out.failed, row.reviewed, row.verdict, meta.reviewed, meta.verdict], [1, false, null, false, null]);
      } else {
        assert.deepEqual([row.headCommit, meta.reviewed, meta.verdict], [HEAD_NORMAL, true, 'fail'], mode + ' ' + row.failureReason);
        assert.deepEqual(meta.must, ['Concurrent writes lose the previous result']);
      }
      return Object.keys(meta).filter(k => k !== 'runId').sort();
      } finally { restoreConfig(); }
    }
    try {
      const keys = await round('ordinary');
      for (const door of ['mission', 'native', 'fleet-child-harness']) {
        assert.deepEqual(await round(door, id(door)), keys);
      }
      await round('timeout', id('mission'));
      await round('empty', id('native'));
      await round('partial', id('fleet-child-harness'));
      await round('unknown', 'missing-body');
      ctx.recorder.event('review.body.parity', { head: HEAD_NORMAL, keys });
      return { ok: true };
    } finally {
      if (prior === undefined) delete process.env.ELANOUS_STATE_DIR;
      else process.env.ELANOUS_STATE_DIR = prior;
    }
  },
}];
