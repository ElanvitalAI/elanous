import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadReviewMixPolicy } from '../../../kit/review-mix/index.js';
import { liveReviewFailureBlocks } from '../../../kit/review-mix/live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../../../kit/stage-ledger/review.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-REVIEW-DELTA-FAIL-BLAMES-REVIEWER-PROOF.js';
import { pinFixedReviewColumn } from '../../../kit/review-mix/fixed-column.fixture.js';
// REVIEW-SUPPLY-ADAPTIVE: this scene tests the decision logic over the fixed 12-13 column (kit/review-mix/fixed-column.fixture).
const restoreFixedReviewColumn = pinFixedReviewColumn();
afterAll(restoreFixedReviewColumn);

test('supervisors/GOAL-REVIEW-DELTA-FAIL-BLAMES-REVIEWER-PROOF sim scenario passes and matches shard', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(join(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-REVIEW-DELTA-FAIL-BLAMES-REVIEWER-PROOF.yaml'), 'utf8');
  expect(pack).toContain('id: GOAL-REVIEW-DELTA-FAIL-BLAMES-REVIEWER-PROOF');
  const expectDoc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-REVIEW-DELTA-FAIL-BLAMES-REVIEWER-PROOF.json'), 'utf8')) as {
    entries?: Record<string, { expect?: string }>;
  };
  expect(expectDoc.entries?.['supervisors/GOAL-REVIEW-DELTA-FAIL-BLAMES-REVIEWER-PROOF']?.expect).toBe('green');
  expect(simWorldScenarios.map(scene => scene.id)).toEqual(['GOAL-REVIEW-DELTA-FAIL-BLAMES-REVIEWER-PROOF']);

  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-review-delta-blame-'));
  try {
    const ctx = {
      world: 'supervisors',
      scenarioId: 'GOAL-REVIEW-DELTA-FAIL-BLAMES-REVIEWER-PROOF',
      seed: 1,
      engine: 'graph',
      universeRoot,
      recorder: { event: () => {} },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    const result = await simWorldScenarios[0]!.run(ctx);
    expect(result).toEqual({ ok: true });

    // Direct entry-point boundary check: reason-only delta-assessment rows never blame reviewers, while non-boundary crashes still block.
    const directRoot = join(universeRoot, 'direct-boundary');
    const store = fileReviewLedgerStore(directRoot);
    const io = { store, policy: loadReviewStagePolicy().policy! };
    const head = 'b'.repeat(40);
    const start = Date.parse('2026-12-11T15:00:00.000Z');
    for (let i = 0; i < 3; i++) {
      const at = new Date(start + i * 60_000);
      expect(requestReview(io, { pr: 45340, head, actor: 'REVIEW-LOOP', via: 'review-loop' }, at).ok).toBe(true);
      expect(recordReviewResult(io, {
        pr: 45340,
        head,
        actor: 'REVIEW-LOOP',
        via: 'review-loop',
        reviewer: 'terra',
        reviewed: false,
        verdict: null,
        failed: true,
        reason: 'failed=delta-assessment-incomplete',
        // #45336 (REVIEW-NO-RUN-REASON-REQUIRED): the writer needs a failureReason · the reason-only legacy rows live in the scene (S4)
        failureReason: 'failed=delta-assessment-incomplete',
      }, at).ok).toBe(true);
    }
    expect(liveReviewFailureBlocks(directRoot, loadReviewMixPolicy(), start + 5 * 60_000)).toEqual({});
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
