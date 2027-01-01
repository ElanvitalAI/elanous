import { SCENE_ABSENCE_WINDOW } from '../scene-absence-window.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { applyR1Door, r1CapState } from '../../../agent-substrate/review-r1-door.js';
import { REVIEW_CAP_R5_LIMIT } from '../../../agent-substrate/review-cap-policy.js';
import { runSelfReviewCliCommand, type SelfReviewCliDeps } from '../../../agent-substrate/self-review-cli.js';
import { createLiveReviewHold, FAIL_HISTORY_REREVIEW_CODE, loadReviewHoldPolicy } from '../../../land-graph/review-hold.js';
import { redecideSinglePr } from '../../../land-graph/incremental-decide.js';
import { tierModel } from '../../../llm/model-defaults.js';
import { writePregateReceipt } from '../../../kit/receipt/index.js';

const pr = 5502;
const base = 'aaaabbbbccccddddeeeeffff0000111122223333';
const finding = '두 틱이 동시에 실행되어 같은 칸을 중복 실행한다';

function assertObserved(condition: unknown, expected: string, observed: unknown): asserts condition {
  if (!condition) throw new Error(`${expected}; observed ${JSON.stringify(observed)}.`);
}

/** Only GitHub and the remote reviewer are simulated; both doors and their shared ledger are real. */
export async function measureReviewDoors(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'sim-review-cap-land-'));
  const oldRoot = process.env.ELANOUS_STATE_DIR, oldSource = process.env.ELANOUS_STATE_DIR_SOURCE;
  process.env.ELANOUS_STATE_DIR = root;
  process.env.ELANOUS_STATE_DIR_SOURCE = 'explicit';
  try {
    const repo = join(root, 'repo'); mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env,
      GIT_AUTHOR_NAME: 'sim', GIT_AUTHOR_EMAIL: 'sim@example.invalid', GIT_COMMITTER_NAME: 'sim', GIT_COMMITTER_EMAIL: 'sim@example.invalid' } }).trim();
    git('init', '-q');
    mkdirSync(join(repo, 'src/agent-mission'), { recursive: true });
    writeFileSync(join(repo, 'src/agent-mission/review-loop.ts'), 'export const x = 1;\n');
    git('add', '.'); git('commit', '-qm', 'core change');
    const roundFiveHead = git('rev-parse', 'HEAD');
    const dir = join(root, 'review-results'); mkdirSync(dir, { recursive: true });
    const heads: string[] = [];
    for (let i = 0; i < REVIEW_CAP_R5_LIMIT; i++) {
      const h = i === REVIEW_CAP_R5_LIMIT - 1 ? roundFiveHead : (i + 1).toString(16).repeat(40); heads.push(h);
      const at = `2026-12-14T10:0${i}:00Z`;
      const door = applyR1Door({ pr: String(pr), head: h, at, root, owner: 'author', size: null,
        review: { verdict: i === REVIEW_CAP_R5_LIMIT - 1 ? 'pass' : 'fail', mustFix: i === REVIEW_CAP_R5_LIMIT - 1 ? [] : [finding], shouldFix: [] } });
      assertObserved(door, 'An r1 door result is expected', door);
      assertObserved(door.mode === (i === 0 ? 'r1' : 'gate'), `Round ${i + 1} must use ${i === 0 ? 'r1' : 'gate'}`, door.mode);
      writeFileSync(join(dir, `pr-${pr}-${h.slice(0, 12)}.json`), JSON.stringify({ pr: String(pr), headCommit: h, reviewed: true,
        ...door.review, securityFindings: [], model: 'sim-reviewer', at, ...door.fields }));
      const state = r1CapState(String(pr), root, 'author');
      const expectedOpen = i === REVIEW_CAP_R5_LIMIT - 1 ? 0 : 1;
      if (state?.r1Head !== heads[0] || state.open !== expectedOpen) throw new Error(
        `U1: round ${i + 1} expected r1 head ${heads[0]} and ${expectedOpen} open cores, observed head ${state?.r1Head ?? 'missing'} and ${state?.open ?? 'missing'} open cores.\n${JSON.stringify(state)}`,
      );
    }
    writeFileSync(join(repo, 'src/agent-mission/review-loop.test.ts'), 'test("review", () => {});\n');
    git('add', '.'); git('commit', '-qm', 'test-only change');
    const head = git('rev-parse', 'HEAD');
    const changed = git('diff', '--name-only', roundFiveHead, head).split('\n');
    assertObserved(changed.length === 1 && changed[0] === 'src/agent-mission/review-loop.test.ts',
      'U1: the post-cap head must change only the test file', changed);
    const policy = { ...loadReviewHoldPolicy(), absenceDelegation: SCENE_ABSENCE_WINDOW };
    const now = new Date(Date.parse(policy.absenceDelegation!.grantedAt) + 3600000);
    const live = createLiveReviewHold({ stateRoot: root, configRoot: root, accept: () => true,
      carries: () => ({ same: false, unmeasured: false, reason: 'PR own diff changed' }),
      repairPushMark: () => false, postLand: () => true, nowIso: () => now.toISOString() });
    const files = ['src/agent-mission/review-loop.ts'];
    const info = { number: pr, head, base: 'main', draft: false, state: 'OPEN' as const, title: 'fix after r1', author: 'author', files, headRef: 'feature/review' };
    const receipt = { dir: join(root, 'pregate'), head, host: 'sim', focused: ['src/agent-mission/review-loop.test.ts'], rawDir: '', focusedExit: 0, grade: 'L2' as const };
    writePregateReceipt(receipt.dir, {
      pr, head, host: 'sim', mode: 'light', mergedOk: true, status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2',
      focused: receipt.focused, steps: [{ name: 'focused', exit: 0 }], security: { status: 'CLEAN', candidates: [] },
    }, { pr, head, host: 'sim', mode: 'light', status: 'LIGHT_PASS_NOT_FULL_GATE', grade: 'L2', stages: ['focused:0'] });
    const land = () => redecideSinglePr({ stateRoot: root, mode: 'live', receipt: () => receipt,
      olderReceiptHead: () => null, focused: () => ({ pass: 1, fail: 0 }), security: () => [],
      reviewHold: (p, r) => live.admission(p, r?.dir ?? null, null) }, info, { trigger: 'sim-head', now });
    const ticks = Array.from({ length: 5 }, () => land());
    assertObserved(ticks.every(tick => tick.cls === 'review-required' && tick.why.includes(FAIL_HISTORY_REREVIEW_CODE)),
      'E1: five live land ticks without a clearing review must remain review-required for fail history', ticks);
    const before = ticks[0]!;
    assertObserved(before.cls === 'review-required' && before.why.includes(FAIL_HISTORY_REREVIEW_CODE),
      'C1: live land must require the fail-history review of the new head', before);
    const ledger = readFileSync(join(root, 'land-graph', 'ledger.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s));
    const row = ledger.at(-1);
    assertObserved(row?.mode === 'live' && row.event === 'decision' && row.pr === pr && row.head === head && row.cls === 'review-required' && row.why.includes(FAIL_HISTORY_REREVIEW_CODE),
      'U1: the live land entry point must write its fail-history decision for this head', row);
    let calls = 0;
    const errors: string[] = [];
    const deps: SelfReviewCliDeps = {
      gh: args => {
        if (args[1] === 'diff' || (args[0] === 'api' && (args[1] ?? '').includes('/compare/'))) return { status: 0, stdout: 'diff --git a/src/agent-mission/review-loop.ts b/src/agent-mission/review-loop.ts\n+changed\n', stderr: '' };
        const fields = (args[args.indexOf('--json') + 1] ?? '').split(',');
        const full: Record<string, unknown> = { title: info.title, body: '', isCrossRepository: false, headRefOid: head, headRefName: info.headRef, baseRefName: 'main', baseRefOid: base,
          headRepositoryOwner: { login: 'joosung80' }, headRepository: { name: 'elanous-agent' }, url: `https://github.com/joosung80/elanous-agent/pull/${pr}` };
        return { status: 0, stdout: JSON.stringify(Object.fromEntries(fields.filter(f => f in full).map(f => [f, full[f]]))), stderr: '' };
      },
      reviewPullRequest: async (_input, llm) => { calls++; await llm('review'); return { verdict: 'pass', mustFix: [], shouldFix: [], reviewed: true }; },
      renderReview: () => 'reviewed', makeApiLlm: (model, o) => async () => { o?.onResolved?.('sim-api', model); return 'review'; },
      defaultAcpReviewer: () => ({ backend: 'codex' }), makeAcpLlm: o => async () => { o.onResolved?.('acp:codex', o.model); return 'review'; },
      registerSink: async () => {}, log: () => {}, info: () => {}, error: text => errors.push(text), print: () => {}, now: () => Date.now(),
      envModel: () => tierModel('best', 'openai-codex'), lookupPrGoalAcceptance: () => ({ goalLoaded: false, acceptanceChars: 0 }),
    };
    const review = () => runSelfReviewCliCommand([String(pr)], { intent: 'check fix', reviewerMix: null, json: true, full: true }, deps);
    const answer = await review();
    // If the cap blocks the first attempt, keep ticking the real two-door path: an
    // immediate refusal alone does not demonstrate that the deadlock persists.
    if (answer.failed !== 0 || answer.results[0]?.reviewed !== true) {
      const attempts = [{ land: before, review: answer }];
      for (let i = 1; i < 5; i++) attempts.push({ land: land(), review: await review() });
      const admitted = attempts.filter(a => a.review.failed === 0 && a.review.results[0]?.reviewed === true).length;
      if (admitted === 0) throw new Error(`E1: expected at least one of five live ticks to admit the land-required review, observed ${admitted} admitted.\n${JSON.stringify(attempts)}`);
    }
    assertObserved(answer.failed === 0 && answer.results[0]?.reviewed === true && answer.results[0]?.headCommit === head && calls === 1,
      'C1: the review CLI must admit exactly one review of the land-required head over the closed-r1 cap', { answer, calls, errors });
  } finally {
    if (oldRoot === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = oldRoot;
    if (oldSource === undefined) delete process.env.ELANOUS_STATE_DIR_SOURCE; else process.env.ELANOUS_STATE_DIR_SOURCE = oldSource;
    rmSync(root, { recursive: true, force: true });
  }
}
