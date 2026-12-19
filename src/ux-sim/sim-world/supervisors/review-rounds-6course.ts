// REVIEW-ROUNDS-6COURSE — SimKit proof (CEO 12-13 «1라운드 6꼴 트리아지» · 12-14 «1라운드에서 평가하고 한 번만» · 12-19 «문서 + 로직화»).
// Drives the REAL hand door `runSelfReviewCliCommand` (fake gh ⊕ a queued reviewer ⊕ board / mail ports only) over the REAL policies
// (review-rounds.yaml · review-r1-eval.yaml · review-finding-triage.yaml):
//   merge    r1 FAIL on a PR that conflicts with main → course smart-merge (one `review-triage-course` row · PR fixed)
//   repair   r1 FAIL with a core defect → course fleet-repair
//   prereq   r1 FAIL on a cell whose predecessor is yellow → course prerequisite · hold label on the PR · BRD proposal row
//   r2       a new non-regression finding at r2 never blocks (r1 cores closed → not FAIL) · r1 core closure on the row
//   r3       r3 with no recorded direction → `direction-required` on the row ⊕ ledger row ⊕ one mail to the writer seat ·
//            a recorded direction (`eln self review-direction`) clears it
// Every scene goes RED with the switch off (reviewRoundsMutation.off) — runMutation proves it.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { OPTS, REVIEW_FIXTURE_MODEL, harness } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { parseReviewResult, type ReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import { loadReviewRoundsPolicy, reviewRoundsMutation, type CellFact } from '../../../kit/review-rounds/index.js';
import { recordReviewDirection } from '../../../kit/review-rounds/live.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const CORE = '두 틱이 동시에 실행되어 같은 칸을 중복 실행한다';
const NEW = '[NEW-CORRECTNESS] 향후 다른 호출자가 생기면 실행 순서가 바뀔 수 있다';
const head = (c: string) => c.repeat(40);
const fail = (reason: string, detail: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: String(JSON.stringify(detail) ?? 'undefined').slice(0, 4000) });
const verdictFail = (mustFix: string[]): ReviewResult => ({ verdict: 'fail', mustFix, shouldFix: [], reviewed: true });
const delta = (rows: string[], musts: string[]): ReviewResult => ({ ...parseReviewResult([musts.length ? 'VERDICT: FAIL' : 'VERDICT: PASS', 'MUST-FIX:', ...musts.map(m => `- ${m}`),
  'REQUIREMENTS:', ...rows.map(r => `- ${r}`)].join('\n')), reviewed: true });

interface World { mergeable?: string; mergeStateStatus?: string; board: CellFact[]; mails: Array<{ to: string; body: string }>; labels: string[] }

async function reviewRound(root: string, pr: number, h: string, review: ReviewResult, w: World) {
  const prev = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const hn = harness({ reviews: [review] });
    const gh = hn.deps.gh;
    hn.deps.gh = (args, timeout) => {
      if (args[0] === 'pr' && args[1] === 'comment') return { status: 0, stdout: '', stderr: '' };
      if (args[0] === 'pr' && args[1] === 'edit') { w.labels.push(String(args[args.indexOf('--add-label') + 1] ?? '')); return { status: 0, stdout: '', stderr: '' }; }
      if (args[0] === 'pr' && args[1] === 'view' && args.includes('mergeable,mergeStateStatus,state'))
        return { status: 0, stdout: JSON.stringify({ mergeable: w.mergeable ?? 'MERGEABLE', mergeStateStatus: w.mergeStateStatus ?? 'CLEAN', state: 'OPEN' }), stderr: '' };
      const res = gh(args, timeout);
      if (args[0] === 'pr' && args[1] === 'view' && res.status === 0) {
        const j = JSON.parse(res.stdout || '{}') as Record<string, unknown>;
        return { ...res, stdout: JSON.stringify({ ...j, ...(res.stdout.includes('headRefOid') ? { headRefOid: h } : {}), ...('body' in j ? { body: '칸: CELL-X' } : {}) }) };
      }
      return res;
    };
    hn.deps.reviewRoundsBoard = (ids) => w.board.filter(c => ids.includes(c.id));
    hn.deps.reviewRoundsPost = (to, body) => { w.mails.push({ to, body }); };
    const out = await runSelfReviewCliCommand([String(pr)], { ...OPTS, model: REVIEW_FIXTURE_MODEL, full: true, noContextPack: true }, hn.deps);
    const saved = (() => { try { return JSON.parse(readFileSync(join(root, 'review-results', `pr-${pr}-${h.slice(0, 12)}.json`), 'utf8')) as Record<string, unknown>; } catch { return null; } })();
    return { out, saved, printed: hn.out.join('\n'), errors: hn.errs.join('\n'), emitted: hn.emitted };
  } finally {
    if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
  }
}

const ledger = (root: string) => {
  const p = loadReviewRoundsPolicy();
  try { return readFileSync(join(root, p.ledger), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>); } catch { return []; }
};
const freshRoot = (tag: string) => { const r = mkdtempSync(join(tmpdir(), `sim-review-rounds-${tag}-`)); mkdirSync(join(r, 'review-results'), { recursive: true }); return r; };
const world = (o: Partial<World> = {}): World => ({ board: [{ id: 'CELL-X', status: 'yellow', predecessors: [] }], mails: [], labels: [], ...o });
type Rounds = { course?: { course?: string; fresh?: boolean }; directionRequired?: boolean; round?: number; r1Core?: { open: number; closed: number; total: number }; hold?: { label: string } };
const roundsOf = (saved: Record<string, unknown> | null) => saved?.reviewRounds as Rounds | undefined;

async function r1Course(tag: string, pr: number, w: World, want: string): Promise<SimWorldScenarioOutcome> {
  const root = freshRoot(tag);
  try {
    const r1 = await reviewRound(root, pr, head('a'), verdictFail([CORE]), w);
    const rr = roundsOf(r1.saved);
    if (rr?.course?.course !== want || rr.course.fresh !== true) return fail(`r1 FAIL course is not ${want}`, { reviewRounds: rr, errors: r1.errors });
    const rows = ledger(root).filter(r => r.kind === 'review-triage-course');
    if (rows.length !== 1 || rows[0]!.course !== want || rows[0]!.pr !== pr) return fail('course not recorded once in the ledger', ledger(root));
    if (!r1.printed.includes('6꼴 트리아지')) return fail('the hand saw no course', r1.printed);
    // PR fixed: the r1 head again keeps the recorded course (no second row).
    await reviewRound(root, pr, head('a'), verdictFail([CORE]), w);
    if (ledger(root).filter(r => r.kind === 'review-triage-course').length !== 1) return fail('course recomputed on a re-review', ledger(root));
    return { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const runMerge = () => r1Course('merge', 48301, world({ mergeable: 'CONFLICTING' }), 'smart-merge');
export const runRepair = () => r1Course('repair', 48302, world(), 'fleet-repair');

export async function runPrerequisite(): Promise<SimWorldScenarioOutcome> {
  const w = world({ board: [{ id: 'CELL-X', status: 'yellow', predecessors: [{ id: 'CELL-PRE', status: 'yellow' }] }] });
  const base = await r1Course('prereq', 48303, w, 'prerequisite');
  if (!base.ok) return base;
  const root = freshRoot('prereq-hold');
  try {
    const w2 = world({ board: w.board });
    const r1 = await reviewRound(root, 48304, head('a'), verdictFail([CORE]), w2);
    const label = loadReviewRoundsPolicy().prerequisite.holdLabel;
    if (roundsOf(r1.saved)?.hold?.label !== label || !w2.labels.includes(label)) return fail('prerequisite PR not held', { rounds: roundsOf(r1.saved), labels: w2.labels });
    const prop = ledger(root).find(r => r.kind === 'review-prerequisite-proposal');
    if (!prop || prop.actor !== 'BRD' || JSON.stringify(prop.unmet) !== JSON.stringify(['CELL-PRE'])) return fail('no BRD proposal row for the predecessor', ledger(root));
    return { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export async function runR2NewNotBlocking(): Promise<SimWorldScenarioOutcome> {
  const root = freshRoot('r2');
  try {
    const w = world();
    await reviewRound(root, 48305, head('a'), verdictFail([CORE]), w);
    const r2 = await reviewRound(root, 48305, head('b'), delta(['DELTA-FINDING 1: FIXED'], [NEW]), w);
    const rr = roundsOf(r2.saved);
    if (!r2.saved || r2.saved.verdict === 'fail') return fail('a new non-regression finding blocked r2', { verdict: r2.saved?.verdict, mustFix: r2.saved?.mustFix, door: r2.saved?.r1Door, gate: r2.saved?.r1Gate, findings: r2.saved?.findings, split: r2.saved?.reviewSplit });
    if (rr?.round !== 2 || rr.r1Core?.open !== 0 || rr.r1Core.closed !== 1 || rr.directionRequired !== false) return fail('r2 round plan wrong', rr);
    return { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export async function runR3DirectionRequired(): Promise<SimWorldScenarioOutcome> {
  const root = freshRoot('r3');
  try {
    const w = world();
    await reviewRound(root, 48306, head('a'), verdictFail([CORE]), w);
    await reviewRound(root, 48306, head('b'), delta(['DELTA-FINDING 1: OPEN | x:1 still runs twice'], [CORE]), w);
    const r3 = await reviewRound(root, 48306, head('c'), delta(['DELTA-FINDING 1: OPEN | x:1 still runs twice'], [CORE]), w);
    const rr = roundsOf(r3.saved);
    if (rr?.round !== 3 || rr.directionRequired !== true || !r3.printed.includes('direction-required')) return fail('r3 without direction not marked', { rr, verdict: r3.saved?.verdict, r1Door: r3.saved?.r1Door, errors: r3.errors, events: r3.emitted.map(e => e.event).filter(e => e.startsWith('review.')) });
    const req = ledger(root).filter(r => r.kind === 'review-direction-required');
    if (req.length !== 1 || w.mails.length !== 1 || !w.mails[0]!.body.includes('direction-required')) return fail('direction-required row / owner mail missing', { req, mails: w.mails });
    // The owner records a direction → the next round is not marked.
    const rec = recordReviewDirection(root, { pr: 48306, choice: 'continue', reason: 'r1 core 수리 진행 중', by: 'TC', now: new Date() });
    if (!rec.ok) return fail('direction not recorded', rec);
    const r4 = await reviewRound(root, 48306, head('d'), delta(['DELTA-FINDING 1: FIXED'], []), w);
    if (roundsOf(r4.saved)?.directionRequired !== false || w.mails.length !== 1) return fail('a recorded direction did not clear direction-required', { rr: roundsOf(r4.saved), mails: w.mails.length });
    return { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const ALL: Array<[string, () => Promise<SimWorldScenarioOutcome>]> = [
  ['merge', runMerge], ['repair', runRepair], ['prereq', runPrerequisite], ['r2', runR2NewNotBlocking], ['r3', runR3DirectionRequired],
];

/** With the switch off every scene must be RED (the scenes measure the cell, not the fixture). */
export async function runMutation(): Promise<SimWorldScenarioOutcome> {
  const green: string[] = [];
  reviewRoundsMutation.off = true;
  try {
    for (const [id, run] of ALL) { const r = await run().catch((e: unknown) => ({ ok: false as const, reason: String(e) })); if (r.ok) green.push(id); }
  } finally { reviewRoundsMutation.off = false; }
  // r2 «new finding never blocks» is the r1 gate's (kept on) — with the switch off its round plan is absent, so it is RED too.
  return green.length ? fail('scenes stayed GREEN with the switch off', green) : { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'REVIEW-ROUNDS-6COURSE-MERGE', title: 'r1 FAIL on a conflicting PR takes the smart-merge course (recorded once per PR)', run: runMerge },
  { id: 'REVIEW-ROUNDS-6COURSE-REPAIR', title: 'r1 FAIL with a core defect takes the fleet-repair course', run: runRepair },
  { id: 'REVIEW-ROUNDS-6COURSE-PREREQ', title: 'r1 FAIL with a yellow predecessor takes the prerequisite course · PR held · BRD proposal', run: runPrerequisite },
  { id: 'REVIEW-ROUNDS-6COURSE-R2', title: 'r2: a new non-regression finding never blocks · r1 core closure on the row', run: runR2NewNotBlocking },
  { id: 'REVIEW-ROUNDS-6COURSE-R3', title: 'r3 with no recorded direction is marked direction-required and the writer seat is mailed once', run: runR3DirectionRequired },
  { id: 'REVIEW-ROUNDS-6COURSE-MUTATION', title: 'Every scene goes RED with the switch off', run: runMutation },
];
