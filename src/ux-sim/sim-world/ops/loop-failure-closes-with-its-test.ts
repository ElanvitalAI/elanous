import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { closeFailure, failures, submitFailure } from '../../../kit/failure-inbox/index.js';
import { greenLoopReceipt } from './loop-green-fixture.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-FAILURE-CLOSES-WITH-ITS-TEST',
  title: 'A loop failure closes only with a later green receipt for that loop',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot, 'loop-close-'));
    try {
      const early = await greenLoopReceipt(root, 'fixture-loop', 'early');
      // Keep the synthetic failure strictly after the first real run, despite clock granularity.
      await new Promise(resolve => setTimeout(resolve, 10));
      const failure = await submitFailure('Synthetic loop tick failed', { kind: 'loop', ref: 'fixture-loop' }, root, Date.now());
      await new Promise(resolve => setTimeout(resolve, 10));
      const other = await greenLoopReceipt(root, 'other-loop', 'other');
      const good = await greenLoopReceipt(root, 'fixture-loop', 'repaired');
      const attempt = (path: string) => closeFailure(failure.id, `test green ${path}`, root, Date.now());
      await assert.rejects(attempt(join(root, 'missing.json')), /Unreadable test receipt/);
      await assert.rejects(attempt(other), /does not name failure loop/);
      await assert.rejects(attempt(early), /predates the last failure/);
      assert.notEqual(failures(root).find(r => r.id === failure.id)!.status, 'closed');
      // A repeated observation invalidates a previously green run too.
      await new Promise(resolve => setTimeout(resolve, 10));
      await submitFailure('Synthetic loop tick failed', { kind: 'loop', ref: 'fixture-loop' }, root, Date.now());
      await assert.rejects(attempt(good), /predates the last failure/);
      await new Promise(resolve => setTimeout(resolve, 10));
      const latest = await greenLoopReceipt(root, 'fixture-loop', 'repaired-again');
      await attempt(latest);
      const closed = failures(root).find(r => r.id === failure.id)!;
      assert.equal(closed.status, 'closed');
      assert.equal(closed.proof, `test green ${latest}`);
      ctx.recorder.event('loop-close.evidence', { missing: 'refused', other: 'refused', early: 'refused', good: closed.status });
      return { ok: true };
    } catch (error) {
      return simWorldFailure('loop-close', String(error));
    } finally { rmSync(root, { recursive: true, force: true }); }
  },
}];
