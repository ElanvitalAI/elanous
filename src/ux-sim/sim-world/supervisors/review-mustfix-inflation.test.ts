// REVIEW-MUSTFIX-INFLATION — the sim scene is the proof (GOAL-REVIEW-MUSTFIX-INFLATION-PROOF) · plus the before/after sizes.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { REVIEW_INTER_ROUND_POLICY_FILE, loadInterRoundPolicy, parseInterRoundPolicy } from '../../../kit/review-loop/inter-round.js';
import { replaySameFindings, simWorldScenarios } from './review-mustfix-inflation.js';

test('GOAL-REVIEW-MUSTFIX-INFLATION-PROOF is green', async () => {
  expect(await simWorldScenarios[0]!.run({} as never)).toEqual({ ok: true });
});

test('same 3 findings over 3 delta rounds: old door (main nested-prior unwrap only) 3 → 6 → 6 → 6 · new door stays 3', () => {
  const old = () => parseInterRoundPolicy(readFileSync(REVIEW_INTER_ROUND_POLICY_FILE, 'utf8').replace(/^delta_prior:\n(?:[ \t]+.*\n)+/mu, ''));
  expect(replaySameFindings(3, old)).toEqual([3, 6, 6, 6]);
  expect(replaySameFindings(3, () => loadInterRoundPolicy())).toEqual([3, 3, 3, 3]);
});
