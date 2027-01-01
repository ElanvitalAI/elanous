// LAND-REVIEW-FIRST-PATHS (0.4.25). The hand landing line sends money, update, input, model routing and cleanup paths to review before
// landing; the train did not, because the absence window lets an unreviewed PR land. The scene asks the real admission both landing
// writers use, over the shipped policy, inside that window.
import { SCENE_ABSENCE_WINDOW } from '../scene-absence-window.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { LAND_REVIEW_HOLD_POLICY_FILE, loadReviewHoldPolicy, reviewAdmission, type ReviewHoldFacts, type ReviewRecord } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

const HEAD = '16d671a3731c934cf6d8b5590e1419c6662a87fc';
const REPO = resolve(import.meta.dir, '../../../..');
/** One product file for each class of the hand line's list. */
const FIRST = ['src/kit/approvals/card.ts', 'src/kit/security-scan/index.ts', 'src/kit/spot-fleet/index.ts', 'src/res-graphs/spot-workers.ts',
  'src/desktop/updater/feed.ts', 'src/skydive/act.ts', 'scripts/ratchets/run.ts', 'src/kit/gc/index.ts', 'src/llm/route.ts', 'src/git-fs/index.ts', 'package.json'];
const FREE = [['apps/desktop/src/first-run-hub.ts'], ['apps/desktop/package.json'], ['src/res-graphs/spot-workers.test.ts'], ['src/ux-sim/sim-world/res/spot.ts'], ['docs/manual/update.md']];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LAND-REVIEW-FIRST-PATHS',
  title: 'A PR on a review-first path waits for a clearing review even inside the absence window',
  async run(ctx) {
    const policy = { ...loadReviewHoldPolicy(LAND_REVIEW_HOLD_POLICY_FILE), absenceDelegation: SCENE_ABSENCE_WINDOW }, now = Date.parse(policy.absenceDelegation!.grantedAt) + 3_600_000;
    const ask = (files: string[], reviews: ReviewRecord[] = []) => {
      const facts: ReviewHoldFacts = { pr: 1, head: HEAD, title: 'sim', labels: [], files, landHold: null, pregateSecurity: { status: 'LIGHT_PASS_NOT_FULL_GATE', candidates: 0 },
        postLand: true, reviews, waivers: [], carries: () => ({ same: false, unmeasured: false, reason: 'PR-own diff changed' }), now };
      const a = reviewAdmission(facts, policy);
      return a.admit ? `admit:${a.via}` : a.cls;
    };
    const pass: ReviewRecord = { head: HEAD, verdict: 'pass', reviewer: 'sim', at: new Date(now).toISOString(), security: 0, must: 0 };
    const dir = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), 'review-first-'));
    let missing = 'loaded';
    try {
      const file = join(dir, 'land-review-hold.yaml');
      writeFileSync(file, readFileSync(LAND_REVIEW_HOLD_POLICY_FILE, 'utf8').replace('  review_first:\n', '  review_first_gone:\n')
        .replace('delegation_policy: graphs/policies/review-waiver-delegation.yaml', `delegation_policy: ${join(REPO, 'graphs/policies/review-waiver-delegation.yaml')}`));
      try { loadReviewHoldPolicy(file); } catch (e) { missing = String(e).includes('review_first missing') ? 'refused' : String(e); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
    const observed = {
      admittedUnreviewed: FIRST.filter(f => ask([f]) !== 'review-required'),
      reviewed: FIRST.filter(f => ask([f], [pass]) !== 'admit:clear'),
      heldForNothing: FREE.filter(files => ask(files) === 'review-required'),
      unknownFiles: ask([]), missing,
    };
    ctx.recorder.event('review.first-paths', { observed });
    const want = { admittedUnreviewed: [], reviewed: [], heldForNothing: [], unknownFiles: 'review-required', missing: 'refused' };
    return JSON.stringify(observed) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'observed ≠ expected', diff: JSON.stringify({ observed, want }) };
  },
}];
