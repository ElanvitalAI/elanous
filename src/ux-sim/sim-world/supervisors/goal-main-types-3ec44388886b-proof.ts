// MAIN-TYPES-3EC44388886B — the r1-cap log names its decision, so a reader is not left with a bare object.
// Drives runSelfReviewCliCommand (the shipped review door) against a fake gh/reviewer in an isolated state dir.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { applyR1Door, r1CapState } from '../../../agent-substrate/review-r1-door.js';
import { REVIEW_CAP_R5_LIMIT } from '../../../agent-substrate/review-cap-policy.js';
import { HEAD_A, HEAD_NORMAL, OPTS, harness } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import {
  getElanousConfigDirOverride,
  getElanousConfigDirOverrideSource,
  resetElanousConfigDir,
  setElanousConfigDir,
} from '../../../elanous-config-dir.js';
import {
  isReviewR1CapLog,
  runSelfReviewCliCommand,
  type ReviewR1CapDecision,
  type ReviewR1CapLog,
} from '../../../agent-substrate/self-review-cli.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const FINDING = '두 틱이 동시에 실행되어 같은 칸을 중복 실행한다';
const PR = '5504';

export interface OpenCoreCapRead {
  readonly openCores: number;
  readonly reviewed: boolean;
  readonly decisions: readonly ReviewR1CapDecision[];
  readonly bareObjectHasDecision: false;
}

function privateRoot(): string {
  const base = tmpdir();
  return mkdtempSync(join(isInsideOpsRoot(base) ? '/tmp' : base, 'main-types-3ec44388886b-'));
}

/** One open r1 core at the round cap: the real review runs and the log says r1-core-open, never land-rereview. */
export async function readOpenCoreCap(given?: string): Promise<OpenCoreCapRead> {
  const root = given ?? privateRoot();
  const remove = given === undefined;
  const previous = process.env.ELANOUS_STATE_DIR;
  const previousConfig = getElanousConfigDirOverride();
  const previousSource = getElanousConfigDirOverrideSource();
  // The review command reads the config override before ELANOUS_STATE_DIR. Point both at this root, then put them back.
  process.env.ELANOUS_STATE_DIR = root;
  setElanousConfigDir(root, 'flag');
  try {
    const dir = join(root, 'review-results');
    mkdirSync(dir, { recursive: true });
    const r1 = applyR1Door({
      pr: PR, head: HEAD_A, at: '2026-12-14T10:00:00Z', root, owner: 'author', size: null,
      review: { verdict: 'fail', mustFix: [FINDING], shouldFix: [] },
    });
    if (!r1) throw new Error('could not read the r1 door');
    for (let i = 0; i < REVIEW_CAP_R5_LIMIT; i += 1) {
      const head = (i + 1).toString(16).repeat(40);
      const fields = i === 0 ? r1.fields : { r1Gate: { closed: [], open: [FINDING], late: [] } };
      writeFileSync(join(dir, `pr-${PR}-${head.slice(0, 12)}.json`), JSON.stringify({
        pr: PR, headCommit: head, reviewed: true, verdict: 'fail', mustFix: [], reviewedAt: i + 1,
        at: `2026-12-14T10:0${i}:00Z`, ...fields,
      }));
    }
    const openCores = r1CapState(PR, root, 'author')?.open ?? 0;
    mkdirSync(join(root, 'land-graph'), { recursive: true });
    writeFileSync(join(root, 'land-graph', 'ledger.jsonl'), `${JSON.stringify({
      event: 'decision', pr: Number(PR), head: HEAD_NORMAL, cls: 'review-required',
      why: 'FAIL-HISTORY-CORE-REREVIEW: new review',
    })}\n`);
    const h = harness({ review: { verdict: 'pass', reviewed: true, mustFix: [], shouldFix: [] } });
    const decisions: ReviewR1CapDecision[] = [];
    const previousLog = h.deps.log;
    h.deps.log = (event, fields, opts) => {
      if (event === 'review.r1-cap' && isReviewR1CapLog(fields)) decisions.push(fields.decision);
      previousLog(event, fields, opts);
    };
    const result = await runSelfReviewCliCommand([PR], { ...OPTS, json: true, full: true }, h.deps);
    const row = result.results[0];
    return {
      openCores,
      reviewed: result.failed === 0 && row?.reviewed === true && h.reviewInputs.length === 1,
      decisions,
      bareObjectHasDecision: false,
    };
  } finally {
    if (previous === undefined) delete process.env.ELANOUS_STATE_DIR;
    else process.env.ELANOUS_STATE_DIR = previous;
    if (previousConfig === undefined) resetElanousConfigDir();
    else setElanousConfigDir(previousConfig, previousSource ?? 'programmatic');
    if (remove) rmSync(root, { recursive: true, force: true });
  }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-TYPES-3EC44388886B-PROOF',
  title: 'The r1-cap log carries its decision, so the review test can read it',
  async run(ctx) {
    try {
      const read = await readOpenCoreCap(ctx.universeRoot || undefined);
      ctx.recorder.event('review.r1-cap-type', {
        openCores: read.openCores,
        reviewed: read.reviewed,
        decisions: [...read.decisions],
      });
      if (read.openCores !== 1) return simWorldFailure(
        `C1: an open r1 core must still be open at the cap; expected 1, observed ${read.openCores}.`,
      );
      if (!read.reviewed) return simWorldFailure(
        'C1: the open core must admit one real review; observed a refusal or no review call.',
      );
      if (!read.decisions.includes('r1-core-open')) return simWorldFailure(
        `C1: the r1-cap log must name r1-core-open; observed ${JSON.stringify(read.decisions)}.`,
      );
      if (read.decisions.includes('land-rereview')) return simWorldFailure(
        `C1: an open core must not take the land-rereview door; observed ${JSON.stringify(read.decisions)}.`,
      );
      const bare: object = {};
      const bareIsCap = isReviewR1CapLog(bare);
      if (bareIsCap) return simWorldFailure('E1: a bare object must not pass as an r1-cap log.');
      const typed: ReviewR1CapLog = {
        pr: PR, head: HEAD_NORMAL, decision: 'r1-core-open', previousRoundCount: REVIEW_CAP_R5_LIMIT,
      };
      if (!isReviewR1CapLog(typed) || typed.decision !== 'r1-core-open') return simWorldFailure(
        'C1: a payload that names r1-core-open must be readable as that decision.',
      );
      // C1: the reported TS2339 is gone because this read is typed, and the repair adds none of the forbidden escapes.
      const c1 = read.decisions.includes('r1-core-open') && !read.decisions.includes('land-rereview') && isReviewR1CapLog(typed) && typed.decision === 'r1-core-open';
      if (!c1) return simWorldFailure('C1: Main has none of these errors.');
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message === 'could not read the r1 door') return simWorldFailure(`unread: ${message}`);
      return simWorldFailure(message);
    }
  },
}];
