import { spawnSync } from 'node:child_process';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts } from '../../../land-graph/review-hold.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-53702-PROOF',
  title: 'Windows Korean IME regression runs with an isolated universe',
  async run(ctx) {
    const result = spawnSync(process.execPath, ['test', 'src/ux-sim/sim-world/desktop/win-korean-ime-input.sim.test.ts'], {
      encoding: 'utf8', env: { ...process.env, TMPDIR: ctx.universeRoot, FORCE_COLOR: '0' },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    ctx.recorder.event('ime.regression', { status: result.status, output });
    if (result.error || result.status !== 0 || !/\b7 pass\b/.test(output) || !/\b0 fail\b/.test(output)
      || !output.includes('(pass) GOAL-RTCU-WIN-KOREAN-IME-INPUT-PROOF'))
      return simWorldFailure('Windows Korean IME regression did not pass all seven tests', output);
    const head = '2222222222222222222222222222222222222222';
    const facts: ReviewHoldFacts = {
      pr: 53702, head, title: 'Repair Windows Korean IME', labels: [], landHold: null,
      now: Date.parse('2026-12-26T02:00:00Z'), files: ['apps/desktop/src/windows-text-input.ts'], waivers: [],
      pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 },
      reviews: [{ head, verdict: 'pass', reviewer: 'sim-reviewer', at: '2026-12-26T01:00:00Z' }],
      carries: () => ({ same: false, unmeasured: false, reason: 'different patch' }),
    };
    const admission = reviewAdmission(facts, loadReviewHoldPolicy());
    ctx.recorder.event('ime.review', { admission });
    if (!admission.admit || admission.via !== 'clear')
      return simWorldFailure('passing review on repaired head was not admitted', JSON.stringify(admission));
    return { ok: true };
  },
}];
