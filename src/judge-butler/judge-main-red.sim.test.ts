// JUDGE-MAIN-RED-NOT-BLOCKING (11-30 10:40 · greens 0/h for an hour) — the butler refused four cells for reds main has too.
//   ① a receipt whose focused stage is red only on main-also failures (FOCUSED_PREEXISTING_ONLY · newFailures []) is «focused
//      exit 0»: the LLM layer may not refuse on the baseline clause · a PR sim test in that focused stage is the sim receipt
//   ② a scene red on main the same way (xfail = registered expect red · or a main baseline run on a commit without the PR, same
//      engine · verdict · observedReason) is no gap of the cell — it is routed to one «main 빨강» cell (main baseline only)
//   ③ a sim world summary JSON in the PR's comments binds like one on disk
//   ④ the world: «main 기존 빨강 3 · 이 PR 새 실패 0 → 서명 · main 빨강 칸 1» · seed 1–5 × legacy/graph
// Expectations are literals (rule 11).
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { assessCriterionForSign, isBaselineClause, loadJudgingSignPolicy } from '../kit/requirement-judge/sign-decision.js';
import { assessSimEvidence, loadSimEvidencePolicy, mainBaselineHead, simSummariesInText, simTestsInReceipt, type MainRedScene, type SimSummaryIn } from '../kit/requirement-judge/sim-evidence.js';
import type { PrCellBinding } from '../land-graph/cell-link.js';
import { runTick, type ButlerPorts, type ButlerView } from './body.js';
import type { CellIn, PrFacts } from './done-when.js';
import { BUTLER_SEAT, fileMemory } from './memory.js';
import { rng } from './sim.js';

const H1 = '1a'.repeat(20); const H2 = '2b'.repeat(20); const H3 = '3c'.repeat(20); const H4 = '4d'.repeat(20);
const M0 = 'e0'.repeat(20); const M1 = 'f1'.repeat(20);
type Engine = 'legacy' | 'graph';
const rec = (world: string, scenario: string, engine: Engine, seed: number, verdict: string, observedReason: string | null) =>
  ({ world, scenario, engine, seed, expected: verdict === 'xfail' ? 'red' : 'green', actual: verdict === 'pass' ? 'pass' : 'fail', verdict, diffFirstLine: null, observedReason, dir: 'd', wallMs: 1 });
const runs = (prefix: string, world: string, scene: string, verdictOf: (e: Engine, s: number) => string, reasonOf: (e: Engine, s: number) => string | null): SimSummaryIn[] =>
  [1, 2, 3, 4, 5].map(seed => ({ runId: `${prefix}-s${seed}-${scene}`, summary: { scenarios: (['legacy', 'graph'] as const).map(e => rec(world, scene, e, seed, verdictOf(e, seed), reasonOf(e, seed))) } })) as never;
const index = new Map([['SCN-A', 'w'], ['C5', 'capsule-events']]);
const policy = loadSimEvidencePolicy();
// 605d9906f5b9 (#51530) enforces 4f49c3a0f3 (#45768): registered scenes with a module require a sourceAt reader.
const sourceAt = (_head: string, path: string) => readFileSync(resolve(import.meta.dir, '../..', path), 'utf8');

describe('① focused red only on main-also failures = focused exit 0', () => {
  test('simTestsInReceipt: exit 1 with baseline newFailures [] counts · a head-only failure does not', () => {
    const files = ['src/ux-sim/sim-world/supervisors/outcome-check.test.ts', 'src/kit/x.ts'];
    const focused = ['src/ux-sim/sim-world/supervisors/outcome-check.test.ts', 'src/kit/x.test.ts'];
    expect(simTestsInReceipt(files, focused, { exit: 1 }, 1, policy, { mine: 1, newFailures: [] })).toEqual(['src/ux-sim/sim-world/supervisors/outcome-check.test.ts']);
    expect(simTestsInReceipt(files, focused, { exit: 1 }, 1, policy, { mine: 2, newFailures: ['x > new'] })).toEqual([]);
    expect(simTestsInReceipt(files, focused, { exit: 1 }, 1, policy)).toEqual([]);
  });
  test('isBaselineClause: the baseline restated is the baseline · a behavioural must is not', () => {
    const b = loadJudgingSignPolicy().baseline;
    expect(b).toEqual(['same-head receipt', 'focused exit 0']);
    expect(isBaselineClause('focused exit 0', b)).toBe(true);
    expect(isBaselineClause('#40920 merged to main · same-head receipt + focused exit 0 (판정 집사)', b)).toBe(true);
    expect(isBaselineClause('세 진입점의 checker 호출과 판정 기록 · focused exit 0', b)).toBe(false);
    expect(isBaselineClause('dead owner 없음', b)).toBe(false);
  });
  test('a cited «focused exit 0» gap on a data-loss-class PR signs with one rejected line', async () => {
    const evidence = [{ id: 'PR-1', text: JSON.stringify({ pr: 1, files: ['src/release-loop/checklist-door.ts'], receipt: { focusedExit: 1, focusedBaseline: { mine: 15, onMain: 15, newFailures: [] } } }) }];
    const d = await assessCriterionForSign({ cellId: 'CDL', criterion: '#1 merged to main · same-head receipt + focused exit 0 (판정 집사) · 필수: door 호출', evidence }, {
      decompose: async () => ({ trusted: true, requirements: [{ id: 'R1', text: '#1 merged to main · same-head receipt + focused exit 0 (판정 집사)', classification: 'must' }, { id: 'R2', text: '필수: door 호출', classification: 'must' }] }),
      judge: async () => ({ trusted: true, policyVersion: 't', requirements: [
        { id: 'R1', classification: 'must', fulfilled: false, gap: 'contradicted', clause: 'focused exit 0', evidenceIds: ['PR-1'], reason: 'The same-head receipt reports focusedExit 1' },
        { id: 'R2', classification: 'must', fulfilled: true, evidenceIds: ['PR-1'], reason: 'door' }] }),
    });
    expect(d.sign).toBe(true);
    expect(d.sign && d.notes.map(n => n.line)).toEqual(['리젝된 지적(기준선): «focused exit 0» — The same-head receipt reports focusedExit 1 · 기준선 = done-when 결정 판정(같은 head 영수 ⊕ focused · main 기존 빨강만이면 통과)']);
  });
});

describe('② main red the same way is no gap', () => {
  const prs = [{ pr: 2, head: H2, scenes: [] }];
  test('mainBaselineHead reads «main-<head12>» only', () => {
    expect(mainBaselineHead(`main-${M0.slice(0, 12)}-s1-SCN-A`, policy)).toBe('e0e0e0e0e0e0');
    expect(mainBaselineHead(`2-${H2.slice(0, 12)}-s1-SCN-A`, policy)).toBeNull();
    expect(mainBaselineHead('main-e0e0', policy)).toBeNull();
  });
  test('xfail on every seed and engine = registered red on main → met · basis expect-red', () => {
    const r = assessSimEvidence({ cellId: 'B', criterion: 'C5 seed 1~5', e4Line: null, prs }, { summaries: runs(`2-${H2.slice(0, 12)}`, 'capsule-events', 'C5', () => 'xfail', () => 'C5 gate-declined and pty axes unmeasured'), index, policy, sourceAt });
    expect(r.need).toBe('met');
    expect(r.need === 'met' && r.note).toBe('sim C5 main 기존 빨강 10(expect-red) — PR 새 실패 0');
    expect(r.need === 'met' && r.mainRed).toEqual([{ scene: 'C5', world: 'capsule-events', pr: 2, head: H2, verdicts: ['xfail'], reasons: ['C5 gate-declined and pty axes unmeasured'], basis: ['expect-red'] }]);
  });
  const red = runs(`2-${H2.slice(0, 12)}`, 'w', 'SCN-A', () => 'regression', () => 'not-mirror-before');
  const mainSame = runs(`main-${M0.slice(0, 12)}`, 'w', 'SCN-A', () => 'regression', () => 'not-mirror-before');
  test('regression · a main baseline without the PR shows the same verdict and reason → met', () => {
    const r = assessSimEvidence({ cellId: 'C', criterion: 'SCN-A', e4Line: null, prs }, { summaries: [...red, ...mainSame], index, policy, mainIndependent: m => m === 'e0e0e0e0e0e0' });
    expect(r.need === 'met' && r.note).toBe('sim SCN-A main 기존 빨강 10(main-e0e0e0e0e0e0) — PR 새 실패 0');
  });
  test('no baseline · a baseline carrying the PR · another reason · another engine → still the gap', () => {
    const why = '시뮬 영수 미충족 — 장면 SCN-A regression 10 (regression@legacy·s1 regression@graph·s1 regression@legacy·s2)';
    const gap = (summaries: SimSummaryIn[], indep?: (m: string) => boolean) => { const r = assessSimEvidence({ cellId: 'C', criterion: 'SCN-A', e4Line: null, prs }, { summaries, index, policy, ...(indep ? { mainIndependent: indep } : {}) }); return r.need === 'missing' ? r.why : r.need; };
    expect(gap(red, () => true)).toBe(why);
    expect(gap([...red, ...mainSame], () => false)).toBe(why);
    expect(gap([...red, ...mainSame])).toBe(why);
    expect(gap([...red, ...runs(`main-${M1.slice(0, 12)}`, 'w', 'SCN-A', () => 'regression', () => 'other-reason')], () => true)).toBe(why);
    expect(gap([...red, ...runs(`main-${M1.slice(0, 12)}`, 'w', 'SCN-A', e => (e === 'graph' ? 'pass' : 'regression'), () => 'not-mirror-before')], () => true)).toBe(why);
  });
  // SIM-RECEIPT-INFRA-ERROR-BLOCKS-SIGN: a runner failure (sandbox-failed · device not registered · recorder write failed) is verdict
  // infra-error with observedReason null on both sides — the old rule read that as «same red as main». Not measured ≠ red the same way.
  test('infra-error on the PR and on main (both reason null, even different causes) is never main red → still the gap', () => {
    const infra = (prefix: string) => runs(prefix, 'w', 'SCN-A', () => 'infra-error', () => null);
    const r = assessSimEvidence({ cellId: 'C', criterion: 'SCN-A', e4Line: null, prs }, { summaries: [...infra(`2-${H2.slice(0, 12)}`), ...infra(`main-${M0.slice(0, 12)}`)], index, policy, mainIndependent: () => true });
    expect(r.need).toBe('missing');
    // TC #299075: infrastructure failure is unmeasured, not a product regression.
    expect(r.need === 'missing' && r.why).toBe('시뮬 인프라 오류(측정 없음) — 장면 SCN-A 인프라 오류 10 (infra-error@legacy·s1 infra-error@graph·s1 infra-error@legacy·s2) — 측정 없음 · 회귀 아님');
    expect(r.need === 'missing' && r.infra).toEqual({ scenes: ['SCN-A'], records: 10 });
    // a registered xfail on the same scene still is main red (only infra-error lost the free pass)
    const x = assessSimEvidence({ cellId: 'C', criterion: 'SCN-A', e4Line: null, prs }, { summaries: runs(`2-${H2.slice(0, 12)}`, 'w', 'SCN-A', () => 'xfail', () => 'r'), index, policy });
    expect(x.need).toBe('met');
    // even a policy that lists infra-error as known red cannot launder it
    const lax = { ...policy, mainRed: { ...policy.mainRed, knownRedVerdicts: ['xfail', 'infra-error'] } };
    const l = assessSimEvidence({ cellId: 'C', criterion: 'SCN-A', e4Line: null, prs }, { summaries: infra(`2-${H2.slice(0, 12)}`), index, policy: lax });
    expect(l.need).toBe('missing');
  });
  test('infra-only blocks signing and mixed results preserve the measured regression gap', () => {
    const assess = (verdict: (e: Engine, s: number) => string) => assessSimEvidence(
      { cellId: 'C', criterion: 'SCN-A', e4Line: null, prs },
      { summaries: runs(`2-${H2.slice(0, 12)}`, 'w', 'SCN-A', verdict, () => null), index, policy },
    );
    const infra = assess(() => 'infra-error');
    expect(infra.need).toBe('missing');
    if (infra.need === 'missing') { expect(infra.why).toContain('인프라 오류 10'); expect(infra.why).not.toContain('regression'); expect(infra.infra).toEqual({ scenes: ['SCN-A'], records: 10 }); }
    const mixed = assess((e, s) => s === 1 ? (e === 'legacy' ? 'infra-error' : 'regression') : 'pass');
    expect(mixed.need).toBe('missing');
    if (mixed.need === 'missing') { expect(mixed.why).toBe('시뮬 영수 미충족 — 장면 SCN-A regression 1 (regression@graph·s1)'); expect(mixed.infra).toBeUndefined(); }
    expect(assess(() => 'pass').need).toBe('met');
    const mainRedPlusOneInfra = assess((e, s) => e === 'legacy' && s === 1 ? 'infra-error' : 'xfail');
    expect(mainRedPlusOneInfra.need).toBe('missing');
    if (mainRedPlusOneInfra.need === 'missing') {
      expect(mainRedPlusOneInfra.infra).toEqual({ scenes: ['SCN-A'], records: 1 });
      expect(mainRedPlusOneInfra.why).not.toContain('main red');
    }
  });
  test('known-red and passing measurements each clear the infra gap once the failed slot is retried', () => {
    for (const verdict of ['xfail', 'pass']) {
      const prefix = `2-${H2.slice(0, 12)}`;
      const initial = runs(prefix, 'w', 'SCN-A', (engine, seed) => engine === 'graph' && seed === 1 ? 'infra-error' : verdict, () => null);
      const input = { cellId: 'C', criterion: 'SCN-A', e4Line: null, prs };
      const gap = assessSimEvidence(input, { summaries: initial, index, policy });
      expect(gap.need === 'missing' && gap.infra).toEqual({ scenes: ['SCN-A'], records: 1 });
      const retry = { runId: `${prefix}-retry`, summary: { scenarios: [rec('w', 'SCN-A', 'graph', 1, verdict, null)] } } as SimSummaryIn;
      expect(assessSimEvidence(input, { summaries: [...initial, retry], index, policy }).need).toBe('met');
    }
  });
  for (const seed of [1, 5]) for (const engine of ['legacy', 'graph'] as const) for (const main of [false, true]) {
    test(`infra and regression at seed ${seed} ${engine} · main ${main}`, () => {
      const other = engine === 'legacy' ? 'graph' : 'legacy';
      const prRuns = runs(`2-${H2.slice(0, 12)}`, 'w', 'SCN-A', (e, s) => s === seed ? (e === engine ? 'infra-error' : 'regression') : 'pass', () => null);
      const baseline = main ? runs(`main-${M0.slice(0, 12)}`, 'w', 'SCN-A', () => 'infra-error', () => null) : [];
      const r = assessSimEvidence({ cellId: 'C', criterion: 'SCN-A', e4Line: null, prs }, { summaries: [...prRuns, ...baseline], index, policy, mainIndependent: () => true });
      expect(r.need).toBe('missing');
      if (r.need === 'missing') {
        expect(r.why).toBe(`시뮬 영수 미충족 — 장면 SCN-A regression 1 (regression@${other}·s${seed})`);
        expect(r.infra).toBeUndefined();
        expect(r.runs?.scenes).toEqual([{ world: 'w', scene: 'SCN-A' }]);
      }
    });
  }
});

describe('③ a sim world summary in a PR comment', () => {
  test('fenced JSON of schema sim-world.summary/1 is read · other blocks are not', () => {
    const one = { schema: 'sim-world.summary/1', runId: `2-${H2.slice(0, 12)}-s1-SCN-A`, scenarios: [rec('w', 'SCN-A', 'legacy', 1, 'pass', null)] };
    const text = `seed 1\n\`\`\`json\n${JSON.stringify(one)}\n\`\`\`\n\`\`\`\n{"schema":"other"}\n\`\`\`\n\`\`\`json\nnot json\n\`\`\``;
    expect(simSummariesInText(text).map(s => s.runId)).toEqual(['2-2b2b2b2b2b2b-s1-SCN-A']);
    expect(simSummariesInText(null)).toEqual([]);
  });
});

/** ④ the butler's own tick over a four-cell world: A focused preexisting-only (LLM cites «focused exit 0») · B scene C5 xfail ·
 *  C scene SM-GH-MIRROR-STALE-FALLBACK red on main before the PR (same reason) · D the same scene red with a reason main never had. */
async function world(seed: number, engine: Engine) {
  const r = rng(seed);
  const root = mkdtempSync(join(tmpdir(), `jb-main-red-${seed}-${engine}-`));
  const now = new Date('2026-11-30T01:40:00.000Z');
  const declares = (id: string): PrCellBinding => ({ declared: [id], title: [], branch: [], pipeline: [], selfDeclared: true, evidence: [] });
  const SM = 'SM-GH-MIRROR-STALE-FALLBACK';
  const cell = (id: string, pr: number, doneCriterion: string): CellIn => ({ id, title: id, status: 'yellow', owner: 'OP', evidence: `#${pr} merged`, doneCriterion, updatedAt: '2026-11-30T00:00:00.000Z', updatedBy: 'HAND-14' });
  const cells = new Map<string, CellIn>([
    ['CDL', cell('CDL', 40001, '#40001 merged to main · same-head receipt + focused exit 0 (판정 집사) · 필수: door 호출')],
    ['SCN', cell('SCN', 40002, '장면 C5 seed 1~5 × legacy/graph')],
    ['SMR', cell('SMR', 40003, `장면 ${SM} seed 1~5 × legacy/graph`)],
    ['NEW', cell('NEW', 40004, `장면 ${SM} seed 1~5 × legacy/graph`)],
  ]);
  const receipt = (head: string, focused: PrFacts['receipt']) => focused && { ...focused, head };
  const facts = new Map<number, PrFacts>([
    [40001, { pr: 40001, merged: true, landedHead: H1, files: ['src/release-loop/checklist-door.ts', 'src/kit/principles-lint/door.test.ts'], securityFindings: [], binding: declares('CDL'),
      receipt: receipt(H1, { head: H1, dir: 'PREGATE-GREEN/40001-1a1a1a1a1a1a-host-a', focusedFiles: 2, focused: { pass: 40, fail: 15 }, grade: 'L2', focusedExit: 1, focusedBaseline: { mine: 15, onMain: 15, newFailures: [] } }) }],
    ...([[40002, H2, 'SCN'], [40003, H3, 'SMR'], [40004, H4, 'NEW']] as const).map(([pr, h, id]) => [pr, { pr, merged: true, landedHead: h, files: [`src/f${pr}.ts`, `src/f${pr}.test.ts`], securityFindings: [], binding: declares(id),
      receipt: { head: h, dir: `PREGATE-GREEN/${pr}-${h.slice(0, 12)}-host-a`, focusedFiles: 1, focused: { pass: 9, fail: 0 }, grade: 'L2', focusedExit: 0 } }] as const),
  ]);
  const summaries: SimSummaryIn[] = [
    ...runs(`40002-${H2.slice(0, 12)}`, 'capsule-events', 'C5', () => 'xfail', () => 'C5 gate-declined and pty axes unmeasured'),
    ...runs(`40003-${H3.slice(0, 12)}`, 'smart-merge', SM, () => 'regression', () => 'not-mirror-before'),
    ...runs(`main-${M0.slice(0, 12)}`, 'smart-merge', SM, () => 'regression', () => 'not-mirror-before'),
    // D: green on every seed and engine but the one this world turns red with a reason main never showed
    ...runs(`40004-${H4.slice(0, 12)}`, 'smart-merge', SM, (e, s) => (e === engine && s === seed ? 'regression' : 'pass'), (e, s) => (e === engine && s === seed ? 'head-only-break' : null)),
  ].sort(() => r() - 0.5);
  const opened: Array<{ scene: string; basis: readonly string[]; from: string }> = [];
  const memory = fileMemory(root);
  const ports: ButlerPorts = {
    memory, merged: new Set([40001, 40002, 40003, 40004]),
    sign(id, evidence, expected, attribution) {
      const c = cells.get(id)!;
      if (c.status !== expected.status || c.evidence !== expected.evidence) throw new Error('snapshot moved');
      cells.set(id, { ...c, status: 'green', evidence, updatedBy: attribution.decidedBy });
    },
    readCell: id => cells.get(id) ?? null,
    freshFacts: c => new Map([...facts].filter(([pr]) => (c.evidence ?? '').includes(`#${pr}`))),
    decomposeCriterion: async (_id, text) => ({ trusted: true, requirements: text.includes('door 호출')
      ? [{ id: 'R1', text: '#40001 merged to main · same-head receipt + focused exit 0 (판정 집사)', classification: 'must' }, { id: 'R2', text: '필수: door 호출', classification: 'must' }]
      : [{ id: 'R1', text, classification: 'must' }] }),
    judgeCriterion: async input => ({ trusted: true, policyVersion: 'sim', requirements: input.requirements.map(q => q.id === 'R1' && q.text.includes('focused exit 0')
      ? { id: 'R1', classification: 'must' as const, fulfilled: false, gap: 'contradicted' as const, clause: 'focused exit 0', evidenceIds: ['PR-40001'], reason: 'The same-head receipt reports focusedExit 1' }
      : { id: q.id, classification: 'must' as const, fulfilled: true, evidenceIds: [input.evidence[0]!.id], reason: 'seeded' }) }),
    expireHolds: () => [],
    post: () => null, answerHand: () => null, escalateHand: () => null,
    simSummaries: () => summaries,
    simSourceAt: sourceAt,
    simMainIndependent: m => m === M0.slice(0, 12),
    openMainRed: (red: MainRedScene, from) => { opened.push({ scene: red.scene, basis: red.basis, from }); return `MAIN-RED-${red.scene}`; },
  };
  const view: ButlerView = { now, version: '0.4.1', cells: [...cells.values()], prFacts: facts, holds: [], blocks: [], hands: [] };
  const tick = await runTick(view, ports);
  return { tick, cells, opened };
}

describe('④ sim — «main 기존 빨강 3 · 이 PR 새 실패 0 → 서명 · main 빨강 칸 1» (seed 1–5 × legacy/graph)', () => {
  for (const seed of [1, 2, 3, 4, 5]) for (const engine of ['legacy', 'graph'] as const) {
    test(`seed ${seed} · ${engine}`, async () => {
      const { tick, cells, opened } = await world(seed, engine);
      expect([...tick.signed].sort()).toEqual(['CDL', 'SCN', 'SMR']);
      expect(tick.signRefused).toEqual([{ cell: 'NEW', why: `시뮬 영수 미충족 — 장면 SM-GH-MIRROR-STALE-FALLBACK regression 1 (regression@${engine}·s${seed})` }]);
      expect(opened).toEqual([{ scene: 'SM-GH-MIRROR-STALE-FALLBACK', basis: ['main-e0e0e0e0e0e0'], from: 'SMR' }]);
      expect(cells.get('CDL')!.updatedBy).toBe(BUTLER_SEAT);
      expect(cells.get('CDL')!.evidence).toContain('focused 40/15 preexisting-only (new 0 · 15 also red on main)');
      expect(cells.get('CDL')!.evidence).toContain('리젝된 지적(기준선): «focused exit 0»');
      expect(cells.get('SCN')!.evidence).toContain('sim C5 main 기존 빨강 10(expect-red) — PR 새 실패 0');
      expect(cells.get('SMR')!.evidence).toContain('sim SM-GH-MIRROR-STALE-FALLBACK main 기존 빨강 10(main-e0e0e0e0e0e0) — PR 새 실패 0');
      expect(cells.get('NEW')!.status).toBe('yellow');
    });
  }
});
