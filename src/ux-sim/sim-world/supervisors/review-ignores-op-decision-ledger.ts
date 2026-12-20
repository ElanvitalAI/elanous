import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { harness, OPTS, HEAD_A } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { buildReviewPrompt } from '../../../agent-substrate/pr-reviewer.js';
import { appendRoundsLedger, loadReviewRoundsPolicy } from '../../../kit/review-rounds/index.js';
import { loadReviewHoldPolicy, writeReviewWaiver } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

export async function runDecisionScene(): Promise<SimWorldScenarioOutcome> {
  const root = mkdtempSync(join(tmpdir(), 'decision-scene-'));
  const old = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const pr = 48459;
    const reason = 'accepted without execution: physical runner receipt';
    appendRoundsLedger(root, loadReviewRoundsPolicy(), { kind: 'review-direction', pr, at: '2027-01-01T00:00:00Z', by: 'OP', choice: 'continue', reason });
    writeReviewWaiver(root, loadReviewHoldPolicy(), { pr, head: HEAD_A, by: 'OP', reason: 'physical runner receipt waived' });
    const h = harness();
    let prompt = '';
    h.deps.reviewPullRequest = async (input) => {
      prompt = buildReviewPrompt(input);
      // Deterministic reviewer: only re-raises this finding when the actual prompt lacks the decision.
      return { reviewed: true, verdict: prompt.includes(reason) && prompt.includes('physical runner receipt waived') ? 'pass' : 'fail', mustFix: prompt.includes(reason) && prompt.includes('physical runner receipt waived') ? [] : ['physical runner receipt required'], shouldFix: [] };
    };
    const out = await runSelfReviewCliCommand([String(pr)], { ...OPTS, json: true }, h.deps);
    const result = out.results[0] as { mustFix?: string[]; reviewed?: boolean };
    if (!prompt.includes(reason) || !prompt.includes('physical runner receipt waived') || !prompt.includes(HEAD_A) || !result.reviewed || result.mustFix?.length !== 0)
      return { ok: false, reason: 'decision not delivered or decided finding re-raised', diff: JSON.stringify({ promptHasDirection: prompt.includes(reason), promptHasWaiver: prompt.includes('physical runner receipt waived'), result }) };
    return { ok: true };
  } finally {
    if (old === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = old;
    rmSync(root, { recursive: true, force: true });
  }
}
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GOAL-REVIEW-IGNORES-OP-DECISION-LEDGER-PROOF', title: 'OP decisions reach the later-head reviewer', run: runDecisionScene }];
