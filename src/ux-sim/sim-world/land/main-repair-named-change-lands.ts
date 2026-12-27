import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { namedChangeReviewClear, redTestRefusal } from '../../../kit/gate-desk/main-repair-proof.js';
import { gitAt } from '../../../git-fs/smart-run.js';
import { validCheapReceipt } from '../../../kit/gate-desk/cheap-check.js';
import { liveDeskStore } from '../../../kit/gate-desk/live.js';
import { resourceFacts } from '../../../kit/resource-facts/index.js';
import { defaultLandDeps } from '../../../cli/land-graph-cli.js';
import { resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import historical from './fixtures/main-repair-2026-12-25.json';
import type { ReviewRecord } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';
import { BODY, world } from './main-repair-named-fixture.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'MAIN-REPAIR-NAMED-CHANGE-LANDS', title: 'A named behaviour change is settled by the review of this head',
  async run(ctx) {
    const w = world(join(ctx.universeRoot, 'land'));
    const clear: ReviewRecord = { head: w.head, verdict: 'pass', reviewer: 'sim', at: '2026-12-25T00:00:00Z', must: 0 };
    const core: ReviewRecord = { ...clear, verdict: 'fail', must: 1 };
    const noCheck = w.refuse(BODY, w.files, []);
    const missing = redTestRefusal(w.goal, ['scene:another/missing'], { number: 7, head: w.head, body: BODY }, w.files, [w.job], validCheapReceipt, gitAt(w.cwd));
    // Replay the recorded PR/head, task, changed-file and body-marker fields; no named change was recorded for these old heads.
    for (const r of historical.repairs) {
      const refusal = redTestRefusal({ id: r.id, kind: 'main-red', goal: r.task }, [`scene:supervisors/GOAL-${r.id}-PROOF`],
        { number: r.number, head: r.head, body: r.markers.join('\n') }, [r.file], [], validCheapReceipt, gitAt(w.cwd));
      if (r.markers.length || refusal?.kind !== 'test-changed') return { ok: false, reason: `historical repair #${r.number}`, diff: JSON.stringify(refusal) };
    }
    const root = join(ctx.universeRoot, 'gate'), state = join(root, 'state'), cfg = join(root, 'cfg'), ledger = join(state, 'loop-agents/fleet-conductor');
    mkdirSync(ledger, { recursive: true }); mkdirSync(join(cfg, 'review-results'), { recursive: true });
    writeFileSync(join(cfg, 'config.json'), JSON.stringify({ land: { graph: { repo: w.cwd } } }));
    writeFileSync(join(ledger, 'ledger.json'), JSON.stringify({ goals: { [w.goal.id]: { ...w.goal, pr: 7 } } }));
    liveDeskStore(state).write({ ...w.job, queuedAt: '2026-12-25T00:00:00Z' });
    const pr = { number: 7, head: w.head, base: 'main', state: 'OPEN' as const, draft: false, title: 'main repair', author: 'sim', files: w.files, body: BODY };
    setElanousConfigDir(cfg);
    let waiting: ReturnType<NonNullable<ReturnType<typeof defaultLandDeps>['reviewHold']>>, failed: typeof waiting, oldReview: typeof waiting, admitted: typeof waiting;
    try {
      const deps = defaultLandDeps({ stateRoot: state });
      waiting = deps.reviewHold!(pr, null);
      const reviewFile = join(cfg, 'review-results', `pr-7-${w.head.slice(0, 12)}.json`);
      const review = { pr: '7', headCommit: w.head, currentHeadCommit: w.head, stale: false, reviewed: true, model: resourceFacts().review.primary, reviewer: 'sim', at: clear.at, securityFindings: [] };
      writeFileSync(reviewFile, JSON.stringify({ ...review, verdict: 'fail', mustFix: ['expectation weakened'], shouldFix: [], findings: [{ text: 'expectation weakened', class: 'core' }] }));
      failed = deps.reviewHold!(pr, null);
      writeFileSync(reviewFile, JSON.stringify({ ...review, verdict: 'pass', mustFix: [], shouldFix: [] }));
      oldReview = deps.reviewHold!(pr, null);
      writeFileSync(reviewFile, JSON.stringify({ ...review, verdict: 'pass', mustFix: [], shouldFix: [], namedBehaviourChangedBy: BODY }));
      admitted = deps.reviewHold!(pr, null);
    } finally { resetElanousConfigDir(); }
    if (waiting?.admit !== false || failed?.admit !== false || oldReview?.admit !== false || admitted?.admit !== true) return { ok: false, reason: 'live landing review does not wait for a review of this named change', diff: JSON.stringify({ waiting, failed, oldReview, admitted }) };
    const ok = w.refuse() === null && noCheck?.kind === 'no-check' && missing?.kind === 'missing-scene' && !namedChangeReviewClear(w.head, []) && !namedChangeReviewClear(w.head, [{ ...clear, head: w.main }]) && !namedChangeReviewClear(w.head, [core]) && namedChangeReviewClear(w.head, [clear]);
    return ok ? { ok: true } : { ok: false, reason: 'named change or same-head review was decided wrongly', diff: JSON.stringify({ refusal: w.refuse(), empty: namedChangeReviewClear(w.head, []), clear: namedChangeReviewClear(w.head, [clear]) }) };
  } }];
