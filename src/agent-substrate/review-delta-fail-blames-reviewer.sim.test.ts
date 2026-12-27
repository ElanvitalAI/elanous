// REVIEW-DELTA-FAIL-BLAMES-REVIEWER (0.4.13 P0 · REVIEW-LOOP) — scenes from the 12-11 22:18 ⊕ 12-12 07:15 measurements:
//   one PR (#45483 head 95acf5f5) failed «delta-assessment-incomplete / -invalid · no-verdict-line» on every reviewer the placement
//   fell through to → each of them «3 failed runs in a row → out 60 min» (claude-acp · gemini-acp · grok · terra) → the whole mix
//   out for one PR's diff, and the skipped claude-acp read «not signed-in on mshq» (taken for a login fault).
// ① PR-side failures never enter the reviewer streak · the PR head carries the bound (pr_head_retry_max) instead
// ② a blocked reviewer's placement line names the block («failure-streak blocked until HH:MM · last reasons …»)
// ③ a real sign-in failure during a review → the brain door holds THAT host × provider · a success releases it
// Each scene also replays the old behaviour (no policy rule / no port) and shows it RED.
import { expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrainDoor } from '../kit/brain-door/live.js';
import type { BrainChoice } from '../kit/brain-door/door.js';
import { decideReviewer, loadReviewMixPolicy, type Reviewer, type ReviewSignals } from '../kit/review-mix/index.js';
import { livePrHeadRetrySpent, liveReviewFailureBlocks, prHeadRetrySpent } from '../kit/review-mix/live.js';
import { fileReviewLedgerStore, loadReviewStagePolicy, recordReviewResult, requestReview } from '../kit/stage-ledger/review.js';
import { loadReviewPlacementPolicy, placeSelfReview, REVIEW_AUTH_FAILURE_RE, type PlacementRunDeps } from './review-placement.js';
import { runSelfReviewCliCommand, selfReviewJsonLine } from './self-review-cli.js';
import { liveReviewIo } from '../kit/stage-ledger/review-live.js';
import { HEAD_NORMAL, OPTS, harness, isolateReviewState } from './self-review-cli-test-fixture.js';

const testState = isolateReviewState();

const PR = 45483; // 출처: 12-11 20:30–21:16Z review ledger — the one PR whose delta failures put the reviewers out
const OTHER_PR = 45527; // 출처: 12-11 22:18Z review ledger — the next PR, reviewed by terra while the others were out
const HEAD = '95acf5f5'.padEnd(40, '0'); // 출처: #45483 head 95acf5f5 (12-11 20:46Z) · padded to a full sha
const NEXT_HEAD = 'a'.repeat(40);
const START = Date.parse('2026-12-11T20:46:55.000Z'); // 출처: the first delta-assessment-incomplete on head 95acf5f5
const MIN = 60_000; // 출처: 내부 문서 `OP-PHASE` §5 (one minute in ms · unit)
const mix = loadReviewMixPolicy();
const placement = loadReviewPlacementPolicy();
const OK: ReviewSignals = { codexLevel: 'L0', grokUsable: true, weeklyUsableAt: () => true, geminiBlocked: null, claude: { account: 'default', home: null, looked: [], unmeasured: false } };
// 출처: the 12-11 rows on #45483 — the three PR-side reasons, as the review loop wrote them (`<state>: <cause>`) or bare
const PR_SIDE = ['delta-assessment-incomplete', 'failed: delta-assessment-invalid', 'no-verdict-line'] as const;

function ledger(root: string, rows: ReadonlyArray<{ pr: number; head: string; reviewer: Reviewer; at: number; failureReason: string }>): void {
  const io = { store: fileReviewLedgerStore(root), policy: loadReviewStagePolicy().policy! };
  for (const r of rows) {
    expect(requestReview(io, { pr: r.pr, head: r.head, actor: 'REVIEW-LOOP', via: 'review-loop' }, new Date(r.at)).ok).toBe(true);
    expect(recordReviewResult(io, { pr: r.pr, head: r.head, actor: 'REVIEW-LOOP', via: 'review-loop', reviewer: r.reviewer, reviewed: false,
      verdict: null, failed: true, failureReason: r.failureReason }, new Date(r.at)).ok).toBe(true);
  }
}

test('① one PR fails delta ×3 on each of three reviewers → 0 reviewers out · the other PR keeps its reviewer · that head is spent', () => {
  const root = mkdtempSync(join(tmpdir(), 'review-delta-scene-'));
  try {
    const reviewers: Reviewer[] = ['terra', 'claude-acp', 'gemini-acp'];
    ledger(root, reviewers.flatMap((reviewer, k) => PR_SIDE.map((failureReason, i) => ({ pr: PR, head: HEAD, reviewer, at: START + (k * 3 + i) * 2 * MIN, failureReason }))));
    const now = START + 20 * MIN;
    expect(mix.nonReviewerReasons).toEqual(['delta-assessment-incomplete', 'delta-assessment-invalid', 'no-verdict-line']);
    expect(mix.prHeadRetryMax).toBe(3);
    // the reviewers: none out
    const failing = liveReviewFailureBlocks(root, mix, now);
    expect(failing).toEqual({});
    // the other PR: the same reviewer as with no failure at all
    expect(decideReviewer({ pr: OTHER_PR, policy: mix, signals: { ...OK, failing } }).reviewer).toBe(decideReviewer({ pr: OTHER_PR, policy: mix, signals: OK }).reviewer);
    // the PR: its head is spent (the bound moved from the reviewers to the PR) · a new head · another PR are not
    expect(livePrHeadRetrySpent(root, PR, HEAD, mix)).toContain(`pr-head-retry-spent: #${PR} @${HEAD.slice(0, 12)}`);
    expect(livePrHeadRetrySpent(root, PR, '*', mix)).toContain('pr-head-retry-spent');
    expect(livePrHeadRetrySpent(root, PR, NEXT_HEAD, mix)).toBeNull();
    expect(livePrHeadRetrySpent(root, OTHER_PR, HEAD, mix)).toBeNull();
    // old code RED: without the rule (before #45445) every reviewer is out · with #45445's list (no no-verdict-line) the streak
    // still counts the no-verdict-line rows as failures of the reviewer
    const before = liveReviewFailureBlocks(root, { ...mix, nonReviewerReasons: undefined }, now);
    expect(Object.keys(before).sort()).toEqual(['claude-acp', 'gemini-acp', 'terra']);
    expect(before['claude-acp']).toMatch(/^failure-streak blocked until \d\d:\d\dZ · last reasons: no-verdict-line \| failed: delta-assessment-invalid \| delta-assessment-incomplete · 3 failed runs in a row/u);
    console.log(`[synthetic] before: ${Object.keys(before).length} reviewers out · after: ${Object.keys(failing).length} · ${livePrHeadRetrySpent(root, PR, HEAD, mix)}`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('① one run written by both writers (placement ⊕ review-loop settle · same runId) counts once · separate runs count however close', () => {
  const row = (at: number, reviewer: string, failureReason: string, via: string, runId?: string) => ({ phase: 'result', at: new Date(at).toISOString(),
    meta: { pr: PR, head: HEAD, reviewer, via, failed: true, reviewed: false, failureReason, ...(runId ? { runId } : {}) } });
  // two runs, each written by placement and again by the loop's settle row (same id)
  const rows: unknown[] = [row(START, 'terra', 'delta-assessment-incomplete [full-review-once]', 'self-review', 'tok1#terra'), row(START + 3_000, 'terra', 'failed: delta-assessment-incomplete', 'review-loop', 'tok1#terra'),
    row(START + 2 * MIN, 'claude-acp', 'no-verdict-line', 'self-review', 'tok2#claude-acp'), row(START + 2 * MIN + 1_000, 'claude-acp', 'failed: no-verdict-line', 'review-loop', 'tok2#claude-acp'),
    row(START + 3 * MIN, 'claude-acp', 'failed: reviewer process exit 1', 'self-review', 'tok3#claude-acp')]; // a reviewer fault: not the PR's
  expect(prHeadRetrySpent(rows, PR, HEAD, mix)).toBeNull(); // 2 runs < 3
  expect(prHeadRetrySpent(rows, PR, HEAD, mix, ['no-verdict-line'])).toContain('failed 3×'); // this call's own failure
  expect(prHeadRetrySpent(rows, PR, HEAD, { ...mix, prHeadRetryMax: undefined }, ['no-verdict-line'])).toBeNull();
  // three separate runs one second apart (same reviewer · same class) are three — with ids or without (rows before the id)
  expect(prHeadRetrySpent([0, 1, 2].map(i => row(START + i * 1_000, 'terra', 'no-verdict-line', 'self-review', `c${i}#terra`)), PR, HEAD, mix)).toContain('failed 3×');
  expect(prHeadRetrySpent([0, 1, 2].map(i => row(START + i * 1_000, 'terra', 'no-verdict-line', 'self-review')), PR, HEAD, mix)).toContain('failed 3×');
  // mixed writers, distinct runs: two loop-only rows (legacy) ⊕ one placement row = 3
  expect(prHeadRetrySpent([row(START, 'terra', 'failed: no-verdict-line', 'review-loop'), row(START + MIN, 'terra', 'failed: no-verdict-line', 'review-loop'),
    row(START + 2 * MIN, 'terra', 'no-verdict-line', 'self-review', 'c9#terra')], PR, HEAD, mix)).toContain('failed 3×');
});

const ok = (host: string, reviewer: Reviewer): BrainChoice => ({ ok: true, role: 'review', host, id: mix.reviewers[reviewer].engine,
  provider: reviewer === 'claude-acp' ? 'claude' : reviewer === 'gemini-acp' ? 'agy' : reviewer === 'terra' ? 'openai-codex' : 'grok',
  model: 'scene', billing: 'subscription', account: 'default', why: 'scene', skipped: [], failoverLeft: 0 });

function deps(o: { log: Array<{ event: string; data: Record<string, unknown> }>; retryRows?: string[] }): PlacementRunDeps {
  return {
    hosts: () => ({ localCap: null, hosts: [] }), // an unmanaged host: the review runs here
    // The guardian gate is an outside dependency; this synthetic universe supplies its own deterministic candidate order.
    place: ({ candidates }) => candidates.map(candidate => candidate.host),
    brainChoices: () => ok,
    ssh: () => ({ rc: 0 }), localFiles: () => null, takeFiles: () => {}, overCapAllow: () => null, seedOutbox: () => null,
    mergeOutbox: async () => ({ appended: {}, jud: [] }), callId: (() => { let n = 0; return () => `scene-${n++}`; })(), // one id per call
    recordRetryFailure: (_pr, _head, _reviewer, reason) => { o.retryRows?.push(reason); },
    sleep: () => { throw new Error('the scene never waits'); },
    log: (event, data) => { o.log.push({ event, data }); }, now: () => START,
  };
}
// The scene pins the decision (order ⊕ fallback ⊕ blocked) — the live codex phase of the host running the test must not reshape it.
const decisionFor = (pr: number) => ({ ...decideReviewer({ pr, policy: mix, signals: OK }), primary: 'terra' as const, reviewer: 'terra' as const,
  order: ['terra', 'claude-acp', 'gemini-acp'] as Reviewer[], fallback: ['grok'] as Reviewer[], blocked: {} });

test('① placement: a spent head stops the fall-through — the PR\'s failure no longer walks the reviewer list (old code RED: 4 runs)', async () => {
  const runs: Reviewer[] = [];
  const runLocal = async (brain: { reviewer: Reviewer }) => {
    runs.push(brain.reviewer);
    return { failed: 1, results: [{ pr: PR, reviewed: false, headCommit: HEAD, failureReason: 'delta-assessment-incomplete [full-review-once]' }] };
  };
  const call = (d: PlacementRunDeps) => placeSelfReview({ localHost: 'mshq', reviewArgv: [String(PR), '--json'], prArgs: [String(PR)], env: {}, policy: placement,
    brain: { reviewer: 'terra', decision: decisionFor(PR) }, runLocal, takeResults: () => {} }, d);
  // old: every reviewer of the order ⊕ fallback gets the same diff (12-11 #45483: terra → claude-acp → grok)
  const oldLog: Array<{ event: string; data: Record<string, unknown> }> = [];
  expect(await call(deps({ log: oldLog }))).toBe(1);
  expect(runs).toEqual(['terra', 'claude-acp', 'gemini-acp', 'grok']);
  // new: the ledger already holds 2 PR-side failures on this head → the 3rd spends it → no next reviewer
  runs.length = 0;
  const log: Array<{ event: string; data: Record<string, unknown> }> = [];
  const retryRows: string[] = [];
  const spentAfter = 2; // 출처: scene — two earlier PR-side failures in the ledger (policy pr_head_retry_max 3)
  expect(await call({ ...deps({ log, retryRows }), prHeadSpent: (pr, head) => prHeadRetrySpent([], pr, head, mix, [...Array(spentAfter).fill('delta-assessment-incomplete [full-review-once]'), ...retryRows]) })).toBe(1);
  expect(runs).toEqual(['terra']);
  expect(log.some(r => r.event === 'fallback')).toBe(false);
  expect(log.find(r => r.event === 'pr-head-retry-spent')?.data.why).toContain('pr-head-retry-spent');
});

test('② a reviewer out on its failure streak is named as blocked — never «not signed-in» (old line RED)', async () => {
  const streak = 'failure-streak blocked until 22:18Z · last reasons: stalled | failed · 3 failed runs in a row (last 2026-12-11T21:18:20.216Z) — out 60 min';
  const decision = { ...decideReviewer({ pr: OTHER_PR, policy: mix, signals: { ...OK, failing: { 'claude-acp': streak } } }),
    order: ['claude-acp', 'terra'] as Reviewer[], fallback: [] as Reviewer[], blocked: { 'claude-acp': streak } };
  const log: Array<{ event: string; data: Record<string, unknown> }> = [];
  const ran: Reviewer[] = [];
  const d: PlacementRunDeps = { ...deps({ log }), hosts: () => ({ localCap: 0, hosts: [{ host: 'msb1', cap: 8, load1: 1, ncpu: 10 }] }),
    ssh: (_host, command) => { const m = /"reviewer":"([a-z-]+)"/u.exec(command); if (m && command.includes(' self review ')) ran.push(m[1] as Reviewer); return { rc: 0 }; } };
  // the review loop named claude-acp (its flags) while the mix had it out
  expect(await placeSelfReview({ localHost: 'mshq', reviewArgv: [String(OTHER_PR), '--json'], prArgs: [String(OTHER_PR)], env: {}, policy: placement,
    brain: { reviewer: 'claude-acp', decision } }, d)).toBe(0);
  const fallback = String(log.find(r => r.event === 'fallback')?.data.fallback);
  expect(fallback).toBe(`claude-acp blocked: ${streak}`);
  expect(fallback).not.toContain('not signed-in');
  expect(ran).toEqual(['terra']);
});

test('③ a real sign-in failure holds that host × provider on the brain door · another host stays usable · a success releases it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-auth-scene-'));
  try {
    const path = join(dir, 'brain.jsonl');
    let t = START;
    const door = new BrainDoor({ ledgerPath: path, now: () => t, gradeSteps: () => [],
      append: fact => appendFileSync(path, JSON.stringify(fact) + '\n'),
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 100 /* 출처: unmetered sim account */, pace: {}, routerUses: {}, routerRoutes: {} }) });
    const reportBrain: PlacementRunDeps['reportBrain'] = (host, brain, result) => { door.report({ host, candidate: { id: brain.id, provider: brain.provider, account: brain.account }, result, consumer: 'review-placement' }); };
    // 출처: 12-11 20:15Z claude-acp #45484 — the vendor CLI's own words
    const authFail = 'Authentication required: Your Claude session has expired. Sign in again to continue (claude /login)';
    expect(REVIEW_AUTH_FAILURE_RE.test(authFail)).toBe(true);
    expect(REVIEW_AUTH_FAILURE_RE.test('failed: Authentication required')).toBe(true); // 출처: 12-11 grok ×24
    expect(REVIEW_AUTH_FAILURE_RE.test('claude-acp not signed-in on mshq')).toBe(false); // our own placement line is no evidence
    expect(REVIEW_AUTH_FAILURE_RE.test('delta-assessment-incomplete')).toBe(false);
    let answer: Record<string, unknown> = { pr: OTHER_PR, reviewed: false, headCommit: HEAD, failureReason: authFail };
    const call = (d: PlacementRunDeps) => placeSelfReview({ localHost: 'mshq', reviewArgv: [String(OTHER_PR), '--json'], prArgs: [String(OTHER_PR)], env: {}, policy: placement,
      brain: { reviewer: 'claude-acp', decision: { ...decisionFor(OTHER_PR), order: ['claude-acp'] as Reviewer[], fallback: [] as Reviewer[] } },
      runLocal: async () => ({ failed: answer.reviewed === true ? 0 : 1, results: [answer] }), takeResults: () => {} }, d);
    // old: no port → the door never hears it · the host keeps being picked
    await call(deps({ log: [] }));
    expect(door.holdNow('mshq', 'claude', 'default')).toBeNull();
    // new: held on mshq only
    const log: Array<{ event: string; data: Record<string, unknown> }> = [];
    await call({ ...deps({ log }), reportBrain });
    expect(door.holdNow('mshq', 'claude', 'default')).toMatch(/^expired on mshq since .* \(until a sign-in or a success\)/u);
    expect(door.holdNow('msb1', 'claude', 'default')).toBeNull();
    expect(log.some(r => r.event === 'brain-auth-held')).toBe(true);
    // a PR-side failure is not a sign-in fault: no fact
    t += MIN;
    answer = { pr: OTHER_PR, reviewed: false, headCommit: HEAD, failureReason: 'delta-assessment-incomplete' };
    await call({ ...deps({ log: [] }), reportBrain });
    expect(door.holdNow('mshq', 'claude', 'default')).not.toBeNull();
    // a reviewed result on that host releases it
    t += MIN;
    answer = { pr: OTHER_PR, reviewed: true, headCommit: HEAD, verdict: 'pass' };
    await call({ ...deps({ log: [] }), reportBrain });
    expect(door.holdNow('mshq', 'claude', 'default')).toBeNull();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// review r1 (terra) must-fix: every observed failure lands (also with no reviewer left · an unstructured run) · explicit reviewer
// calls by PR URL meet the bound · an unstructured remote run still feeds the brain door.
test('① the failure row lands even with no reviewer left · an unstructured local run is observed (row ⊕ door) without a next reviewer', async () => {
  const runs: Reviewer[] = [];
  const retryRows: string[] = [];
  const reported: string[] = [];
  const d = { ...deps({ log: [], retryRows }), reportBrain: ((host, _b, result) => { reported.push(`${host}:${result.ok ? 'ok' : 'fail'}`); }) as PlacementRunDeps['reportBrain'] };
  const only = { ...decisionFor(PR), order: ['terra'] as Reviewer[], fallback: [] as Reviewer[] };
  const fail = { pr: PR, reviewed: false, headCommit: HEAD, failureReason: 'no-verdict-line' };
  expect(await placeSelfReview({ localHost: 'mshq', reviewArgv: [String(PR)], prArgs: [String(PR)], env: {}, policy: placement, brain: { reviewer: 'terra', decision: only },
    runLocal: async b => { runs.push(b.reviewer); return { failed: 1, results: [fail] }; }, takeResults: () => {} }, d)).toBe(1);
  expect([runs, retryRows]).toEqual([['terra'], ['no-verdict-line']]);
  runs.length = 0; retryRows.length = 0;
  const auth = { pr: PR, reviewed: false, headCommit: HEAD, failureReason: 'failed: Authentication required' };
  expect(await placeSelfReview({ localHost: 'mshq', reviewArgv: [String(PR)], prArgs: [String(PR)], env: {}, policy: placement, brain: { reviewer: 'terra', decision: decisionFor(PR) },
    runLocal: async b => { runs.push(b.reviewer); return { failed: 1, results: [auth], final: true }; } }, d)).toBe(1);
  expect([runs, retryRows, reported]).toEqual([['terra'], ['failed: Authentication required'], ['mshq:fail']]);
});

test('③ an unstructured remote run (explicit reviewer · --json caller) still reports a sign-in failure and its failure row', async () => {
  const retryRows: string[] = [];
  const reported: string[] = [];
  const out = Buffer.from(selfReviewJsonLine([{ pr: OTHER_PR, reviewed: false, headCommit: HEAD, failureReason: 'failed: Authentication required' }]));
  const d: PlacementRunDeps = { ...deps({ log: [], retryRows }), hosts: () => ({ localCap: 0, hosts: [{ host: 'msb1', cap: 8, load1: 1, ncpu: 10 }] }),
    ssh: (_h, command, o) => (command.includes(' self review ') && o.capture ? { rc: 1, stdout: out } : { rc: 0 }),
    reportBrain: (host, _b, result) => { reported.push(`${host}:${result.ok ? 'ok' : 'fail'}`); } };
  const taken: Buffer[] = [];
  await placeSelfReview({ localHost: 'mshq', reviewArgv: [String(OTHER_PR), '--json'], prArgs: [String(OTHER_PR)], env: {}, policy: placement,
    brain: { reviewer: 'grok', decision: { ...decisionFor(OTHER_PR), order: ['grok'] as Reviewer[], fallback: [] as Reviewer[] } }, takeStdout: b => taken.push(b) }, d);
  expect(reported).toEqual(['msb1:fail']);
  expect(retryRows).toEqual(['failed: Authentication required']);
  expect(taken).toHaveLength(1);
});

test('① an explicit reviewer call by PR URL meets the same head bound — refused before any model call · a fresh head runs', async () => {
  const url = 'https://github.com/joosung80/elanous-agent/pull/45483'; // 출처: #45483 — the PR of the 12-11 cascade
  const spent = harness({ prUrl: url });
  spent.deps.prHeadRetrySpent = (pr, head) => (head === '*' || head === HEAD_NORMAL ? `pr-head-retry-spent: #${pr} @${head.slice(0, 12)} failed 3× for PR-side reasons` : null);
  const r = await runSelfReviewCliCommand([url], { ...OPTS, json: true }, spent.deps);
  expect(spent.reviewInputs).toHaveLength(0);
  expect(r.failed).toBe(1);
  expect(r.results[0]).toMatchObject({ refusal: 'pr-head-retry-spent', headCommit: HEAD_NORMAL });
  const fresh = harness({ prUrl: url });
  fresh.deps.prHeadRetrySpent = (_pr, head) => (head === '*' ? 'pr-head-retry-spent: any head' : null); // an older head spent · this head not
  await runSelfReviewCliCommand([url], { ...OPTS, json: true }, fresh.deps);
  expect(fresh.reviewInputs).toHaveLength(1);
});

// review r2 (terra) must-fix: end to end on a real (isolated) ledger — the CLI's own head check ⊕ placement's failure rows.
test('① real ledger: three explicit runs on one head fail no-verdict-line → the fourth is refused before any model call', async () => {
  const fail = { verdict: 'fail', reviewed: false, failureReason: 'no-verdict-line', mustFix: [], shouldFix: [] } as never;
  const h = harness({ reviews: Array.from({ length: 40 }, () => fail) }); // the CLI may retry inside one run · every model call fails
  const root = testState.root;
  const io = liveReviewIo(root)!;
  let k = 0;
  const d: PlacementRunDeps = { ...deps({ log: [] }),
    // the live writer and reader on the isolated root
    recordRetryFailure: (pr, head, reviewer, failureReason, runId) => {
      expect(runId).toMatch(/#terra$/u);
      expect(recordReviewResult(io, { pr, head, actor: 'SELF-REVIEW', via: 'self-review', reviewer, reviewed: false, verdict: null, failed: true, failureReason, runId }, new Date(START + (k++) * 1_000)).ok).toBe(true); // fast runs: one second apart
    },
    prHeadSpent: (pr, head) => livePrHeadRetrySpent(root, pr, head, mix) };
  const runs: Array<Record<string, unknown>> = [];
  const modelCalls: number[] = [];
  for (let i = 0; i < 4; i++) {
    const before = h.reviewInputs.length;
    await placeSelfReview({ localHost: 'mshq', reviewArgv: ['5505', '--json'], prArgs: ['5505'], env: {}, policy: placement,
      brain: { reviewer: 'terra', decision: { ...decisionFor(5505), order: ['terra'] as Reviewer[], fallback: [] as Reviewer[] } },
      runLocal: async placedBrain => { const out = await runSelfReviewCliCommand(['5505'], { ...OPTS, json: true, placedBrain }, h.deps); runs.push(out.results[0] ?? {}); return { failed: out.failed, results: out.results, final: true }; } }, d);
    modelCalls.push(h.reviewInputs.length - before);
  }
  expect(modelCalls.slice(0, 3).every(n => n > 0)).toBe(true);
  expect(modelCalls[3]).toBe(0);
  expect(runs.slice(0, 3).map(r => r.failureReason)).toEqual(['no-verdict-line', 'no-verdict-line', 'no-verdict-line']);
  expect(runs[3]).toMatchObject({ refusal: 'pr-head-retry-spent', headCommit: HEAD_NORMAL });
  expect(livePrHeadRetrySpent(root, 5505, HEAD_NORMAL, mix)).toContain('failed 3×');
  // the reviewer was never put out: three PR-side failures are not its streak
  expect(liveReviewFailureBlocks(root, mix, START + 20 * MIN)).toEqual({});
});

test('③ real door: an unstructured remote run (no takeResults · a --json caller) — a sign-in failure holds msb1 × grok · a success releases it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-auth-remote-'));
  try {
    const path = join(dir, 'brain.jsonl');
    let t = START;
    const door = new BrainDoor({ ledgerPath: path, now: () => t, gradeSteps: () => [],
      append: fact => appendFileSync(path, JSON.stringify(fact) + '\n'),
      buildFacts: () => ({ usage: [], caps: {}, defaultCapPct: 100 /* 출처: unmetered sim account */, pace: {}, routerUses: {}, routerRoutes: {} }) });
    let answer: Record<string, unknown> = { pr: OTHER_PR, reviewed: false, headCommit: HEAD, failureReason: 'failed: Authentication required' };
    const d: PlacementRunDeps = { ...deps({ log: [] }), hosts: () => ({ localCap: 0, hosts: [{ host: 'msb1', cap: 8, load1: 1, ncpu: 10 }] }),
      ssh: (_h, command, o) => (command.includes(' self review ') && o.capture ? { rc: answer.reviewed === true ? 0 : 1, stdout: Buffer.from(selfReviewJsonLine([answer])) } : { rc: 0 }),
      reportBrain: (host, brain, result) => { door.report({ host, candidate: { id: brain.id, provider: brain.provider, account: brain.account }, result, consumer: 'review-placement' }); } };
    const call = () => placeSelfReview({ localHost: 'mshq', reviewArgv: [String(OTHER_PR), '--json'], prArgs: [String(OTHER_PR)], env: {}, policy: placement,
      // ReviewBrainRequest always carries the mix decision (the type requires it · index.ts reviewBrainRequest builds one for an
      // explicit reviewer too) — «unstructured» = no takeResults: the `--full` / `--since-review` callers and any non-structured
      // caller · their remote answer is read from stdout only.
      brain: { reviewer: 'grok', decision: { ...decisionFor(OTHER_PR), order: ['grok'] as Reviewer[], fallback: [] as Reviewer[] } }, takeStdout: () => {} }, d);
    await call();
    expect(door.holdNow('msb1', 'grok', 'default')).toMatch(/^auth on msb1 since .* \(until a sign-in or a success\)/u);
    expect(door.holdNow('mshq', 'grok', 'default')).toBeNull();
    t += MIN;
    answer = { pr: OTHER_PR, reviewed: true, headCommit: HEAD, verdict: 'pass' };
    await call();
    expect(door.holdNow('msb1', 'grok', 'default')).toBeNull();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
