import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { classifyFinding, loadReviewTriagePolicy, parseReviewTriagePolicy, parseShortstat, recheckTargets, REVIEW_TRIAGE_POLICY_FILE, triageFindings, triageRationale, triageRepairReasons } from './review-finding-triage.js';
import { classifyFindings, loadReviewWaiverPolicy, runTriageRecheck } from './review-waiver.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadInterRoundPolicy, sameFinding } from '../kit/review-loop/inter-round.js';
import { SAMPLES_1212, SECURITY_ONLY } from '../ux-sim/sim-world/supervisors/review-fail-auto-classify.js';
import { EDGE_ONLY, fakeBrain, FULL_REREVIEW_45735, PRIOR_45735, RECHECK_EDGE_42908, SAMPLES_1214, UNMATCHED_46166 } from '../ux-sim/sim-world/supervisors/review-triage-default-not-edge.js';
import { CLAIM_47446, MUST_47446 } from '../ux-sim/sim-world/supervisors/GOAL-REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED-PROOF.js';

const policy = loadReviewTriagePolicy();

describe('REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE — terra FAIL findings are triaged by policy', () => {
  test('ten real 12-12 terra FAILs: delegate 4 · repair 5 · split 1 (#45305 unwired = core · #46224 r1 core #5)', () => {
    const got = SAMPLES_1212.map(s => [s.pr, triageFindings({ findings: s.findings }, policy).verdict]);
    expect(got).toEqual(SAMPLES_1212.map(s => [s.pr, s.expect]));
    const n = (v: string) => got.filter(([, x]) => x === v).length;
    expect([n('delegate'), n('repair'), n('split')]).toEqual([4, 5, 1]);
  });

  test('a security-4 text finding is post-landing: it never blocks by itself', () => {
    const t = triageFindings({ findings: SECURITY_ONLY.findings }, policy);
    expect(t.verdict).toBe('delegate');
    expect(t.findings[0]!.cls).toBe('security-post');
    // terra r1 #3: a secret finding whose effect also breaks the function (VM creation fails) keeps that effect as core.
    const mixed = triageFindings({ findings: SAMPLES_1212.find(s => s.pr === 45149)!.findings }, policy);
    expect(mixed.findings[0]!.cls).toBe('core');
  });

  test('a policy that makes security block is refused at load (12-07 21:5x)', () => {
    const text = readFileSync(REVIEW_TRIAGE_POLICY_FILE, 'utf8').replace('blocking: [core, unclassified]', 'blocking: [core, unclassified, security-post]');
    expect(text).toContain('blocking: [core, unclassified, security-post]');
    expect(() => parseReviewTriagePolicy(text)).toThrow(/security/);
  });

  test('three shapes: core defect = must · edge / scope / proof = rejected · big core = split', () => {
    expect(classifyFinding('같은 명령을 두 경로로 호출하면 동시에 실행된다.', policy).cls).toBe('core');
    // #46224 r1 core #5: an unwired claim (called only from tests · not connected to the real path) is a core defect of this PR.
    expect(classifyFinding('`f()`는 테스트에서만 호출되어 실제 경로에 연결되지 않는다.', policy).cls).toBe('core');
    expect(classifyFinding('나머지 단계는 미구현이므로 완료 조건을 충족하지 못한다.', policy).cls).toBe('scope-split');
    expect(classifyFinding('요청된 per-slug 장면을 추가하라.', policy).cls).toBe('proof-request');
    expect(classifyFinding('실패 원인이 로그에서 사라진다.', policy).cls).toBe('edge');
    expect(classifyFinding('E1 장면의 시드 결과가 제시되지 않았다.', policy).rule).toBe('contract-edge');
    const core = ['동시에 실행된다', '파일을 덮어쓴다', '요청이 영구 기아된다', '예외를 처리하지 않아 busy 상태로 남는다'];
    expect(triageFindings({ findings: core }, policy).verdict).toBe('split');
    // 출처: #45892 — sizes against graphs/policies/review-finding-triage.yaml split.max_files / max_lines · git --shortstat shape
    expect(triageFindings({ findings: core.slice(0, 1), size: { files: 40, lines: 3000 } }, policy).verdict).toBe('split');
    // 출처: #45892 — sizes against graphs/policies/review-finding-triage.yaml split.max_files / max_lines · git --shortstat shape
    expect(triageFindings({ findings: core.slice(0, 1), size: { files: 3, lines: 120 } }, policy).verdict).toBe('repair');
    // a repeated FAIL round splits the goal (no third round on the whole goal)
    // 출처: #45892 — sizes against graphs/policies/review-finding-triage.yaml split.max_files / max_lines · git --shortstat shape
    expect(triageFindings({ findings: core.slice(0, 1), size: { files: 3, lines: 120 }, failRounds: 2 }, policy).verdict).toBe('split');
    expect(triageFindings({ findings: ['요청된 장면을 추가하라.'], failRounds: 3 }, policy).verdict).toBe('delegate');
  });

  test('the delegate rationale tags every finding with a waiver class (classifyFindings reads it)', () => {
    const s = SAMPLES_1212.find(x => x.pr === 45736)!;
    const t = triageFindings({ findings: s.findings }, policy);
    const r = triageRationale(t, 'crown-1205-1143-over-strict', '2026-12-12T22:00:00Z');
    expect(r.text.startsWith('[review-over-strict]')).toBe(true);
    expect(classifyFindings(s.findings, { ...r }, loadReviewWaiverPolicy())).toEqual(t.findings.map(f => f.cls));
  });

  test('git shortstat parses into files ⊕ changed lines', () => {
    // 출처: #45892 — sizes against graphs/policies/review-finding-triage.yaml split.max_files / max_lines · git --shortstat shape
    expect(parseShortstat('3 files changed, 72 insertions(+), 3 deletions(-)')).toEqual({ files: 3, lines: 75 });
    // 출처: #45892 — sizes against graphs/policies/review-finding-triage.yaml split.max_files / max_lines · git --shortstat shape
    expect(parseShortstat('1 file changed, 2 deletions(-)')).toEqual({ files: 1, lines: 2 });
    expect(parseShortstat(null)).toBeNull();
  });
});

describe('REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE — the cell contract decides core vs edge (12-13 «코어 C 줄 · 엣지 E 줄»)', () => {
  const contract = { core: ['같은 키의 cron 작업은 한 번만 실행된다(중복 억제)'], edges: ['SIGTERM 을 무시하는 손자 프로세스가 남는 경우의 잠금 해제 창', '실제 cron-run 장기 실행 중 다른 키 진행'] };
  test('a finding outside the core families closer to an E line than to every C claim is edge · a C-line defect stays core', () => {
    expect(classifyFinding('`finish()`는 SIGTERM 을 무시하는 손자 프로세스가 남는 경우 잠금 해제 창에서 프로세스 그룹 종료를 거부한다.', policy, contract).rule).toBe('contract-edge-line');
    expect(classifyFinding('같은 키의 cron 작업이 두 경로로 동시에 실행된다(중복 억제 실패).', policy, contract).cls).toBe('core');
    // REVIEW-TRIAGE-DEFAULT-NOT-EDGE ③: a duplicate execution is the concurrency family — the E line sharing the words no longer
    // turns it into an edge (the E line lists a case the PR must hold).
    expect(familyOf(classifyFinding('`finish()`는 SIGTERM 을 무시하는 손자 프로세스가 남는 경우 잠금 해제 창에서 중복 실행이 된다.', policy, contract).rule)).toBe('concurrency');
  });
  test('round 1: an edge-only FAIL is delegated on its first round (no round-2 wait)', () => {
    expect(triageFindings({ findings: ['요청된 per-slug 장면을 추가하라.', '실패 원인이 로그에서 사라진다.'], failRounds: 1 }, policy).verdict).toBe('delegate');
  });
});

/** The core family of a `<class>#<rule>.<marker>` rule id (undefined = a plain rule / no rule). */
function familyOf(rule: string): string | undefined {
  const m = /#(\d+)\./.exec(rule);
  return m ? policy.rules[Number(m[1])]?.family : undefined;
}

describe('REVIEW-TRIAGE-DEFAULT-NOT-EDGE — the triage never delegates a finding no rule names (12-14 13:49 KST tick)', () => {
  const inter = loadInterRoundPolicy();
  const same = (a: string, b: string) => sameFinding(a, b, inter);
  const [weave, dr] = SAMPLES_1214 as [typeof SAMPLES_1214[number], typeof SAMPLES_1214[number]];

  test('① an unmatched finding is `unclassified` and blocks · the loader refuses a default that does not block', () => {
    const f = classifyFinding(UNMATCHED_46166.findings[0]!, policy);
    expect([f.cls, f.rule]).toEqual(['unclassified', 'default']);
    const t = triageFindings({ findings: UNMATCHED_46166.findings }, policy);
    expect(t.verdict).toBe('repair');
    expect(triageRepairReasons(t)[1]!.startsWith('unclassified: ')).toBe(true);
    const text = readFileSync(REVIEW_TRIAGE_POLICY_FILE, 'utf8');
    expect(() => parseReviewTriagePolicy(text.replace('default_class: unclassified', 'default_class: edge'))).toThrow(/default_class must be a blocking class/);
    expect(() => parseReviewTriagePolicy(text.replace('blocking: [core, unclassified]', 'blocking: [core]'))).toThrow(/default_class must be a blocking class/);
    expect(() => parseReviewTriagePolicy(text.replace('  keep: [security-post, scope-split, proof-request]', '  keep: [core]'))).toThrow(/carry_over.keep/);
    // the placeholder of an unparsed review stays non-blocking (no claim to repair) · an explicit edge rule still delegates.
    expect(classifyFinding('PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).', policy).cls).toBe('edge');
    expect(triageFindings({ findings: EDGE_ONLY.findings }, policy).verdict).toBe('delegate');
  });

  test('② a must carried from an earlier head is core — the «앞 지적» prefix, or the same claim on a full re-review', () => {
    // prefix: no rule names the claim (was `default` → edge) — carried → core.
    const carried = classifyFinding(`앞 지적(직전 head must #1): ${UNMATCHED_46166.findings[0]}`, policy);
    expect([carried.cls, carried.rule]).toEqual(['core', 'carry-over']);
    // a carried claim the contract would call edge (names only E1) is still core.
    const e1 = '지정 기간이 끝나도 E1 의 `holder` 판정이 바뀌지 않는다.';
    expect(classifyFinding(e1, policy).rule).toBe('contract-edge');
    expect(classifyFinding(`앞 지적(직전 head must #2): ${e1}`, policy).rule).toBe('carry-over');
    // keep: post-landing security · beyond this PR · an evidence request keep their class when carried.
    expect(classifyFinding('앞 지적(직전 head must #3): 토큰을 argv에 노출하므로 secret leak 가능성이 있다.', policy).cls).toBe('security-post');
    expect(classifyFinding('앞 지적(직전 head must #4): 나머지 단계는 미구현이므로 완료 조건을 충족하지 못한다.', policy).cls).toBe('scope-split');
    expect(classifyFinding('앞 지적(직전 head must #5): 요청된 per-slug 장면을 추가하라.', policy).cls).toBe('proof-request');
    // #46224 terra r1 #1: a PR-body subject naming a core family is that family (carried or not) · without one it stays periphery.
    expect(familyOf(classifyFinding('앞 지적(직전 head must #1): PR 본문은 잠금 없이 원장을 갱신해 경합이 발생한다', policy).rule)).toBe('concurrency');
    expect(familyOf(classifyFinding('PR 본문은 잠금 없이 원장을 갱신해 경합이 발생한다', policy).rule)).toBe('concurrency');
    expect(classifyFinding(SAMPLES_1212.find(x => x.pr === 45736)!.findings[0]!, policy).cls).toBe('proof-request');
    // full re-review: no prefix · the saved earlier head's must carries the same claim (review-inter-round sameFinding).
    const unmatched = FULL_REREVIEW_45735.findings[4]!;
    expect(classifyFinding(unmatched, policy, weave.contract, true).cls).toBe('core');
    const t = triageFindings({ findings: FULL_REREVIEW_45735.findings, contract: weave.contract, prior: { must: PRIOR_45735, same } }, policy);
    expect(t.verdict).toBe('split');
    expect(t.blocking.length).toBe(5);
    // a new claim that matches no earlier must is not carried.
    expect(triageFindings({ findings: EDGE_ONLY.findings, prior: { must: PRIOR_45735, same } }, policy).verdict).toBe('delegate');
  });

  test('③ the core families: concurrency · data loss · state transition · false success — named by the 13:49 findings', () => {
    const fam = (t: string) => familyOf(classifyFinding(t, policy).rule);
    expect(PRIOR_45735.map(fam)).toEqual(['false-success', 'concurrency', 'concurrency', 'data-loss', 'state-transition']);
    expect(dr.findings.map(fam)).toEqual(['concurrency', 'concurrency']);
    expect(fam('`src/market/template.ts`의 대상 존재 확인과 `renameSync(stage, target)` 사이에 다른 작업이 빈 대상 디렉터리를 만들면 덮어쓴다.')).toBe('concurrency');
    expect(fam('`review`는 상태를 저장한 뒤 우편 전송이 실패하면 원장과 실제 단계가 어긋난다.')).toBe('data-loss');
    expect(fam('느린 조회가 틱마다 예산을 소진하면 진행이 영구 중단될 수 있다.')).toBe('state-transition');
    // the PR's own test / lost diagnostic rules still come first (a test about a race is evidence · a lost log line is observation).
    expect(classifyFinding('새 시험은 동시 실행 경합을 재현하지 않는다.', policy).cls).toBe('proof-request');
    expect(classifyFinding('실패 원인이 로그에서 사라진다.', policy).cls).toBe('edge');
    // security-4 itself stays post-landing (대표 12-07 21:5x) — only its functional effect is core.
    expect(classifyFinding(SECURITY_ONLY.findings[0]!, policy).cls).toBe('security-post');
  });

  test('the 13:49 tick: #45735 (five carried) and #46210 (two races closer to E1) are not delegated — with their cell contracts', () => {
    const w = triageFindings({ findings: weave.findings, contract: weave.contract, prior: { must: PRIOR_45735, same } }, policy);
    expect([w.verdict, w.blocking.length]).toEqual(['split', 5]);
    const d = triageFindings({ findings: dr.findings, contract: dr.contract }, policy);
    expect([d.verdict, d.blocking.length]).toEqual(['repair', 2]);
    expect(d.findings.some(f => f.rule.startsWith('contract'))).toBe(false);
  });
});

describe('REVIEW-TRIAGE-DEFAULT-NOT-EDGE ① — an unmatched finding is judged once more (independent brain · fail-closed)', () => {
  const RULE = loadReviewWaiverPolicy().security4Rule!;
  const o = () => ({ root: mkdtempSync(join(tmpdir(), 'triage-recheck-')), now: new Date('2026-12-14T06:00:00Z') });

  test('REVIEW-WAIVER-NO-CORE-DEMOTION: the second judgment is off · even switched on, a second model\'s edge never lowers a reviewer core must', () => {
    // shipped: off (OP 12-15) — nothing is re-judged
    expect(policy.recheck.enabled).toBe(false);
    const u = triageFindings({ findings: RECHECK_EDGE_42908.findings }, policy);
    expect(recheckTargets(u.findings, policy)).toEqual([]);
    expect(triageFindings({ findings: RECHECK_EDGE_42908.findings, recheck: ['edge'] }, policy)).toMatchObject({ verdict: 'repair' });
    // switched on: the unmatched must is re-judged, but «edge» keeps it blocking (named on the rule) · «core» → core · none → blocks
    const on = { ...policy, recheck: { ...policy.recheck, enabled: true } };
    expect(recheckTargets(triageFindings({ findings: RECHECK_EDGE_42908.findings }, on).findings, on)).toEqual([0]);
    expect(triageFindings({ findings: RECHECK_EDGE_42908.findings, recheck: ['edge'] }, on)).toMatchObject({ verdict: 'repair' });
    expect(triageFindings({ findings: RECHECK_EDGE_42908.findings, recheck: ['edge'] }, on).findings[0]).toMatchObject({ cls: 'unclassified', rule: 'default+recheck-edge-not-lowered' });
    expect(triageFindings({ findings: RECHECK_EDGE_42908.findings, recheck: ['core'] }, on).findings[0]).toMatchObject({ cls: 'core', rule: 'recheck-core' });
    expect(triageFindings({ findings: RECHECK_EDGE_42908.findings, recheck: [null] }, on).verdict).toBe('repair');
    // another blocking finding (a core family · a carried must) → no second judgment at all, and a verdict handed in is ignored.
    const mixed = [...RECHECK_EDGE_42908.findings, SAMPLES_1214[1]!.findings[0]!];
    expect(recheckTargets(triageFindings({ findings: mixed }, on).findings, on)).toEqual([]);
    expect(triageFindings({ findings: mixed, recheck: ['edge', 'edge'] }, on).verdict).toBe('repair');
    const carried = [`앞 지적(직전 head must #1): ${UNMATCHED_46166.findings[0]}`];
    expect(triageFindings({ findings: carried, recheck: ['edge'] }, on).verdict).toBe('repair');
    // the loader keeps the second judgment honest.
    const text = readFileSync(REVIEW_TRIAGE_POLICY_FILE, 'utf8');
    expect(() => parseReviewTriagePolicy(text.replace('  edge_class: edge\n  core_class: core', '  edge_class: core\n  core_class: core'))).toThrow(/recheck.edge_class/);
    expect(() => parseReviewTriagePolicy(text.replace('  classes: [unclassified]', '  classes: [edge]'))).toThrow(/recheck.classes/);
    // #46224 terra r1 #3: no blocking class is left to a seat rationale (an unclassified finding the recheck could not clear blocks).
    expect(policy.personMayAnswer).toEqual([]);
    expect(() => parseReviewTriagePolicy(text.replace('person_may_answer: []', 'person_may_answer: [core]'))).toThrow(/person_may_answer/);
  });

  test('the recheck answer counts only from another, allowed family with one verdict ⊕ reason per finding — else every verdict null', async () => {
    const i = { pr: 42908, title: 't', files: ['src/x.ts'], reviewer: 'terra', findings: ['a', 'b', 'c'], targets: [0, 2], routes: policy.recheck.brainByReviewerFamily };
    // 대표 12-13: the shipped routes are agy / codex — never the Claude subscription route.
    expect(Object.values(policy.recheck.brainByReviewerFamily)).not.toContain('claude-acp');
    expect(() => parseReviewTriagePolicy(readFileSync(REVIEW_TRIAGE_POLICY_FILE, 'utf8').replace('codex: gemini-neon-acp', 'codex: claude-acp'))).toThrow(/claude-acp/);
    expect((await runTriageRecheck(i, null, fakeBrain('edge', 2), o())).refused).toContain('no independent brain policy');
    expect((await runTriageRecheck(i, RULE, null, o())).refused).toContain('independent LLM unavailable');
    expect((await runTriageRecheck({ ...i, reviewer: 'mystery-model' }, RULE, fakeBrain('edge', 2), o())).refused).toContain('reviewer family unknown');
    expect((await runTriageRecheck(i, RULE, fakeBrain('edge', 2, 'openai-codex/terra'), o())).refused).toContain("reviewer's own family");
    expect((await runTriageRecheck(i, RULE, fakeBrain('edge', 2, 'openrouter/z-ai/glm'), o())).refused).toContain('forbidden family');
    expect((await runTriageRecheck(i, RULE, fakeBrain('edge', 1), o())).refused).toContain('1 verdicts for 2 findings');
    const noReason = () => async () => ({ model: 'claude/opus', text: JSON.stringify({ verdicts: 'edge,core', reasons: 'only one', outcome: 'ok' }) });
    expect((await runTriageRecheck(i, RULE, noReason, o())).refused).toContain('no reason');
    const mixed = () => async () => ({ model: 'claude/opus', text: JSON.stringify({ verdicts: 'edge,core', reasons: 'gap || defect', outcome: 'ok' }) });
    const ok = await runTriageRecheck(i, RULE, mixed, o());
    expect(ok).toMatchObject({ refused: null, route: 'gemini-neon-acp', model: 'claude/opus', verdicts: ['edge', null, 'core'] });
    expect(ok.reasons).toEqual(['gap', '', 'defect']);
    // #46224 terra r1 #2: one malformed verdict refuses the whole batch.
    const odd = () => async () => ({ model: 'claude/opus', text: JSON.stringify({ verdicts: 'edge,maybe', reasons: 'gap || hm', outcome: 'ok' }) });
    const r = await runTriageRecheck(i, RULE, odd, o());
    expect(r.verdicts).toEqual([null, null, null]);
    expect(r.refused).toContain('«maybe»');
    // #46224 terra r2 #2: an empty item is malformed too («edge,,edge» for two findings is never two edges).
    const gap = () => async () => ({ model: 'claude/opus', text: JSON.stringify({ verdicts: 'edge,,edge', reasons: 'a || b || c', outcome: 'ok' }) });
    expect((await runTriageRecheck({ ...i, findings: ['a', 'b'], targets: [0, 1] }, RULE, gap, o())).verdicts).toEqual([null, null]);
    const trailing = () => async () => ({ model: 'claude/opus', text: JSON.stringify({ verdicts: 'edge,core,', reasons: 'a || b', outcome: 'ok' }) });
    expect((await runTriageRecheck(i, RULE, trailing, o())).refused).not.toBeNull();
  }, 60000);
});

describe('REVIEW-WAIVER-TICK-RESERVE (#45944 · absorbed) — the PR own evidence failing is not a core defect (12-13 10:4x sample)', () => {
  test('a lost warning is edge · a test list / scene rerun failing is proof · a broken YAML stays core', () => {
    expect(classifyFinding('호출자가 경고를 잃는다.', policy).cls).toBe('edge');
    expect(classifyFinding('테스트의 `SCENES`에는 없어 literal-list equality가 실패한다.', policy).cls).toBe('proof-request');
    expect(classifyFinding('같은 루트에서 장면을 재실행하면 기존 원장에 새 틱이 추가되어 실패한다.', policy).cls).toBe('proof-request');
    // production behaviour on the same words stays core
    expect(classifyFinding('프로덕션 입력 검증 단언이 실패하여 틱이 중단된다.', policy).cls).toBe('core');
    expect(classifyFinding('같은 루트에서 재실행하면 기존 설정을 덮어쓴다.', policy).cls).toBe('core');
    expect(familyOf(classifyFinding('같은 루트에서 장면을 재실행하면 기존 설정이 초기화된다.', policy).rule)).toBe('data-loss');
    expect(familyOf(classifyFinding('장면을 재실행하면 같은 작업이 동시에 실행된다.', policy).rule)).toBe('concurrency');
    expect(familyOf(classifyFinding('장면을 재실행하면 잠금이 영구히 남아 교착된다.', policy).rule)).toBe('state-transition');
    expect(classifyFinding('테스트 목록과 달리 운영 목록 검사가 실패한다.', policy).cls).toBe('core');
    expect(classifyFinding('시험의 `SCENES` 목록이 literal-list equality 에서 실패한다.', policy).cls).toBe('proof-request');
    // a lost warning with a functional failure is core
    expect(classifyFinding('경고를 전달하지 않아 작업이 실패한다.', policy).cls).toBe('core');
    expect(classifyFinding('`agent.yaml` 의 목록 들여쓰기로 YAML 구문이 깨진다.', policy).cls).toBe('core');
  });
});

describe('REVIEW-TRIAGE-DEFAULT-NOT-EDGE — saved review history that cannot be listed is unreadable (#46224 terra r4)', () => {
  test('readSavedRounds: no directory = nothing saved (0) · a path that is not a listable directory = unreadable (1)', async () => {
    const { readSavedRounds } = await import('../kit/review-loop/inter-round.js');
    const { writeFileSync } = await import('node:fs');
    const none = mkdtempSync(join(tmpdir(), 'rounds-none-'));
    expect(readSavedRounds(46224, none).unreadable).toBe(0);
    const bad = mkdtempSync(join(tmpdir(), 'rounds-bad-'));
    writeFileSync(join(bad, 'review-results'), 'not a directory');
    expect(readSavedRounds(46224, bad).unreadable).toBe(1);
  });
});

describe('REVIEW-TRIAGE-DEFAULT-NOT-EDGE — with an r1 evaluation a carried must is core only as an r1 core (OP 12-14 20:5x · r1 once)', () => {
  const core = '`loadDoctor` 는 첫 조건만 복사해 빈 큐에도 test-run 을 처방한다.';
  const rejected = '`notify()` 는 두 틱이 동시에 실행되면 알림 순서가 바뀔 수 있다.';
  const r1 = { isCore: (t: string) => t.includes('loadDoctor'), edgeCls: (t: string) => (t.includes('notify') ? 'edge' : null) };
  test('carried r1 core → core · carried rejected edge → its r1 class (never blocks) · not carried → the usual rules · no r1 → old rule', () => {
    expect(classifyFinding(`앞 지적(직전 head must #1): ${core}`, policy, null, false, r1)).toMatchObject({ cls: 'core', rule: 'carry-r1-core' });
    expect(classifyFinding(`앞 지적(직전 head must #2): ${rejected}`, policy, null, false, r1)).toMatchObject({ cls: 'edge', rule: 'carry-r1-edge' });
    // a carried late finding r1 never saw → r1_non_core_class
    expect(classifyFinding('앞 지적(직전 head must #3): 실패 시 같은 작업이 중복 실행된다.', policy, null, false, r1)).toMatchObject({ cls: 'edge', rule: 'carry-r1-edge' });
    expect(familyOf(classifyFinding(rejected, policy, null, false, r1).rule)).toBe('concurrency');
    expect(familyOf(classifyFinding(`앞 지적(직전 head must #2): ${rejected}`, policy).rule)).toBe('concurrency');
    const text = readFileSync(REVIEW_TRIAGE_POLICY_FILE, 'utf8');
    expect(() => parseReviewTriagePolicy(text.replace('r1_non_core_class: edge', 'r1_non_core_class: core'))).toThrow(/r1_non_core_class/);
  });

  test('readSavedRounds reads the hand door fields: the earliest r1Eval · the latest r1Gate.open', async () => {
    const { readSavedRounds } = await import('../kit/review-loop/inter-round.js');
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const root = mkdtempSync(join(tmpdir(), 'rounds-r1-')); mkdirSync(join(root, 'review-results'));
    const row = (head: string, at: string, extra: object) => writeFileSync(join(root, 'review-results', `pr-7-${head.slice(0, 12)}.json`),
      JSON.stringify({ pr: 7, reviewed: true, headCommit: head, at, verdict: 'fail', mustFix: [], ...extra }));
    row('a'.repeat(40), '2026-12-14T01:00:00Z', { r1Eval: { v: 1, pr: 7, head: 'a'.repeat(40), at: 'x', core: [{ text: 'C1' }], edges: [{ text: 'E1', cls: 'edge', disposition: 'reject' }] } });
    row('b'.repeat(40), '2026-12-14T02:00:00Z', { r1Eval: { v: 1, pr: 7, head: 'a'.repeat(40), at: 'x', core: [{ text: 'C1' }], edges: [] }, r1Gate: { open: ['C1'] } });
    row('c'.repeat(40), '2026-12-14T03:00:00Z', { r1Gate: { open: [] } });
    expect(readSavedRounds(7, root).r1).toEqual({ core: ['C1'], edges: [{ text: 'E1', cls: 'edge' }], open: [] });
    row('d'.repeat(40), '2026-12-14T04:00:00Z', { r1Eval: { v: 2, core: 'bad' } });
    expect(readSavedRounds(7, root).r1?.core).toEqual(['C1']);
    const none = mkdtempSync(join(tmpdir(), 'rounds-nor1-')); mkdirSync(join(none, 'review-results'));
    expect(readSavedRounds(7, none).r1).toBeNull();
  });
});

describe('R1-EDGE-JUDGEMENT-HONORED — the reviewer row is read before the engine label', () => {
  const HEAD = '5caaa995'.padEnd(40, 'a');
  const OLD = '4d377272'.padEnd(40, 'b');
  const CORE = '두 호출이 동시에 실행되어 같은 칸을 두 번 처리한다';
  const UNCLASSIFIED = '응답 순서가 바뀌면 화면의 마지막 줄이 기대와 다르다';
  const row = (lines: { cls: string; reason?: string }[], o: { head?: string; by?: string } = {}) => ({
    head: o.head ?? HEAD, by: o.by ?? 'NIGHT-SHEPHERD', lines,
  });

  test('an edge reason line delegates an engine core and records the reviewer row', () => {
    const t = triageFindings({
      findings: [CORE, UNCLASSIFIED],
      reviewer: row([{ cls: 'edge', reason: 'performance only — the duplicate call is the same result' }, { cls: 'edge', reason: 'display order is not a defect' }]),
      reviewerHead: HEAD,
    }, policy);
    expect(t.verdict).toBe('delegate');
    expect(t.findings.map(f => f.cls)).toEqual(['edge', 'edge']);
    expect(t.findings.every(f => f.rule === `reviewer-edge:${HEAD.slice(0, 12)}` && f.reviewerRow === HEAD.slice(0, 12))).toBe(true);
    expect(t.blocking).toEqual([]);
  });

  test('no reason, no reviewer row, or a row another seat wrote keeps the engine core', () => {
    const bare = triageFindings({ findings: [CORE], reviewer: row([{ cls: 'edge' }]), reviewerHead: HEAD }, policy);
    expect(bare.verdict).toBe('repair');
    expect(bare.findings[0]).toMatchObject({ cls: 'core', rule: 'core#6.3' });
    expect(bare.findings[0]?.reviewerRow).toBeUndefined();
    const missing = triageFindings({ findings: [CORE] }, policy);
    expect(missing.verdict).toBe('repair');
    expect(missing.findings[0]?.cls).toBe('core');
    const stranger = triageFindings({ findings: [CORE], reviewer: row([{ cls: 'edge', reason: 'performance only' }], { by: 'terra' }), reviewerHead: HEAD }, policy);
    expect(stranger.verdict).toBe('repair');
    expect(stranger.findings[0]?.rule).toBe('core#6.3');
  });

  test('a reviewer core holds, and a row for an older head is not used', () => {
    const hold = triageFindings({
      findings: [CORE],
      reviewer: row([{ cls: 'core', reason: 'this is a real race' }]),
      reviewerHead: HEAD,
    }, policy);
    expect(hold.verdict).toBe('repair');
    expect(hold.findings[0]?.cls).toBe('core');
    const stale = triageFindings({
      findings: [CORE],
      reviewer: row([{ cls: 'edge', reason: 'performance only' }], { head: OLD }),
      reviewerHead: HEAD,
    }, policy);
    expect(stale.verdict).toBe('repair');
    expect(stale.findings[0]?.rule).toBe('core#6.3');
  });

  test('an over-strict tag with no reviewer reason does not lower the engine core', () => {
    const tagged = triageFindings({
      findings: [`[over-strict] ${CORE}`],
      reviewer: row([{ cls: 'over-strict' }]),
      reviewerHead: HEAD,
    }, policy);
    expect(tagged.verdict).toBe('repair');
    expect(tagged.findings[0]?.cls).toBe('core');
    expect(tagged.findings[0]?.reviewerRow).toBeUndefined();
  });

  test('a security finding stays on its own path', () => {
    const secret = '토큰을 argv에 노출하므로 secret leak 가능성이 있다';
    const t = triageFindings({
      findings: [secret],
      reviewer: row([{ cls: 'edge', reason: 'not a real leak' }]),
      reviewerHead: HEAD,
    }, policy);
    expect(t.findings[0]?.cls).toBe('security-post');
    expect(t.findings[0]?.reviewerRow).toBeUndefined();
    expect(t.verdict).toBe('delegate');
  });
});

describe('REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED — a reviewer [core …] must is never lowered by a periphery marker (#47446)', () => {
  test('the #47446 must (label ⊕ the edge marker word «주석») is core · the bare claim still meets edge#14.0', async () => {
    expect(classifyFinding(MUST_47446, policy)).toMatchObject({ cls: 'core', rule: 'reviewer-core-label' });
    expect(classifyFinding(CLAIM_47446, policy).rule).toBe('edge#14.0');
    const t = triageFindings({ findings: [MUST_47446] }, policy);
    expect([t.verdict, t.blocking.length]).toEqual(['repair', 1]);
    // a contract E line sharing the words does not lower it either
    expect(classifyFinding(MUST_47446, policy, { core: ['C1 순수 이동 허용'], edges: ['E1 moveKey 문자열 주석 정규화 이동 오인 회귀시험'] }).cls).toBe('core');
  });

  test('a security class rule keeps its post-landing path · a reviewer-seat row with a reason may still lower the label', () => {
    const sec = SECURITY_ONLY.findings[0]!;
    expect(classifyFinding(`[core scene=x/Y] ${sec}`, policy).cls).toBe(classifyFinding(sec, policy).cls);
    const head = 'a'.repeat(40);
    const t = triageFindings({ findings: ['[core scene=x/Y] 로그 문구가 틀렸다.'], reviewer: { head, by: 'OP', lines: [{ cls: 'edge', reason: '문구만' }] }, reviewerHead: head }, policy);
    expect(t.verdict).toBe('delegate');
  });

  test('the section is required and must name a blocking class (fail closed)', () => {
    const text = readFileSync(REVIEW_TRIAGE_POLICY_FILE, 'utf8');
    expect(() => parseReviewTriagePolicy(text.replace(/\nreviewer_core_label:\n {2}class: core\n/, '\nreviewer_core_label:\n  class: edge\n'))).toThrow(/reviewer_core_label.class must be a blocking class/);
    expect(() => parseReviewTriagePolicy(text.replace(/\nreviewer_core_label:\n/, '\nreviewer_core_label_off:\n'))).toThrow(/reviewer_core_label section missing/);
  });
});

describe('REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED — carried with an r1 evaluation (#47468 r1)', () => {
  test('a re-raised [core …] must r1 never judged stays core · one r1 really rejected as edge keeps the r1 class', async () => {
    const carried = `앞 지적(직전 head must #1): ${MUST_47446}`;
    const unjudged = { isCore: () => false, edgeCls: () => null };
    expect(classifyFinding(carried, policy, null, true, unjudged)).toMatchObject({ cls: 'core', rule: 'reviewer-core-label' });
    expect(triageFindings({ findings: [carried], r1: unjudged }, policy).verdict).toBe('repair');
    const rejected = { isCore: () => false, edgeCls: () => 'edge' };
    expect(classifyFinding(carried, policy, null, true, rejected)).toMatchObject({ cls: 'edge', rule: 'carry-r1-edge' });
  });
});

describe('REVIEW-TRIAGE-CORE-LABEL-NOT-LOWERED — structured first · label anywhere · carried inherits (OP 12-17 #47468 r1 ⊕ neon)', () => {
  const PROOF = '장면을 추가하라. 시험은 실제 진입점을 검증하지 않는다.';
  test('a carried [core …] must whose words fall to a keep class (proof-request) is not lowered — no r1 needed', () => {
    expect(classifyFinding(PROOF, policy).cls).toBe('proof-request');
    const carried = `앞 지적(직전 head must #2): [core scene=x/Y] ${PROOF}`;
    expect(classifyFinding(carried, policy)).toMatchObject({ cls: 'core', rule: 'reviewer-core-label' });
    expect(triageFindings({ findings: [carried] }, policy).verdict).toBe('repair');
  });
  test('the label anywhere in the text counts · an r1 core (structured) is core without any label', () => {
    expect(classifyFinding(`1) [core scene=x/Y] ${PROOF}`, policy).cls).toBe('core');
    expect(classifyFinding(PROOF, policy, null, false, { isCore: () => true, edgeCls: () => null })).toMatchObject({ cls: 'core', rule: 'r1-core' });
  });
  test('a full re-review repeating a labelled earlier must without the label inherits its core-ness', () => {
    const earlier = `[core scene=x/Y] ${PROOF}`;
    const t = triageFindings({ findings: [PROOF], prior: { must: [earlier], same: () => true } }, policy);
    expect(t.findings[0]).toMatchObject({ cls: 'core', rule: 'carry-inherited-core' });
    expect(t.verdict).toBe('repair');
  });
  test('reviewer_core_label.markers: [] is refused at load', () => {
    const text = readFileSync(REVIEW_TRIAGE_POLICY_FILE, 'utf8');
    const empty = text.replace(/\nreviewer_core_label:\n {2}class: core\n {2}markers:\n(?: {4}#.*\n)*(?: {4}- .*\n)+/, '\nreviewer_core_label:\n  class: core\n  markers: []\n');
    expect(empty).toContain('markers: []');
    expect(() => parseReviewTriagePolicy(empty)).toThrow(/reviewer_core_label.markers must be non-empty/);
  });
});

describe('LAND-REPAIR-47468 — the carried [core …] must of #47468 is repaired through the policy file, never delegated', () => {
  test('the shipped policy keeps the label rule: the 47446 must → repair · label rule removed → delegate (the label decides)', () => {
    const carried = `앞 지적(직전 head must #1): ${MUST_47446}`;
    const t = triageFindings({ findings: [carried] }, policy);
    expect(t.verdict).toBe('repair');
    expect(t.findings[0]).toMatchObject({ cls: 'core', rule: 'reviewer-core-label' });
    const noLabel = readFileSync(REVIEW_TRIAGE_POLICY_FILE, 'utf8').replace("'\\[core\\b'", "'\\[no-such-label\\b'");
    expect(noLabel).not.toBe(readFileSync(REVIEW_TRIAGE_POLICY_FILE, 'utf8'));
    expect(triageFindings({ findings: [MUST_47446] }, policy).verdict).toBe('repair');
    expect(triageFindings({ findings: [MUST_47446] }, parseReviewTriagePolicy(noLabel)).verdict).toBe('delegate');
  });
});
