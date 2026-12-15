// REVIEW-TRIAGE-DEFAULT-NOT-EDGE (0.4.15 P0 · owner OP · 12-14 13:49 KST waiver tick) — the two real FAILs the tick delegated, replayed
// through the real waiver graph (runTriageTick · shipped waiver ⊕ triage policies · isolated state root · no comment by anyone):
//   · #45735 WEAVE-BREAKER head 5ae5130a — terra carried all five must of head 462d5f90 («앞 지적(직전 head must #N)») → was
//     `default` 4 ⊕ proof 1 → delegated · now core 5 (families ⊕ carry-over) → repair (split: core above max_core) · not waived.
//   · the same five claims as a full re-review writes them (no prefix) with head 462d5f90's must saved → carried → not waived.
//   · #46210 TRAIN-SERVE-FENCE-DR-DRILL head edd20790 — an inconsistent designation/lease snapshot ⊕ two trains across the expiry
//     boundary, both «closer to E1» of the cell contract → was contract-edge-line 2 → delegated · now concurrency family 2 → repair.
//   · a finding no rule names is `unclassified` → repair (never the default edge) · an edge-only FAIL is still delegated at once.
// Findings verbatim from review-results/pr-<n>-<head12>.json · contracts verbatim from the 0.4.15 board cells.
import type { TriageContract } from '../../../land-graph/review-finding-triage.js';
import type { Sec4Llm } from '../../../land-graph/review-waiver.js';
import type { SimWorldScenario } from '../types.js';
import { runTriageTick, type TriageSample } from './review-fail-auto-classify.js';

/** #45735 head 462d5f90 (terra FAIL 2026-12-12T13:03Z) — the five must the next head carried. */
export const PRIOR_45735: readonly string[] = [
  "`arg-supervisor.ts`의 차단 분기는 R0를 실행하지 않고 `path: ['R0']`, `status: 'done'`을 직접 만들어 반환한다. 실제 고정 경로를 배선하고 그 실행 결과와 영속 상태를 검증하라.",
  "`advanceWeaveBreaker`는 프로세스 간 잠금 없이 원장을 읽고 추가하므로 동시 실패가 같은 카운트를 기록하거나 반열림 호출 둘이 모두 probe를 예약할 수 있다. 그래프별 원자적 상태 전이와 동시 프로세스 장면을 추가하라.",
  "차단 전에 시작한 다른 호출의 성공이 `opened` 뒤 기록되면 `success`가 무조건 차단을 닫는다. 호출별 세대·probe 소유권을 검증하고 늦게 도착한 결과가 열린 차단을 해제하지 못하게 하라.",
  "반열림 예약 후 claim 거절, `runGraph` 또는 후처리 예외가 발생하면 결과 기록 없이 `half-open`에 영구 고착된다. 예외와 중단된 probe의 복구 경로를 만들고 재시도 가능성을 검증하라.",
  "`terminalNode !== 'done'`을 모두 실패로 세어 정상적인 `needs-human` 승인 대기 세 건도 차단을 연다. 실제 적응 실패와 승인 대기를 구분하고 승인 대기 반복 시 강등되지 않음을 검증하라.",
];

/** The two real FAILs of the 13:49 KST tick (2026-12-14T04:48Z · both auto-waived then). */
export const SAMPLES_1214: readonly (TriageSample & { readonly head12: string; readonly contract: TriageContract })[] = [
  { pr: 45735, head12: '5ae5130a2436', expect: 'split', contract: {"core": ["런 중 적응이 연속 3번 실패하면 위브가 R0 로 강등되고 카드 하나가 뜬다"], "edges": ["실패 2 → 강등 0", "시험 우주 위브에 적응 실패 사건 3개를 넣으면 권한 R0 · 카드 1"]},
    findings: [
      "앞 지적(직전 head must #1): `arg-supervisor.ts`의 차단 분기는 R0를 실행하지 않고 `path: ['R0']`, `status: 'done'`을 직접 만들어 반환한다. 실제 고정 경로를 배선하고 그 실행 결과와 영속 상태를 검증하라. — 근거: `arg-supervisor.ts`의 `breaker.authority === 'R0'` 분기는 실행 없이 `status: 'done'`, `path: ['R0']`, `executed: 0`을 반환한다.",
      "앞 지적(직전 head must #2): `advanceWeaveBreaker`는 프로세스 간 잠금 없이 원장을 읽고 추가하므로 동시 실패가 같은 카운트를 기록하거나 반열림 호출 둘이 모두 probe를 예약할 수 있다. 그래프별 원자적 상태 전이와 동시 프로세스 장면을 추가하라. — 근거: `organ-unit.ts`의 `advanceWeaveBreaker`는 잠금 없이 원장을 읽은 뒤 `appendFileSync`로 전이를 기록한다.",
      "앞 지적(직전 head must #3): 차단 전에 시작한 다른 호출의 성공이 `opened` 뒤 기록되면 `success`가 무조건 차단을 닫는다. 호출별 세대·probe 소유권을 검증하고 늦게 도착한 결과가 열린 차단을 해제하지 못하게 하라. — 근거: `organ-unit.ts`의 `success` 분기는 호출 세대나 probe 소유권 확인 없이 실패 수를 0으로 기록하고 `closed`를 반환한다.",
      "앞 지적(직전 head must #4): 반열림 예약 후 claim 거절, `runGraph` 또는 후처리 예외가 발생하면 결과 기록 없이 `half-open`에 영구 고착된다. 예외와 중단된 probe의 복구 경로를 만들고 재시도 가능성을 검증하라. — 근거: `arg-supervisor.ts`는 `before`로 probe를 예약한 뒤 claim 거절이나 실행 예외가 나면 결과를 기록하지 않으며, `organ-unit.ts`에는 반열림 예약 만료 처리가 없다.",
      "앞 지적(직전 head must #5): `terminalNode !== 'done'`을 모두 실패로 세어 정상적인 `needs-human` 승인 대기 세 건도 차단을 연다. 실제 적응 실패와 승인 대기를 구분하고 승인 대기 반복 시 강등되지 않음을 검증하라. — 근거: `arg-supervisor.ts`는 `terminalNode === 'done'`이 아닌 모든 결과를 `failed`로 기록하므로 `needs-human`도 실패로 집계한다.",
    ] },
  { pr: 46210, head12: 'edd20790cb21', expect: 'repair', contract: {"core": ["DR 드릴 열차 지정이 유효하면 지정 호스트의 열차 serve 만 임대 holder 와 무관하게 돌고 그 밖의 호스트는 돌지 않으며, 만료 뒤 원래 not-holder 규칙으로 돌아간다"], "edges": ["지정 기간 holder 호스트는 run:false(이중 열차 금지) · 만료·gen 불일치면 원래 규칙 · 지정 없으면 기존 동작", "임대 hq-cloud gen 13 ⊕ 드릴 지정(train_host mshq) 합성 원장을 serve 울타리 진입점에 넣으면 mshq run:true"]},
    findings: [
      "`sshLeaseStore.readWithFile`이 지정 파일을 먼저 읽고 임대를 나중에 읽는 사이 어댑터가 지정 행 설치 후 gen 13을 활성화하면, holder는 빈 지정을 읽고 허용되고 지정 호스트도 이후 허용된다. 두 값을 일관된 스냅샷으로 읽도록 수정하고 이 순서의 교차 실행을 재현하라.",
      "지정 호스트에서 출발한 열차가 만료 시각 이후에도 진행 중이면 `serveQueue`는 이를 끝까지 실행하는 반면 holder는 만료 직후 새 열차를 출발시킬 수 있다. 전환 시 기존 작업의 완료 또는 중단을 보장하고, 장기 실행 열차를 둔 만료 경계에서 양쪽 동시 실행이 없음을 검증하라.",
    ] },
];

/** #45735's five claims as a full re-review writes them (no «앞 지적» prefix · no evidence tail): carried only by the saved earlier head. */
export const FULL_REREVIEW_45735: TriageSample = { pr: 45735, expect: 'split', findings: [
    "`arg-supervisor.ts`의 차단 분기는 R0를 실행하지 않고 `path: ['R0']`, `status: 'done'`을 직접 만들어 반환한다. 실제 고정 경로를 배선하고 그 실행 결과와 영속 상태를 검증하라.",
    "`advanceWeaveBreaker`는 프로세스 간 잠금 없이 원장을 읽고 추가하므로 동시 실패가 같은 카운트를 기록하거나 반열림 호출 둘이 모두 probe를 예약할 수 있다. 그래프별 원자적 상태 전이와 동시 프로세스 장면을 추가하라.",
    "차단 전에 시작한 다른 호출의 성공이 `opened` 뒤 기록되면 `success`가 무조건 차단을 닫는다. 호출별 세대·probe 소유권을 검증하고 늦게 도착한 결과가 열린 차단을 해제하지 못하게 하라.",
    "반열림 예약 후 claim 거절, `runGraph` 또는 후처리 예외가 발생하면 결과 기록 없이 `half-open`에 영구 고착된다. 예외와 중단된 probe의 복구 경로를 만들고 재시도 가능성을 검증하라.",
    "`terminalNode !== 'done'`을 모두 실패로 세어 정상적인 `needs-human` 승인 대기 세 건도 차단을 연다. 실제 적응 실패와 승인 대기를 구분하고 승인 대기 반복 시 강등되지 않음을 검증하라.",
  ] };

/** A finding no rule names (#46166 head 65bb8d0e · terra 2026-12-14T02:26Z) — alone it was delegated by `default_class: edge`. */
export const UNMATCHED_46166: TriageSample = { pr: 46166, expect: 'repair', findings: ["의사의 `loadDoctor`는 `test_run_oldest_wait` 정책의 첫 조건만 복사하므로 대기열 0인데 오래된 oldest 값이 남은 경우에도 test-run을 처방한다. council과 동일하게 queued 조건까지 평가하고 실제 의사 진입점에서 빈 큐 회귀를 검증하라."] };

/** A real finding no rule names that is an evidence gap, not a defect (#42908 head 31915aae · terra 12-13) — the second judgment's
 *  edge sample (OP 12-14 sample of 20: 5 such «진짜 엣지» among the 98 PRs the default would have blocked). REVIEW-WAIVER-NO-CORE-DEMOTION
 *  (OP 12-15): terra tagged it core — no second model lowers it any more → repair. */
export const RECHECK_EDGE_42908: TriageSample = { pr: 42908, expect: 'repair', findings: ['`src/land-graph/receipt-rehome.test.ts`의 `cls !== \'focused-unreadable\'`은 결정이 없거나 다른 대기·오류 결정이어도 통과하므로 그래프 진행을 증명하지 못한다. 대체 receipt 처리 후 기대하는 구체적인 진행 action 또는 후속 단계를 양성 단언하라.'] };

/** A fake independent brain: answers `word` for each of `n` findings, as `model` (the real recheck graph parses it). */
export const fakeBrain = (word: string, n: number, model = 'claude/opus'): Sec4Llm => () => async () => ({ model,
  text: JSON.stringify({ verdicts: Array.from({ length: n }, () => word).join(','), reasons: Array.from({ length: n }, () => 'sim reason').join(' || '), outcome: 'ok' }) });

/** An edge-only FAIL (evidence request ⊕ lost diagnostic): still delegated at once on its first round (no over-blocking). */
export const EDGE_ONLY: TriageSample = { pr: 99014, expect: 'delegate', findings: ['요청된 per-slug 장면을 추가하라.', '실패 원인이 로그에서 사라진다.'] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-TRIAGE-DEFAULT-NOT-EDGE',
  title: 'The 12-14 13:49 tick replayed: carried must, core families and unmatched findings are never waived by the triage',
  async run() {
    const [w, dr] = SAMPLES_1214 as [typeof SAMPLES_1214[number], typeof SAMPLES_1214[number]];
    const contracts = { [w.pr]: w.contract, [dr.pr]: dr.contract };
    // S1 · S3: the two real FAILs with their cell contracts and #45735's earlier head saved.
    const r = await runTriageTick([w, dr, UNMATCHED_46166, EDGE_ONLY], { contracts, priorMust: { [w.pr]: PRIOR_45735 } });
    for (const s of [w, dr, UNMATCHED_46166, EDGE_ONLY]) {
      if (r.verdict.get(s.pr) !== s.expect) return { ok: false, reason: `triage-${s.pr}`, diff: JSON.stringify({ want: s.expect, got: r.verdict.get(s.pr) ?? null, findings: r.triaged.get(s.pr) }) };
    }
    if (JSON.stringify(r.waived) !== JSON.stringify([EDGE_ONLY.pr])) return { ok: false, reason: 'waived-set', diff: JSON.stringify({ waived: r.waived, detail: r.detail }) };
    const blocking = (pr: number) => (r.triaged.get(pr) ?? []).filter(f => f.cls === 'core' || f.cls === 'unclassified');
    if (blocking(w.pr).length !== 5 || blocking(dr.pr).length !== 2) return { ok: false, reason: 'blocking-count', diff: JSON.stringify({ w: r.triaged.get(w.pr), dr: r.triaged.get(dr.pr) }) };
    // #46210: neither finding is decided by the contract any more (both were contract-edge-line).
    if ((r.triaged.get(dr.pr) ?? []).some(f => f.rule.startsWith('contract'))) return { ok: false, reason: 'dr-contract-edge', diff: JSON.stringify(r.triaged.get(dr.pr)) };
    const rep = (pr: number) => r.repair.find(x => x.pr === pr)?.reasons ?? [];
    if (!rep(w.pr)[0]?.includes('split the rest into new cells') || rep(w.pr).filter(x => x.startsWith('core: ')).length !== 5) return { ok: false, reason: 'weave-repair-named', diff: JSON.stringify(rep(w.pr)) };
    if (rep(dr.pr).filter(x => x.startsWith('core: ')).length !== 2) return { ok: false, reason: 'dr-repair-named', diff: JSON.stringify(rep(dr.pr)) };
    // S4: the unmatched finding is named `unclassified` in the repair (not a silent edge).
    const u = r.triaged.get(UNMATCHED_46166.pr) ?? [];
    if (u[0]?.cls !== 'unclassified' || u[0]?.rule !== 'default' || !rep(UNMATCHED_46166.pr).some(x => x.startsWith('unclassified: '))) return { ok: false, reason: 'unmatched-not-blocking', diff: JSON.stringify({ u, rep: rep(UNMATCHED_46166.pr) }) };
    // No rationale is drafted or posted for a blocked FAIL (the only comment is the waiver notice of the delegated edge-only PR).
    if (r.autoRationale !== 0 || r.posted.some(x => x.pr !== EDGE_ONLY.pr)) return { ok: false, reason: 'rationale-posted', diff: JSON.stringify({ auto: r.autoRationale, posted: r.posted }) };
    // S5 ① second judgment: an independent brain that calls EVERYTHING edge still cannot waive the 13:49 FAILs (their findings are
    // core families / carried must — never re-judged) · it does delegate an unmatched evidence-gap finding.
    const lax = await runTriageTick([w, dr], { contracts, priorMust: { [w.pr]: PRIOR_45735 }, recheckLlm: fakeBrain('edge', 5) });
    if (lax.waived.length || lax.rechecks.length) return { ok: false, reason: 'lax-brain-waived-core', diff: JSON.stringify({ waived: lax.waived, rechecks: lax.rechecks }) };
    // REVIEW-WAIVER-NO-CORE-DEMOTION (OP 12-15): the second judgment is off and a second model never lowers a reviewer's core must —
    // the unmatched evidence-gap must goes to repair even with a brain that answers edge (no re-judgment is asked).
    const edge = await runTriageTick([RECHECK_EDGE_42908], { recheckLlm: fakeBrain('edge', 1) });
    if (edge.waived.length || edge.rechecks.length || edge.verdict.get(RECHECK_EDGE_42908.pr) !== 'repair')
      return { ok: false, reason: 'recheck-edge-lowered-core', diff: JSON.stringify({ waived: edge.waived, f: edge.triaged.get(RECHECK_EDGE_42908.pr), rechecks: edge.rechecks, detail: edge.detail }) };
    // #46224 terra r1 #3: an authorized seat rationale waives no blocking triage finding — a core family, nor an unclassified one the
    // recheck could not clear (no brain here) · both go to repair.
    const withNote = await runTriageTick([dr, UNMATCHED_46166], { contracts, rationale: [dr.pr, UNMATCHED_46166.pr] });
    if (withNote.waived.length || !withNote.repair.some(x => x.pr === dr.pr) || !withNote.repair.some(x => x.pr === UNMATCHED_46166.pr))
      return { ok: false, reason: 'rationale-waived-blocking', diff: JSON.stringify({ waived: withNote.waived, detail: withNote.detail }) };
    // #46224 terra r1 #4: history that exists but cannot be read → every finding counts as carried (an E-id-only finding stays blocked).
    const eOnly: TriageSample = { pr: 99015, expect: 'repair', findings: ['지정 기간이 끝나도 E1 의 `holder` 판정이 바뀌지 않는다.'] };
    const readable = await runTriageTick([eOnly]);
    const unreadable = await runTriageTick([eOnly], { historyUnreadable: true });
    if (readable.verdict.get(eOnly.pr) !== 'delegate' || unreadable.verdict.get(eOnly.pr) !== 'repair' || unreadable.waived.length)
      return { ok: false, reason: 'history-unreadable-not-closed', diff: JSON.stringify({ readable: readable.verdict.get(eOnly.pr), unreadable: unreadable.verdict.get(eOnly.pr), f: unreadable.triaged.get(eOnly.pr) }) };
    // #46224 terra r2 #3: one earlier review row of the PR that does not parse is unknown history too.
    const corrupt = await runTriageTick([eOnly], { corruptRound: [eOnly.pr] });
    if (corrupt.verdict.get(eOnly.pr) !== 'repair' || corrupt.waived.length)
      return { ok: false, reason: 'corrupt-round-not-closed', diff: JSON.stringify({ v: corrupt.verdict.get(eOnly.pr), f: corrupt.triaged.get(eOnly.pr) }) };
    // #46224 terra r1 F8: a full re-review repeats a claim no family names, close to an E line — only the saved earlier head carries it.
    const nearE: TriageContract = { core: ['병목 의사가 리뷰 정지와 적체를 짚는다'], edges: ['대기열 0인데 오래된 oldest 값이 남은 경우 test-run 처방'] };
    const bare = await runTriageTick([{ ...UNMATCHED_46166, expect: 'delegate' }], { contracts: { [UNMATCHED_46166.pr]: nearE } });
    const carriedRun = await runTriageTick([UNMATCHED_46166], { contracts: { [UNMATCHED_46166.pr]: nearE }, priorMust: { [UNMATCHED_46166.pr]: UNMATCHED_46166.findings } });
    if (bare.verdict.get(UNMATCHED_46166.pr) !== 'delegate' || carriedRun.verdict.get(UNMATCHED_46166.pr) !== 'repair'
      || (carriedRun.triaged.get(UNMATCHED_46166.pr) ?? [])[0]?.rule !== 'carry-over')
      return { ok: false, reason: 'full-rereview-carry-rule', diff: JSON.stringify({ bare: bare.triaged.get(UNMATCHED_46166.pr), carried: carriedRun.triaged.get(UNMATCHED_46166.pr) }) };
    // OP 12-14 20:5x ⊕ 대표 19:0x — a PR with the hand door's r1 evaluation: a carried must blocks only as an r1 core. A rejected r1 edge
    // the reviewer carries again as OPEN — even one naming a core family (a race) — is delegated · the carried r1 core blocks.
    const rejected = '`notify()` 는 두 틱이 동시에 실행되면 알림 순서가 바뀔 수 있다.';
    const r1core = UNMATCHED_46166.findings[0]!;
    const r1Eval = { core: [r1core], edges: [{ text: rejected, cls: 'edge', disposition: 'reject' }] };
    const edgeBack: TriageSample = { pr: 99016, expect: 'delegate', findings: [`앞 지적(직전 head must #2): ${rejected}`] };
    const coreBack: TriageSample = { pr: 99017, expect: 'repair', findings: [`앞 지적(직전 head must #1): ${r1core}`] };
    const withR1 = await runTriageTick([edgeBack, coreBack], { r1Eval: { [edgeBack.pr]: r1Eval, [coreBack.pr]: r1Eval }, r1Overlap: 0.6 });
    const rules = (pr: number) => (withR1.triaged.get(pr) ?? []).map(f => `${f.cls}:${f.rule}`);
    if (withR1.verdict.get(edgeBack.pr) !== 'delegate' || !withR1.waived.includes(edgeBack.pr) || rules(edgeBack.pr)[0] !== 'edge:carry-r1-edge'
      || withR1.verdict.get(coreBack.pr) !== 'repair' || rules(coreBack.pr)[0] !== 'core:carry-r1-core')
      return { ok: false, reason: 'r1-carry-rule', diff: JSON.stringify({ edge: rules(edgeBack.pr), core: rules(coreBack.pr), v: [...withR1.verdict], waived: withR1.waived }) };
    // without r1Eval (an old PR) the carried rejected-edge text keeps the old rule: carried → core (here: the concurrency family).
    const old = await runTriageTick([edgeBack]);
    if (old.verdict.get(edgeBack.pr) === 'delegate' || old.waived.length) return { ok: false, reason: 'r1-absent-old-rule', diff: JSON.stringify(old.triaged.get(edgeBack.pr)) };
    // core · no brain · the reviewer's own family · a forbidden family → the finding keeps blocking (fail-closed).
    for (const [name, brain] of [['core', fakeBrain('core', 1)], ['no-brain', null], ['same-family', fakeBrain('edge', 1, 'openai-codex/terra')],
      ['forbidden-family', fakeBrain('edge', 1, 'openrouter/z-ai/glm')], ['malformed', fakeBrain('maybe', 1)]] as const) {
      const r2 = await runTriageTick([RECHECK_EDGE_42908], { recheckLlm: brain });
      if (r2.waived.length || r2.verdict.get(RECHECK_EDGE_42908.pr) !== 'repair') return { ok: false, reason: `recheck-${name}-not-blocking`, diff: JSON.stringify({ v: r2.verdict.get(RECHECK_EDGE_42908.pr), waived: r2.waived, rechecks: r2.rechecks }) };
    }
    // S2: a full re-review repeats the five claims without the prefix — the saved earlier head carries them.
    const full = await runTriageTick([FULL_REREVIEW_45735], { contracts: { [w.pr]: w.contract }, priorMust: { [w.pr]: PRIOR_45735 } });
    if (full.verdict.get(w.pr) !== 'split' || full.waived.length) return { ok: false, reason: 'full-rereview-waived', diff: JSON.stringify({ v: full.verdict.get(w.pr), f: full.triaged.get(w.pr), waived: full.waived }) };
    return { ok: true };
  },
}];
