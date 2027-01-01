// REVIEW-TRIAGE-AT-HAND-DOOR — SimKit proof (대표 12-14 19:0x «1라운드에서 평가하고 한 번만» · «엣지는 합성 이벤트·시뮬 월드로» ·
// 19:1x «과한 엣지는 리젝» · 18:5x «5라운드까지 갈 이유가 없다»). Drives the REAL hand door `runSelfReviewCliCommand` (fake gh ⊕ a
// queued reviewer only) over the REAL policies (review-r1-eval.yaml · review-finding-triage.yaml · review-inter-round.yaml):
//   core   r1 FAIL (core 2 ⊕ edge 3: scene · reject · cell) → one evaluation row · the saved must list = the 2 cores · one PR comment
//          for the rejected edge → r2 (core 1 fixed, core 2 open, a new finding) = FAIL on core 2 only · the new finding never blocks
//          → r3 (core 2 fixed, another new finding) = no must, «warn» (the land door) · the delta prior list of r3 is the open r1 core only
//   cap    past the round cap: an open r1 core admits the round with no person · every r1 core closed = refused «no review needed»
//   req    an r1 core that conflicts with an existing test is flagged for a requirement decision (not a repair round)
//   event  the status file the directive sweep reads carries FAIL rounds p90 ⊕ the edge reject ratio
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSelfReviewCliCommand } from '../../../agent-substrate/self-review-cli.js';
import { OPTS, REVIEW_FIXTURE_MODEL, harness } from '../../../agent-substrate/self-review-cli-test-fixture.js';
import { parseReviewResult, type ReviewResult } from '../../../agent-substrate/pr-reviewer.js';
import { REVIEW_CAP_R5_LIMIT } from '../../../agent-substrate/review-cap-policy.js';
import { loadR1EvalPolicy } from '../../../kit/review-loop/r1-eval.js';
import type { SimWorldScenario, SimWorldScenarioOutcome } from '../types.js';

const CORE1 = '두 틱이 동시에 실행되어 같은 칸을 중복 실행한다';
const CORE2 = '재시작 뒤 대기 파일이 덮어써져 이전 결과가 유실된다';
const SCENE = '장면을 추가해 재시작 경로를 확인해야 한다';
const REJECT = 'README 문구가 바뀐 동작을 설명하지 않는다';
// «not connected to the real path» is a core today (review-finding-triage.yaml: the change does not work where it ships); the rest of a big goal is a cell.
const CELL = '완료 조건 셋 가운데 둘째를 충족하지 못한다';
const REQUIREMENT = '#45580 시험(Running 에 묶이지 않음)과 충돌한다 — 상태 전이가 깨진다';
const head = (c: string) => c.repeat(40);
const fail = (reason: string, detail: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(detail).slice(0, 4000) });
const verdictFail = (mustFix: string[]): ReviewResult => ({ verdict: 'fail', mustFix, shouldFix: [], reviewed: true });
const delta = (rows: string[], musts: string[]): ReviewResult => ({ ...parseReviewResult(['VERDICT: FAIL', 'MUST-FIX:', ...musts.map(m => `- ${m}`),
  'REQUIREMENTS:', ...rows.map(r => `- ${r}`)].join('\n')), reviewed: true });

interface Round { head: string; review: ReviewResult }

/** One review round of PR `pr` at `round.head` through the real door (state root = `root`). */
async function reviewRound(root: string, pr: number, round: Round, comments: string[]) {
  const prev = process.env.ELANOUS_STATE_DIR;
  process.env.ELANOUS_STATE_DIR = root;
  try {
    const h = harness({ reviews: [round.review] });
    const gh = h.deps.gh;
    h.deps.gh = (args, timeout) => {
      if (args[0] === 'pr' && args[1] === 'comment') { comments.push(String(args[args.indexOf('--body') + 1] ?? '')); return { status: 0, stdout: '', stderr: '' }; }
      const res = gh(args, timeout);
      if (args[0] === 'pr' && args[1] === 'view' && res.status === 0) return { ...res, stdout: JSON.stringify({ ...JSON.parse(res.stdout || '{}'), ...(res.stdout.includes('headRefOid') ? { headRefOid: round.head } : {}) }) };
      return res;
    };
    const out = await runSelfReviewCliCommand([String(pr)], { ...OPTS, model: REVIEW_FIXTURE_MODEL, full: true, noContextPack: true }, h.deps);
    const saved = (() => { try { return JSON.parse(readFileSync(join(root, 'review-results', `pr-${pr}-${round.head.slice(0, 12)}.json`), 'utf8')) as Record<string, unknown>; } catch { return null; } })();
    return { out, saved, printed: h.out.join('\n'), errors: h.errs.join('\n'), emitted: h.emitted, intents: h.phaseIntents };
  } finally {
    if (prev === undefined) delete process.env.ELANOUS_STATE_DIR; else process.env.ELANOUS_STATE_DIR = prev;
  }
}

const ledger = (root: string) => {
  const p = loadR1EvalPolicy();
  try { return readFileSync(join(root, p.ledger), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as Record<string, unknown>); } catch { return []; }
};
const freshRoot = (tag: string) => { const r = mkdtempSync(join(tmpdir(), `sim-r1-eval-${tag}-`)); mkdirSync(join(r, 'review-results'), { recursive: true }); return r; };

export async function runOnce(): Promise<SimWorldScenarioOutcome> {
  const root = freshRoot('once');
  const comments: string[] = [];
  try {
    const pr = 46257;
    // r1: core 2 ⊕ edge 3 (scene · reject · cell).
    const r1 = await reviewRound(root, pr, { head: head('a'), review: verdictFail([CORE1, CORE2, SCENE, REJECT, CELL]) }, comments);
    const e = r1.saved?.r1Eval as { core?: unknown[]; edges?: Array<{ disposition: string; text: string; scene?: { id: string } }> } | undefined;
    if (!r1.saved || !e || e.core?.length !== 2 || e.edges?.length !== 3) return fail('r1 evaluation not saved on the first FAIL row', { saved: r1.saved, errors: r1.errors });
    if (JSON.stringify(r1.saved.mustFix) !== JSON.stringify([CORE1, CORE2])) return fail('the r1 row must list carries more than the r1 cores', r1.saved.mustFix);
    if (!e.edges.some(x => x.disposition === 'scene' && x.text === SCENE && x.scene?.id) || !e.edges.some(x => x.disposition === 'reject' && x.text === REJECT)
      || !e.edges.some(x => x.disposition === 'cell' && x.text === CELL)) return fail('edges not split into scene · reject · cell', e.edges);
    if (comments.length !== 1 || !comments[0]!.includes(REJECT) || comments[0]!.includes(SCENE)) return fail('rejected edge comment missing or wrong', comments);
    if (!r1.printed.includes('r1 평가') || !r1.printed.includes('리젝')) return fail('the hand saw no r1 evaluation', r1.printed);
    // The r1 head reviewed again: the saved evaluation applies — no second evaluation, no second reject comment (#46362 terra r1 #1).
    // An unchanged head with open musts is asked only about those musts, so the reviewer answers one by one;
    // the row names an open core as the prior finding and as the carried one — every must is an r1 core, no edge comes back.
    const again = await reviewRound(root, pr, { head: head('a'), review: delta(['DELTA-FINDING 1: OPEN | wait.ts:12 unchanged', 'DELTA-FINDING 2: OPEN | wait.ts:12 unchanged'], [SCENE, REJECT, CELL]) }, comments);
    const againMust = (again.saved?.mustFix ?? []) as string[];
    if ((again.saved?.r1Door as { mode?: string } | undefined)?.mode !== 'r1-repeat' || JSON.stringify(again.saved?.r1Eval) !== JSON.stringify(r1.saved.r1Eval)
      || [CORE1, CORE2].some(c => !againMust.some(m => m.includes(c))) || againMust.some(m => !m.includes(CORE1) && !m.includes(CORE2)) || comments.length !== 1)
      return fail('a re-review of the r1 head re-evaluated or commented again', { door: again.saved?.r1Door, must: againMust, sameEval: JSON.stringify(again.saved?.r1Eval) === JSON.stringify(r1.saved.r1Eval), comments, errors: again.errors });
    // r2: core 1 fixed · core 2 open · a new finding the reviewer does not tie to this change ([NEW-CORRECTNESS] would make it a core of its own, #47161) → FAIL on core 2 only.
    const r2 = await reviewRound(root, pr, { head: head('b'), review: delta(['DELTA-FINDING 1: FIXED', 'DELTA-FINDING 2: OPEN | wait.ts:12 still overwrites'], ['다른 화면에서 결과가 유실된다']) }, comments);
    const g2 = r2.saved?.r1Gate as { open?: string[]; closed?: string[]; late?: unknown[] } | undefined;
    if (r2.saved?.verdict !== 'fail' || g2?.open?.length !== 1 || g2.closed?.length !== 1 || g2.late?.length !== 1)
      return fail('r2 gate should fail on the one open r1 core only', { saved: r2.saved, errors: r2.errors, intents: r2.intents });
    if ((r2.saved.mustFix as string[]).some(m => m.includes('다른 화면'))) return fail('a new finding blocked r2', r2.saved.mustFix);
    // r3: core 2 fixed · another new finding → no must left (every r1 core closed) and «warn», because that new finding stays as an edge · the prior list shown = the open r1 core only.
    const r3 = await reviewRound(root, pr, { head: head('c'), review: delta(['DELTA-FINDING 1: FIXED'], ['다른 파일이 덮어써진다']) }, comments);
    const intent = r3.intents.at(-1) ?? '';
    if (!intent.includes(CORE2) || intent.includes(CORE1)) return fail('r3 prior list is not the open r1 core only', intent);
    if (r3.saved?.verdict !== 'warn' || r3.saved.modelVerdict !== 'fail' || (r3.saved.mustFix as string[]).length !== 0)
      return fail('r3 should let the PR through with every r1 core closed', { saved: r3.saved, errors: r3.errors });
    const rows = ledger(root);
    if (rows.filter(r => r.kind === 'r1-eval').length !== 1 || rows.filter(r => r.kind === 'round').length !== 4) return fail('ledger rows', rows);
    if (comments.length !== 1) return fail('the reject comment is once per PR', comments);
    return { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

/** `rounds` saved rounds of a PR whose first FAIL carries an r1 evaluation (open = core still named by the latest row). */
function seedCappedPr(root: string, pr: number, open: boolean) {
  const dir = join(root, 'review-results');
  const heads = ['1', '2', '3', '4', '5', '6', '7', '8'].slice(0, REVIEW_CAP_R5_LIMIT).map(head);
  heads.forEach((h, k) => {
    const first = k === 0;
    const last = k === heads.length - 1;
    const r1Eval = { v: 1, pr, head: heads[0], at: '2026-12-14T10:00:00Z', core: [{ text: CORE1, cls: 'core', rule: 'core#4.0' }], edges: [], splitSuggested: false, counts: { core: 1 }, summary: 'core 1' };
    writeFileSync(join(dir, `pr-${pr}-${h.slice(0, 12)}.json`), JSON.stringify({ pr: String(pr), reviewed: true, headCommit: h, at: `2026-12-14T10:0${k}:00Z`,
      verdict: first || !last || open ? 'fail' : 'pass', modelVerdict: 'fail', mustFix: first || !last || open ? [CORE1] : [], r1Eval,
      ...(first ? {} : { r1Gate: { r1Head: heads[0], blocking: !last || open ? [CORE1] : [], open: !last || open ? [CORE1] : [], closed: !last || open ? [] : [CORE1], late: [] } }),
      reviewInputChars: 3000, reviewDurationMs: 3000 }));
  });
}

export async function runCap(): Promise<SimWorldScenarioOutcome> {
  const comments: string[] = [];
  const openRoot = freshRoot('cap-open');
  const closedRoot = freshRoot('cap-closed');
  const prevTraffic = process.env.ELANOUS_TRAFFIC_SIGNAL;
  try {
    // Nobody allowlisted the PRs (no person opens the cap).
    process.env.ELANOUS_TRAFFIC_SIGNAL = join(openRoot, 'traffic.json');
    writeFileSync(process.env.ELANOUS_TRAFFIC_SIGNAL, JSON.stringify({ reviewOverCapAllow: [] }));
    seedCappedPr(openRoot, 46186, true);
    // An old OP cap-override of an earlier head is on file (#46257 · #46280 shape) — it must not send the round to the OP claim flow.
    writeFileSync(join(openRoot, 'review-results', 'cap-override-46186.json'), JSON.stringify({ pr: '46186', head: head('5'), reason: 'OPS-RULES §307 예외 (old)', claimedAt: 1 }));
    const open = await reviewRound(openRoot, 46186, { head: head('e'), review: delta(['DELTA-FINDING 1: FIXED'], []) }, comments);
    const policy = (open.out.results[0] as { reviewCapPolicy?: { releasePath?: string } } | undefined)?.reviewCapPolicy;
    if (open.out.results[0]?.reviewed !== true || open.saved?.verdict !== 'pass' || policy?.releasePath !== 'r1-core-open')
      return fail('an open r1 core past the cap was not admitted', { result: open.out.results[0], errors: open.errors });
    seedCappedPr(closedRoot, 46224, false);
    const closed = await reviewRound(closedRoot, 46224, { head: head('f'), review: delta([], ['[NEW-CORRECTNESS] 또 다른 지적']) }, comments);
    if (closed.out.failed !== 1 || closed.intents.length !== 0 || !closed.errors.includes('all r1 cores are closed'))
      return fail('every r1 core closed past the cap must be refused without a model call', { result: closed.out.results[0], intents: closed.intents.length, errors: closed.errors });
    if (!ledger(openRoot).some(r => r.kind === 'cap' && r.decision === 'r1-core-open') || !ledger(closedRoot).some(r => r.kind === 'cap' && r.decision === 'r1-core-closed'))
      return fail('cap answers not recorded', { open: ledger(openRoot), closed: ledger(closedRoot) });
    const last = join(closedRoot, 'review-results', 'pr-46224-555555555555.json');
    const row = JSON.parse(readFileSync(last, 'utf8'));
    row.verdict = 'warn';
    row.r1Gate.late = [{ text: 'A new write can lose data' }];
    writeFileSync(last, JSON.stringify(row));
    const confirm = await reviewRound(closedRoot, 46224, { head: head('e'), review: { reviewed: true, verdict: 'pass', mustFix: [], shouldFix: [] } }, comments);
    const release = confirm.out.results[0]?.reviewCapPolicy as { releasePath?: string } | undefined;
    if (confirm.saved?.verdict !== 'pass' || release?.releasePath !== 'late-finding-confirmation')
      return fail('a new head after a late warning must receive a confirmation', { result: confirm.out.results[0], errors: confirm.errors });
    const next = await reviewRound(closedRoot, 46224, { head: head('d'), review: verdictFail([CORE1]) }, comments);
    if (!next.errors.includes('all r1 cores are closed') || next.intents.length)
      return fail('the confirmation cannot release another round', next.out.results[0]);
    return { ok: true };
  } finally {
    if (prevTraffic === undefined) delete process.env.ELANOUS_TRAFFIC_SIGNAL; else process.env.ELANOUS_TRAFFIC_SIGNAL = prevTraffic;
    rmSync(openRoot, { recursive: true, force: true }); rmSync(closedRoot, { recursive: true, force: true });
  }
}

export async function runRequirement(): Promise<SimWorldScenarioOutcome> {
  const root = freshRoot('req');
  try {
    const r = await reviewRound(root, 46280, { head: head('9'), review: verdictFail([REQUIREMENT, REJECT]) }, []);
    const core = (r.saved?.r1Eval as { core?: Array<{ requirementReview?: boolean }> } | undefined)?.core;
    if (core?.length !== 1 || core[0]!.requirementReview !== true || !r.printed.includes('요구사항 재검토'))
      return fail('a contract/test conflict was not flagged for a requirement decision', { saved: r.saved?.r1Eval, printed: r.printed });
    return { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export async function runStatusEvent(): Promise<SimWorldScenarioOutcome> {
  const root = freshRoot('status');
  try {
    await reviewRound(root, 46299, { head: head('a'), review: verdictFail([CORE1, REJECT, SCENE]) }, []);
    await reviewRound(root, 46299, { head: head('b'), review: delta(['DELTA-FINDING 1: FIXED'], []) }, []);
    const p = loadR1EvalPolicy();
    const statusPath = join(root, p.status);
    if (!existsSync(statusPath)) return fail('status file not written', ledger(root));
    const s = JSON.parse(readFileSync(statusPath, 'utf8')) as Record<string, unknown>;
    // The reviewer said FAIL; the delta round recomputed «warn» (every r1 core FIXED, an edge still open) — the row keeps the reviewer's own verdict (#46362 terra r1 #4).
    const second = JSON.parse(readFileSync(join(root, 'review-results', `pr-46299-${head('b').slice(0, 12)}.json`), 'utf8')) as Record<string, unknown>;
    if (second.verdict !== 'warn' || (second.mustFix as string[]).length !== 0 || second.modelVerdict !== 'fail') return fail('modelVerdict is not the reviewer verdict', { verdict: second.verdict, modelVerdict: second.modelVerdict });
    if (s.cleared_prs !== 1 || s.fail_rounds_p90 !== 1 || s.edge_reject_ratio !== 0.5 || s.pre_land_security_waits !== null)
      return fail('status values', s);
    return { ok: true };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'REVIEW-R1-EVAL-ONCE', title: 'The first FAIL is evaluated once; later rounds only check the r1 cores; a new finding not tied to the change never blocks', run: runOnce },
  { id: 'REVIEW-R1-EVAL-ONCE-CAP', title: 'Past the round cap a round is admitted only while an r1 core is open', run: runCap },
  { id: 'REVIEW-R1-EVAL-ONCE-REQUIREMENT', title: 'An r1 core that conflicts with an existing test asks for a requirement decision', run: runRequirement },
  { id: 'REVIEW-R1-EVAL-ONCE-EVENT', title: 'The status file carries FAIL rounds p90 and the edge reject ratio', run: runStatusEvent },
];
