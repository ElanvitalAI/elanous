import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRetryPolicy, retryOfficeRollout, type RolloutPC, type RolloutRetryPort } from '../../../office-rollout/retry.js';
import { simWorldScenarios as original } from './core-findings-land-graph-train.js';
import { simWorldScenarios as workNextScenarios } from '../supervisors/goal-work-next-empty-with-ready-cells-proof.js';
import { simWorldScenarios as opsScenarios } from '../ops/office-rollout-retry-from-stage.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PROMISE-KEPT-CORE-FINDINGS-LAND-GRAPH-TRAIN',
  title: 'Failed rollout receipts and interrupted handoffs remain visible',
  async run(ctx) {
    const prior = await original[0]!.run(ctx);
    assert.deepEqual(prior, { ok: true });
    assert.deepEqual(await workNextScenarios[0]!.run(ctx), { ok: true });
    assert.deepEqual(await opsScenarios[0]!.run(ctx), { ok: true });
    const file = join(ctx.universeRoot, `rollout-${ctx.seed}.json`);
    const pc = (handle: string, retries: number): RolloutPC => ({ handle, retries, state: 'failed', lastReason: 'old-reason', receipts: {} });
    const put = (pcs: RolloutPC[]) => writeFileSync(file, JSON.stringify(pcs));
    const get = (): RolloutPC[] => JSON.parse(readFileSync(file, 'utf8'));
    const max = loadRetryPolicy().maxRetriesPerPC;
    assert.ok(max > 0);
    let mode: 'receipt-reject' | 'interrupt' | 'later-error' | 'recover' = 'receipt-reject';
    const calls: string[] = [];
    const port: RolloutRetryPort = {
      async withIdleRun(_handle, work) { return { value: await work(get()) }; },
      async save(value) {
        const rows = get();
        const i = rows.findIndex(row => row.handle === value.handle);
        assert.notEqual(i, -1);
        rows[i] = structuredClone(value);
        put(rows);
        if (mode === 'interrupt' && value.state === 'needs-human') throw Error('cut-after-save');
      },
      async resume(handle, stages, receipt) {
        calls.push(handle);
        if (handle === 'first') {
          await receipt('install', { state: 'failed', reason: 'latest-failure' });
          throw Error('adapter-rejected-after-failed-receipt');
        }
        if (mode === 'later-error') throw Error('later-pc-unexpected-error');
        for (const stage of stages) await receipt(stage, { state: 'complete' });
      },
      observe() {},
    };
    put([pc('first', max - 1), pc('second', 0)]);
    const result = await retryOfficeRollout('office', port);
    assert.deepEqual(result, { refused: false, retried: 2, cards: [{ kind: 'needs-human', pcHandle: 'first', reason: 'latest-failure' }] });
    assert.deepEqual(calls, ['first', 'second']);
    assert.equal(get()[0]?.state, 'needs-human');
    assert.equal(get()[1]?.state, 'complete');
    assert.deepEqual((await retryOfficeRollout('office', port)).cards, [{ kind: 'needs-human', pcHandle: 'first', reason: 'latest-failure' }]);

    mode = 'interrupt';
    put([{ ...pc('first', max), lastReason: 'saved-before-cut' }]);
    await assert.rejects(retryOfficeRollout('office', port), /cut-after-save/);
    assert.equal(get()[0]?.state, 'needs-human');
    mode = 'recover';
    assert.deepEqual((await retryOfficeRollout('office', port)).cards, [{ kind: 'needs-human', pcHandle: 'first', reason: 'saved-before-cut' }]);

    mode = 'later-error';
    put([{ ...pc('first', max), lastReason: 'before-later-error' }, pc('second', 0)]);
    await assert.rejects(retryOfficeRollout('office', port), /later-pc-unexpected-error/);
    mode = 'recover';
    assert.deepEqual((await retryOfficeRollout('office', port)).cards, [{ kind: 'needs-human', pcHandle: 'first', reason: 'before-later-error' }]);
    // A failed receipt is not acknowledged if its durable save fails.
    put([pc('first', max - 1)]);
    const save = port.save;
    port.save = async value => {
      if (value.receipts.install?.state === 'failed') throw Error('receipt-save-failed');
      await save(value);
    };
    await assert.rejects(retryOfficeRollout('office', port), /receipt-save-failed/);
    assert.equal(get()[0]?.state, 'failed');
    port.save = save;
    put([pc('second', 0)]);
    port.resume = async (_handle, _stages, receipt) => {
      await receipt('doctor', { state: 'complete' });
      await receipt('doctor', { state: 'failed', reason: 'second-failure' });
    };
    // This PC has no doctor stage only if it was already completed; invalid receipts remain errors.
    const rows = get();
    rows[0]!.receipts.doctor = { state: 'complete' };
    put(rows);
    await assert.rejects(retryOfficeRollout('office', port), /unexpected stage receipt/);
    return { ok: true };
  },
}];
