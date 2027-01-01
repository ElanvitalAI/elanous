// REVIEW-ONE-READER-PR-LAND — `pr land`'s review evidence step follows the train's review reader: the shipped review-gate read
// (src/land-graph/review-gate-live.ts) over the real land-review-hold policy and the pure `reviewAdmission` decides; the evidence
// step (src/cli/pr-land-overlap-evidence.ts) passes when the reader admits and keeps its contract refusal when it refuses.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyAllSameHeadReviews } from '../../../cli/pr-land-overlap-evidence.js';
import type { PrInfo, Receipt } from '../../../land-graph/land-graph.js';
import { readReviewGate, trainReviewAdmissionPort } from '../../../land-graph/review-gate-live.js';
import { loadReviewHoldPolicy, reviewAdmission, type LiveReviewHold, type ReviewRecord } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario } from '../types.js';

const PR = 46280;
const HEAD = '6817f93108aa6e012c8d0d5a73747d4c2168b6fd';
const MOVED = 'b7be323835f2b7be323835f2b7be323835f2b7be';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PR-LAND-REVIEW-ONE-READER',
  title: 'pr land review evidence passes when the train review reader admits and refuses when it refuses',
  async run(ctx) {
    // Devices: a fresh universe dir (review-results files on disk) and fake land deps — no repo, no gh, no host state root.
    const policy = loadReviewHoldPolicy();
    const stateRoot = join(ctx.universeRoot, 'state');
    const reviewDir = join(stateRoot, 'review-results');
    mkdirSync(reviewDir, { recursive: true });
    const pr = (head: string): PrInfo => ({ number: PR, head, base: 'main', draft: false, state: 'OPEN', title: '[OP] sim one reader', author: 'OP', files: ['src/cli/pr-cli.ts'], labels: [] });
    const at = '2026-12-14T10:00:00.000Z';
    const hold = (reviews: readonly ReviewRecord[]) => (): LiveReviewHold => ({
      awaitsSecondReading: () => false,
      admission: (p, _dir, landHold) => reviewAdmission({
        pr: p.number, head: p.head, title: p.title, labels: p.labels ?? [], files: p.files, landHold,
        pregateSecurity: { status: 'CLEAN', candidates: 0 }, postLand: true, reviews, waivers: [],
        carries: () => ({ same: false, unmeasured: true, reason: 'sim: no carry' }),
      }, policy),
      fp: () => 'sim',
    });
    const step = async (name: string, file: Record<string, unknown>, reviews: readonly ReviewRecord[], trainHead = HEAD) => {
      const path = join(reviewDir, `OP-${PR}-${HEAD.slice(0, 12)}.json`);
      writeFileSync(path, `${JSON.stringify({ pr: PR, headCommit: HEAD, reviewed: true, ...file })}\n`);
      const read = await readReviewGate({
        stateRoot, prNow: async (n) => (n === PR ? pr(trainHead) : null),
        receipt: (n, head) => ({ dir: join(stateRoot, 'receipt'), head, host: 'sim', focused: [], rawDir: '' }) satisfies Receipt,
      }, PR, hold(reviews));
      const train = read?.admission() ?? null;
      const verdict = verifyAllSameHeadReviews({
        pr: PR, expectedHead: HEAD, reviewResultsDir: reviewDir, listDir: (dir) => readdirSync(dir),
        readFile: (p) => readFileSync(p, 'utf8'), trainReviewAdmission: trainReviewAdmissionPort(read),
      });
      return { name, train: train ? { admit: train.admit, why: train.why, ...('via' in train ? { via: train.via } : { cls: train.cls }) } : null, verdict };
    };
    const rows = [
      // #46280 shape: PASS with one must-fix · 0 security-4 → the train admits (policy clear_verdicts).
      await step('pass-must1-admit', { verdict: 'pass', mustFix: ['core: tighten the guard'] },
        [{ head: HEAD, verdict: 'pass', reviewer: 'terra', at, security: 0, must: 1 }]),
      // FAIL with a counted 0 security-4 → non-blocking (fail_blocks_security_only) → admitted.
      await step('fail-sec0-admit', { verdict: 'fail', mustFix: ['edge: rename'], securityFindings: [] },
        [{ head: HEAD, verdict: 'fail', reviewer: 'terra', at, security: 0, must: 1 }]),
      // FAIL with an open core finding → the train refuses → the evidence step keeps `review-verdict-fail`.
      await step('fail-open-core-refuse', { verdict: 'fail', mustFix: ['core: race on the ledger'] },
        [{ head: HEAD, verdict: 'fail', reviewer: 'terra', at, security: 0, must: 1, settled: false,
          proof: { findings: [{ text: 'core: race on the ledger', class: 'core' }] } }]),
      // The PR moved past the pinned head → the reader is unmeasured for this head → fail closed.
      await step('moved-head-unmeasured', { verdict: 'pass', mustFix: ['core: tighten the guard'] },
        [{ head: MOVED, verdict: 'pass', reviewer: 'terra', at, security: 0, must: 1 }], MOVED),
    ];
    ctx.recorder.event('pr-land.review-one-reader', { rows });
    const [a, b, c, d] = rows;
    // The evidence step carries the reader's own answer (via · why) — never a second rule of its own.
    const ok = a!.train?.admit === true && a!.verdict.ok && a!.verdict.reviewAdmission?.via === ('via' in a!.train ? a!.train.via : undefined) && a!.verdict.reviewAdmission?.why === a!.train.why
      && b!.train?.admit === true && b!.verdict.ok && !!b!.verdict.reviewAdmission
      && c!.train?.admit === false && !c!.verdict.ok && c!.verdict.reason === 'review-verdict-fail'
      && d!.train?.admit === true && !d!.verdict.ok && d!.verdict.reason === 'review-must-fix-1';
    return ok ? { ok: true } : { ok: false, reason: 'pr-land-review-reader-mismatch', diff: JSON.stringify(rows) };
  },
}];
