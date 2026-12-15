// GOAL-REVIEW-WAIVER-NO-CORE-DEMOTION-PROOF (0.4.16 P1 · OP 12-15 decision · found by LAND-REVIEW-FAIL-BLOCKS-AT-MERGE / #46583).
// 12-15 07:44 the review-waiver tick re-judged #45922 @7309ed18 with a second model («1 edge · 0 core»), lowered terra's only core
// must (a rule-unmatched claim: the declared refusal path was not exercised) and wrote DELEGATION:CROWN-1205-1143-OVER-STRICT · the
// head merged 07:57. OP 12-15: a reviewer's core must is never lowered by a re-judgment · the over-strict delegation covers the classes
// the policy rules decide (the other 148 waived heads of that day) · the single-PR land-one re-reads the gate like the train.
//   C1 / U1  the real waiver graph (runTriageTick: runReviewWaiver ⊕ shipped waiver ⊕ triage policies ⊕ the admission over the FAIL
//            and the waiver rows the tick writes): the 45922-shaped FAIL with a brain that answers «edge» → no re-judgment asked
//            (shipped: off) · triaged repair · 0 waiver rows · the gate stays review-fail · the refusal row names the reviewer and the
//            must. With the second judgment switched ON (a policy copy): the brain is asked and answers edge — the must still blocks
//            (`default+recheck-edge-not-lowered`) · 0 waiver rows · review-fail.
//   E1       an edge-only FAIL on another PR (rule-decided classes) is delegated · DELEGATION:CROWN-1205-1143-OVER-STRICT row · admitted.
//   C2       the real land-one entry (landOne: reservation ⊕ receipt ⊕ gate re-read ⊕ the land port): decided «land» on a PASS, a FAIL
//            saved before the run → no merge · rc 97 «review FAIL after decision» · classifyLandExit → review-must-fix · a FAIL saved
//            during the run's last preparation read (baselineDiff) → rc 97 · no merge · the same run with the PASS alone merges once.
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classifyLandExit, landOne, type LandDeps, type PrInfo } from '../../../land-graph/land-graph.js';
import { REVIEW_TRIAGE_POLICY_FILE } from '../../../land-graph/review-finding-triage.js';
import { createReviewIndex, loadReviewHoldPolicy, readReviewWaivers, reviewAdmission } from '../../../land-graph/review-hold.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as securityScenes } from './review-waiver-sec4-edge.js';
import { runTriageTick, type TriageSample } from '../supervisors/review-fail-auto-classify.js';
import { EDGE_ONLY, fakeBrain } from '../supervisors/review-triage-default-not-edge.js';

/** The 12-15 must, shape kept (a rule-unmatched claim about an unexercised refusal path · the reviewer tagged it core). */
const CORE_MUST = '쓰기 불가 원장 사례가 빠졌다: 시뮬레이션은 `ledger.json`을 디렉터리로 만들어 읽기 단계에서 실패시키므로, 읽기는 가능하지만 갱신은 실패하는 원장의 거절·미실행·원장 보존을 검증하지 못한다. 실제 CLI 경로에서 쓰기 실패를 합성해 이 세 결과를 확인하라.';
const DEMOTED: TriageSample = { pr: 45922, expect: 'repair', findings: [CORE_MUST] };

/** The second judgment switched on through a copy of the shipped triage policy (ELANOUS_REVIEW_TRIAGE_POLICY · restored after). */
async function withRecheckOn<T>(run: () => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'triage-recheck-on-'));
  const file = join(dir, 'review-finding-triage.yaml');
  const text = readFileSync(REVIEW_TRIAGE_POLICY_FILE, 'utf8');
  if (!/\nrecheck:\n {2}enabled: false\n/.test(text)) throw new Error('shipped triage policy: recheck.enabled is not false');
  writeFileSync(file, text.replace(/\nrecheck:\n {2}enabled: false\n/, '\nrecheck:\n  enabled: true\n'));
  const before = process.env.ELANOUS_REVIEW_TRIAGE_POLICY;
  process.env.ELANOUS_REVIEW_TRIAGE_POLICY = file;
  try { return await run(); } finally {
    if (before === undefined) delete process.env.ELANOUS_REVIEW_TRIAGE_POLICY; else process.env.ELANOUS_REVIEW_TRIAGE_POLICY = before;
    rmSync(dir, { recursive: true, force: true });
  }
}

async function waiverTick() {
  const shipped = await runTriageTick([DEMOTED, EDGE_ONLY], { recheckLlm: fakeBrain('edge', 2) });
  const on = await withRecheckOn(() => runTriageTick([DEMOTED], { recheckLlm: fakeBrain('edge', 1) }));
  const row = (r: typeof shipped, pr: number) => r.triagedRows.find(x => x.pr === pr) ?? {};
  const gate = (r: typeof shipped, pr: number) => { const a = r.admissionAfter.get(pr); return a ? (a.admit ? `admit:${a.via}` : a.cls) : null; };
  const named = (r: typeof shipped) => { const x = row(r, DEMOTED.pr); return x.reviewer === 'terra' && Array.isArray(x.blockingMust) && String(x.blockingMust[0]).startsWith('쓰기 불가 원장 사례가 빠졌다'); };
  return {
    observed: {
      shippedVerdict: shipped.verdict.get(DEMOTED.pr) ?? null, shippedRechecks: shipped.rechecks.length,
      shippedWaived: shipped.waived, shippedWaiverBy: shipped.waiverBy, shippedGate: gate(shipped, DEMOTED.pr), refusalNamesReviewerAndMust: named(shipped),
      edgeOnlyGate: gate(shipped, EDGE_ONLY.pr),
      onRechecked: on.rechecks.map(x => x.outcome), onRule: (on.triaged.get(DEMOTED.pr) ?? [])[0]?.rule ?? null,
      onVerdict: on.verdict.get(DEMOTED.pr) ?? null, onWaiverRows: on.waiverRows, onGate: gate(on, DEMOTED.pr), onRefusalNamed: named(on),
    },
    expected: {
      shippedVerdict: 'repair', shippedRechecks: 0,
      shippedWaived: [99014], shippedWaiverBy: ['DELEGATION:CROWN-1205-1143-OVER-STRICT'], shippedGate: 'review-fail', refusalNamesReviewerAndMust: true,
      edgeOnlyGate: 'admit:waiver',
      onRechecked: ['triage-recheck'], onRule: 'default+recheck-edge-not-lowered',
      onVerdict: 'repair', onWaiverRows: 0, onGate: 'review-fail', onRefusalNamed: true,
    },
  };
}

/** C2: one reserved land decision on the real landOne entry · the review store read by the real readers. */
async function landOneRun(root: string, saveFailBeforeRun: boolean, saveFailInBaseline = false) {
  const stateRoot = join(root, 'state'); const configRoot = join(root, 'config');
  mkdirSync(join(stateRoot, 'land-graph'), { recursive: true }); mkdirSync(join(configRoot, 'review-results'), { recursive: true });
  const n = 46590; const head = 'c'.repeat(40);
  const policy = loadReviewHoldPolicy();
  // the clearing review the decision rested on (an unclassified PASS: a classified row of the head would hide later legacy files)
  writeFileSync(join(configRoot, 'review-results', `pr-${n}-${head.slice(0, 12)}.json`), JSON.stringify({ pr: String(n), model: 'sim-reviewer', verdict: 'pass',
    securityFindings: [], mustFix: [], shouldFix: [], reviewed: true, invalid: false, headCommit: head, at: '2026-12-15T00:10:00.000Z' }));
  // the land graph decided «land» and reserved the run (its `landing` row)
  appendFileSync(join(stateRoot, 'land-graph', 'ledger.jsonl'), `${JSON.stringify({ at: '2026-12-15T00:11:00.000Z', mode: 'live', pr: n, head, event: 'landing' })}\n`);
  // between the decision and the merge: a second review saves FAIL · core must 1 (a different file name = a second review)
  const saveFail = () => writeFileSync(join(configRoot, 'review-results', `pr-${n}-${head.slice(0, 12)}0.json`), JSON.stringify({ pr: String(n), model: 'sim-reviewer-2',
    verdict: 'fail', findings: [{ text: CORE_MUST, class: 'core' }], securityFindings: [], mustFix: [CORE_MUST], shouldFix: [], reviewed: true, invalid: false, headCommit: head,
    at: '2026-12-15T00:12:00.000Z' }));
  if (saveFailBeforeRun) saveFail();
  const merged: number[] = [];
  const pr: PrInfo = { number: n, head, base: 'main', draft: false, state: 'OPEN', title: `Sim #${n}`, author: 'sim', files: ['src/sim/land-one.ts'] };
  const d = {
    stateRoot, mode: 'live',
    receipt: (_n: number, h: string) => ({ dir: join(stateRoot, 'green', `${n}-${h.slice(0, 12)}-sim`), head: h, host: 'sim', focused: [], rawDir: stateRoot }),
    prNow: async () => pr,
    reviewHold: (p: PrInfo) => reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
      pregateSecurity: { status: 'PASS', candidates: 0 }, postLand: true, now: Date.parse('2026-12-15T00:13:00Z'),
      reviews: createReviewIndex(configRoot, () => true)(p.number), waivers: readReviewWaivers(stateRoot, policy, p.number),
      carries: () => ({ same: false, unmeasured: false, reason: 'sim: one head' }) }, policy),
    // the run's last preparation read · `saveFailInBaseline` = the FAIL lands while it runs (after any earlier gate read)
    baselineDiff: () => { if (saveFailInBaseline) saveFail(); return null; },
    land: async (p: PrInfo) => { merged.push(p.number); return { rc: 0, text: 'OK sim merge' }; },
  } as unknown as LandDeps;
  const res = await landOne(d, n, head, { why: 'same-head receipt · sim' });
  return { merged, rc: res.rc, text: res.text, cls: classifyLandExit(res.rc, res.text) };
}

async function landOneCase(ctx: SimWorldScenarioContext) {
  const base = join(ctx.universeRoot, `land-one-${ctx.engine}-s${ctx.seed}`);
  const failed = await landOneRun(join(base, 'fail-after-decision'), true);
  const clean = await landOneRun(join(base, 'pass-only'), false);
  const inPrep = await landOneRun(join(base, 'fail-during-preparation'), false, true);
  return {
    observed: { failMerged: failed.merged, failRc: failed.rc, failNamed: failed.text.startsWith('REFUSE land-one: review FAIL after decision (review-fail)'),
      failCls: failed.cls, cleanMerged: clean.merged, cleanRc: clean.rc, inPrepMerged: inPrep.merged, inPrepRc: inPrep.rc },
    expected: { failMerged: [], failRc: 97, failNamed: true, failCls: 'review-must-fix', cleanMerged: [46590], cleanRc: 0, inPrepMerged: [], inPrepRc: 97 },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-WAIVER-NO-CORE-DEMOTION',
  title: 'A second model never lowers a reviewer core must into a delegated waiver · land-one re-reads the review gate before the merge',
  async run(ctx) {
    // The shared tick fixture creates its fake state below TMPDIR. Keep it inside this scene's universe.
    mkdirSync(ctx.universeRoot, { recursive: true });
    const oldTmp = process.env.TMPDIR;
    process.env.TMPDIR = ctx.universeRoot;
    try {
    const a = await waiverTick();
    const b = await landOneCase(ctx);
    const observed = { ...a.observed, ...b.observed };
    const expected = { ...a.expected, ...b.expected };
    const wrong = Object.keys(expected).filter(k => JSON.stringify((observed as Record<string, unknown>)[k]) !== JSON.stringify((expected as Record<string, unknown>)[k]));
    ctx.recorder.event('review.no-core-demotion', { observed });
    if (wrong.length) return { ok: false, reason: 'observed ≠ expected', diff: wrong.map(k => `${k}=${JSON.stringify((observed as Record<string, unknown>)[k])} (want ${JSON.stringify((expected as Record<string, unknown>)[k])})`).join(' · ').slice(0, 900) };
    const security = await securityScenes[0]!.run(ctx);
    if (!security.ok) return security;
    return { ok: true };
    } finally {
      if (oldTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = oldTmp;
    }
  },
}];
