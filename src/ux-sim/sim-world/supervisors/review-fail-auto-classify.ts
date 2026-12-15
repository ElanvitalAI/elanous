// REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE (0.4.13 P0 · 대표 12-13 «terra 리뷰여도 문제없이 착지돼야 한다» · «핵심이 아닌 terra 지적은 거절 ·
// 골이 크면 쪼개기 · 코어와 엣지 분리» · «보안 4종은 사전 관문이 아니다»).
// The scene replays ten real terra FAIL rows of 12-12 (review-results/pr-<n>-<head12>.json · the residual core-class findings, «근거»
// tails cut) through the real waiver graph with the shipped triage policy — no comment is written by anyone:
//   · no core defect → waived at once under DELEGATION:crown-1205-1143-over-strict (the triage is the rationale)
//   · a core defect → repair (LAND-REPAIR path) naming the core findings only · no AI-drafted blanket rationale
//   · core work above the split size → «core only in this PR · the rest as new cells»
//   · a security-4 text finding never blocks by itself (post-landing security review).
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DecisionLedger } from '../../../decisions/decision-ledger.js';
import type { PrInfo } from '../../../land-graph/land-graph.js';
import { loadReviewHoldPolicy, readReviewWaivers, reviewAdmission, type ReviewHoldFacts, type ReviewRecord } from '../../../land-graph/review-hold.js';
import { readReviewProof } from '../../../kit/review-loop/proof.js';
import { loadReviewTriagePolicy, type TriageContract } from '../../../land-graph/review-finding-triage.js';
import { loadReviewWaiverPolicy, readAudit, runReviewWaiver, type ReviewWaiverPorts, type Sec4Llm } from '../../../land-graph/review-waiver.js';
import type { SimWorldScenario } from '../types.js';

export interface TriageSample { readonly pr: number; readonly expect: 'delegate' | 'repair' | 'split'; readonly findings: readonly string[] }

/** Ten real terra FAIL rows of 2026-12-12 (UTC 10:00–21:12) · findings verbatim up to 260 characters. */
export const SAMPLES_1212: readonly TriageSample[] = [
  // #46224 r1 core #5: «only called from tests · the real path does not consume it» is an unwired defect of the PR (core · repair).
  { pr: 45305, expect: 'repair', findings: ['`layoutContract()`와 `resolveModeLayout()`은 새 테스트와 시뮬레이션에서만 호출되어 실제 데스크톱 모드 전환이나 레이아웃이 YAML 계약을 소비하지 않는다. 실제 소비 경로에 연결하고 네 모드와 미선언 모드를 그 경로로 실행해 관측 결과를 검증하라.'] },
  { pr: 45651, expect: 'delegate', findings: ['PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).'] },
  { pr: 45720, expect: 'repair', findings: [
    '`cron-run` 외 cron·트리거 진입점의 열거와 공용 잠금·시간 상한 연결이 빠져 전체 실행 경로의 단일 실행 완료 조건을 충족하지 못한다. 실제 진입점들을 격리 환경에서 호출해 같은 키는 억제되고 다른 키는 진행하는 supervisors 시뮬레이션 및 요청된 C1/E1/U1 장면을 추가하라.',
    '실행 중 래퍼가 SIGKILL 등으로 죽으면 자식 프로세스 그룹은 살아남을 수 있는데 잠금 소유자는 죽은 래퍼이므로 다음 호출이 `breakDeadHolder`로 잠금을 회수해 같은 작업을 중복 실행할 수 있다. 자식이 살아 있는 동안 보호를 유지하거나 자식 트리를 확실히 종료하는 복구 방식을 구현하고 실제 래퍼 강제 종료 후 재호출 장면을 검증하라.',
    '같은 명령을 한 번은 `--schedule-id`로, 한 번은 ID 없이 호출하면 각각 schedule 키와 command 키를 사용해 동시에 실행된다. 동일 명령 중복 억제 조건을 만족하도록 키 정책을 통일하거나 두 경로를 함께 보호하고 혼합 호출을 검증하라.'] },
  { pr: 45149, expect: 'repair', findings: [
    '앞 지적(직전 head must #1): `src/res-graphs/vm-lease-azure.ts`의 `ensureVm()`은 `az vm create --admin-password @<tmpfile>`을 사용하지만 해당 인자는 파일 내용을 읽지 않아 경로 문자열이 암호로 전달된다. 생성이 실패하거나 저장된 관리자 암호로 VM에 로그인할 수 있으므로, 비밀을 argv에 노출하지 않으면서 Azure가 실제 지원하는 전달 방식으로 수정해야 한다.',
    '앞 지적(직전 head must #3): `src/res-graphs/vm-lease-tick.ts`의 잔재 카드 전송은 `spawnElanousSync`의 실패·종료 코드를 확인하지 않아 전송이 실패해도 성공처럼 처리된다. 메시지 전송 실패를 호출자에 전파하고 재시도할 수 있게 해, 잔재가 남은 행에 GUARDIAN 카드가 실제로 전달되도록 해야 한다.',
    '`src/cli/res-cli.ts`의 `vmRequest()`는 `--provider aws|gcp --os linux`를 capacity 오류로 거부해 기존 용량 계획기로 보내야 하는 수용 조건을 어긴다. 두 공급자의 Linux 요청을 계획기로 연결하고 해당 CLI 요청 장면을 등록해야 한다.',
    'UNKNOWN-DEFAULT OUTPUT ASSERTION: `adoptVm()`은 기존 VM의 우선순위를 알 수 없는데 `regular`로 고정하고 `vmLine()`과 비용 추정에 사실처럼 표시한다; 우선순위를 필수 입력으로 받거나 미상으로 보존하고 미상 비용을 표시해야 한다.',
    'PR 리뷰 FAIL — 재작업 필요(구체 지적 미파싱).'] },
  { pr: 45678, expect: 'delegate', findings: [
    '스팟·온디맨드·서비스 VM 전체의 일 예산과 월 누적, `waste_usd_per_day` 및 임계 초과 OP 카드, 유료 원장 전체의 RES known-VM 처리가 미구현이므로 선언된 완료선을 충족하도록 구현하고 실제 경로에서 검증해야 한다.',
    '지정된 ops-synthetic 장면이 구현·검증되지 않았다. 유료 VM 이벤트를 합성하고 실제 RES 진입 경로에서 예산 집계와 임계 카드 결과를 확인하는 장면을 PR head에 추가해 실행해야 한다.',
    '신규 시험은 로컬 자정 기준 계산에 UTC 고정 시각을 대입해 시간대에 따라 실패한다. 예를 들어 `TZ=America/Sao_Paulo`에서는 자정이 `03:00Z`여서 기대한 3시간이 아닌 0시간이 계산되므로 시간대를 고정하거나 로컬 자정 기준으로 시험 시각을 구성해야 한다.'] },
  { pr: 45736, expect: 'delegate', findings: [
    'PR 본문은 원격 `llm pick`을 연결했다고 하지만 diff에는 `llm-pick.ts` 변경이나 해당 실제 진입점을 호출하는 테스트가 없다. `BrainDoor.forHostRoute`의 변경이 실제 pick까지 연결되는지 확인하고, 연결이 없다면 연결한 뒤 외부 probe만 모킹한 진입점 회귀 테스트를 추가하라.',
    '`BrainDoor.forHostRoute`는 미러가 모두 없거나 만료되면 호스트와 일반 사유만 반환하고 `skipped: []`로 계정별 사유를 버린다. 대상 계정별 누락·만료 등의 사유를 거부 결과에 포함하고 검증하라.',
    '요청된 per-slug 시뮬레이션 장면 샤드가 등록·검증되지 않았다고 명시되어 있다. PR head에 샤드를 등록하고 실행 결과를 확인하라.',
    'C2는 단일 guardian 판정 테스트만으로 모든 review host의 미러링 또는 불가 사유 기록까지 검증되지 않았다. 실제 guardian 경로를 호출하고 SSH 등 외부 경계만 모킹하여 여러 호스트의 성공·실패 및 기록을 종단 간 검증하라.'] },
  { pr: 45845, expect: 'repair', findings: [
    '`src/market/template.ts`의 `VERSION_PATTERN`은 유효한 `1.2.3-rc.1+build.1`을 거부하고 무효한 `01.2.3`을 허용한다. 실제 semver 검증으로 교체하고 두 사례를 publish CLI에서 검증해야 한다.',
    '`src/market/template.ts`의 대상 존재 확인과 `renameSync(stage, target)` 사이에 다른 작업이 빈 대상 디렉터리를 만들면 POSIX rename이 이를 교체해 무덮어쓰기 계약을 위반한다. 원자적인 no-replace 설치를 사용하고 해당 경합을 재현해 대상 보존을 검증해야 한다.',
    '`src/market/template-cli.ts`의 신규 `TemplateMarketPaths.root`는 반환되지만 diff 내에서 소비되지 않는다. 사용되지 않는 필드를 삭제하거나 실제 용도에 연결해야 한다.'] },
  { pr: 45822, expect: 'repair', findings: [
    '`replyToAcceptedRequest`는 `appendWithProvenance`가 주소 라우팅한 답장을 커밋한 **뒤** 수신자를 검증하므로, 발신자 주소가 전달 대상에 의해 바뀌면 잘못 연결된 행과 provenance가 남고 이후에도 같은 행만 재사용한다. 검증을 append 트랜잭션 안으로 옮겨 롤백하고, 라우팅된 주소로 두 번 시도해 유효한 연결 답장만 남는지 확인하라.',
    '`answerOwnInbox`의 복구 스캔은 매번 같은 앞쪽 `cap`건만 선택하므로 그 답장 쓰기가 계속 실패하면 뒤의 정상 요청은 영구 기아된다. 첫 요청만 쓰기 실패시키고 `cap`을 넘는 수의 접수 요청을 여러 틱 처리해 나머지가 복구되는지 확인하라.',
    'Judge Butler의 사전 우선순위 탐색은 ACK된 접수 요청을 제외하는 `pendingOwnMail`만 보며, 본문이 매 틱 wall을 소진하면 tail inbox도 건너뛰어 접수 요청이 계속 복구되지 않는다. 접수 요청만 있는 상태에서 본문이 wall을 소진하는 실제 tick runner 장면을 추가하고 음성 없이 복구되도록 하라.',
    '`runOwnInboxPass`는 기존 주소를 `aliases`로 보유하지만 `answerOwnInbox`의 복구 스캔은 기본 `d.address`만 조회하므로 옛 주소로 접수된 요청은 공통 inbox에서 복구되지 않는다. 별칭 수신 요청에 접수 영수를 기록하고 해당 수신자 명의의 연결 답장이 한 번만 생성되는지 확인하라.'] },
  { pr: 45628, expect: 'split', findings: [
    '`brain-tape.ts`가 잘린 프롬프트를 해시해 상한 뒤쪽만 다른 입력도 정확히 적중한 것으로 재생한다. 전체 새너타이즈 입력으로 키를 만들고 긴 입력의 drift 또는 miss를 검증해야 한다.',
    '`readBrainTape`가 JSON `null`의 `schema` 접근에서 throw하고 `runElanSimScene`은 이를 잡지 못한다. 손상 줄 번호를 포함한 오류 영수를 반환하도록 수정하고 replay 진입점에서 검증해야 한다.',
    '`run.ts`가 스텁 답 부족 시 생성한 빈 답도 녹음하므로 replay가 가짜 판단을 녹음된 답으로 소비한다. 답 부족 녹음을 거절하고 불완전한 카세트를 성공 산출물로 남기지 않아야 한다.',
    '`tapeRow`가 상한을 넘는 답을 잘라 저장해 replay가 실제 답과 다른 텍스트나 끊긴 JSON을 반환한다. 완전한 답을 보존하거나 해당 녹음을 명시적으로 거절하고 녹음부터 replay까지 검증해야 한다.',
    '`runElanSimScene`의 세계 장면 분기는 replay 모드에서도 `replay` 통계를 영수에 넣지 않아 replay 영수 계약을 위반한다. 세계 장면을 replay로 실행해 카세트와 0회 호출 통계를 검증해야 한다.'] },
  { pr: 45775, expect: 'delegate', findings: ['E1이 요구하는 기존 worker 장면 13개 각각의 시드 1·2·3 통과가 제시되지 않았다. PR head에서 해당 39개 실행 결과를 기록하라. 제시된 fleet 명령은 새 장면 하나만 선택하며 `39 pass`는 Bun 테스트 결과라 이를 대체하지 못한다.'] },
];

/** A synthetic security-4 text finding alone (12-07 21:5x: post-landing) — never blocks the landing. */
export const SECURITY_ONLY: TriageSample = { pr: 45901, expect: 'delegate', findings: ['토큰을 argv에 노출하므로 secret leak 가능성이 있다. 환경 변수로 전달하라.'] };

/** The real waiver graph over the samples (shipped waiver ⊕ triage policies · isolated state root · no comment by anyone). */
/** `contracts` = the cell contract the live port reads per PR · `priorMust` = the must of an earlier FAIL head of the PR (one saved
 *  review-results row on another head · REVIEW-TRIAGE-DEFAULT-NOT-EDGE carry-over). */
export async function runTriageTick(samples: readonly TriageSample[], o: { triage?: boolean; failRounds?: Readonly<Record<number, number>>;
  contracts?: Readonly<Record<number, TriageContract>>; priorMust?: Readonly<Record<number, readonly string[]>>; recheckLlm?: Sec4Llm | null;
  /** An authorized seat's «[review-over-strict]» rationale comment on these PRs (written after the FAIL). */
  rationale?: readonly number[];
  /** The saved review history exists but cannot be read (review-results is a file). */
  historyUnreadable?: boolean;
  /** One saved review row of these PRs that does not parse (a corrupt earlier round). */
  corruptRound?: readonly number[];
  /** The hand door's r1 evaluation saved on an earlier review row of these PRs (REVIEW-TRIAGE-AT-HAND-DOOR #46362 field shape). */
  r1Eval?: Readonly<Record<number, { core: readonly string[]; edges: readonly { text: string; cls: string; disposition: string }[] }>>;
  /** The door's regression_overlap the live port reads (review-r1-eval.yaml) · absent = no r1 comparison. */
  r1Overlap?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'review-fail-triage-'));
  try {
    // Saved FAIL rounds (review-results/pr-<n>-<head12>.json · the shape readSavedRounds reads): earlier heads of the same PR.
    if (o.historyUnreadable) writeFileSync(join(root, 'review-results'), 'not a directory');
    else mkdirSync(join(root, 'review-results'), { recursive: true });
    for (const [pr, n] of Object.entries(o.failRounds ?? {})) {
      for (let k = 0; k < n; k++) {
        const head = k === n - 1 ? String(pr).padEnd(40, 'a') : `${k}`.repeat(40);
        writeFileSync(join(root, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ pr, reviewed: true, headCommit: head, at: `2026-12-12T2${k}:00:00Z`, verdict: 'fail', respondedModel: 'sim-reviewer', mustFix: ['round finding'] }));
      }
    }
    for (const [pr, ev] of Object.entries(o.r1Eval ?? {})) {
      const head = 'f'.repeat(40);
      writeFileSync(join(root, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ pr: Number(pr), reviewed: true, headCommit: head, at: '2026-12-12T18:00:00Z', verdict: 'fail', respondedModel: 'sim-reviewer', mustFix: ev.core,
        r1Eval: { v: 1, pr: Number(pr), head, at: '2026-12-12T18:00:00Z', core: ev.core.map(text => ({ text, cls: 'core', rule: 'sim' })), edges: ev.edges.map(e => ({ ...e, rule: 'sim', source: 'must' })), splitSuggested: false, counts: {}, summary: 'sim' } }));
    }
    for (const pr of o.corruptRound ?? []) writeFileSync(join(root, 'review-results', `pr-${pr}-${'d'.repeat(12)}.json`), '{"pr": ');
    for (const [pr, must] of Object.entries(o.priorMust ?? {})) {
      const head = 'e'.repeat(40);
      writeFileSync(join(root, 'review-results', `pr-${pr}-${head.slice(0, 12)}.json`), JSON.stringify({ pr, reviewed: true, headCommit: head, at: '2026-12-12T19:00:00Z', verdict: 'fail', respondedModel: 'sim-reviewer', mustFix: must }));
    }
    const now = new Date('2026-12-12T22:00:00Z'); const failAt = '2026-12-12T21:12:00Z';
    const hold = loadReviewHoldPolicy(); const policy = loadReviewWaiverPolicy();
    const heads = new Map(samples.map(s => [s.pr, String(s.pr).padEnd(40, 'a')]));
    const items: PrInfo[] = samples.map(s => ({ number: s.pr, head: heads.get(s.pr)!, base: 'main', draft: false, state: 'OPEN', title: `sample #${s.pr}`, author: 'sim-capsule', files: ['src/feature.ts'] }));
    const byPr = new Map(samples.map(s => [s.pr, s]));
    const commentReads: number[] = []; const posted: { pr: number; text: string }[] = [];
    const ledger = new DecisionLedger({ stateDir: join(root, 'decisions'), now: () => now, resolveVersion: () => ({ released: '0.4.12', dev: '0.4.13' }) as never });
    const ports: ReviewWaiverPorts = {
      now: () => now, stateRoot: root, listPrs: async () => items,
      admission: p => reviewAdmission({ pr: p.number, head: p.head, title: p.title, labels: [], files: p.files, landHold: null,
        // REVIEW-UNKNOWN-COUNT-FAIL-CLOSED: the FAIL carries its findings as open cores (a FAIL with no countable finding is re-read first)
        pregateSecurity: { status: 'REVIEW_REQUIRED', candidates: 1 }, reviews: [{ head: p.head, verdict: 'FAIL', reviewer: 'terra', at: failAt,
          must: byPr.get(p.number)!.findings.length, proof: { findings: byPr.get(p.number)!.findings.map(text => ({ text, class: 'core' as const })) } }],
        waivers: readReviewWaivers(root, hold, p.number), carries: () => ({ same: false, unmeasured: false, reason: 'different' }) }, hold),
      pregate: p => ({ status: 'GREEN', head: p.head, carried: false }),
      review: pr => ({ securityFindings: [], mustFix: [...byPr.get(pr)!.findings], reviewer: 'terra', failAt }),
      securityPathContact: () => false,
      comments: async pr => { commentReads.push(pr); return o.rationale?.includes(pr)
        ? [{ text: '[review-over-strict] over-strict: the findings are edge cases', at: '2026-12-12T21:30:00Z', author: loadReviewWaiverPolicy().rationaleAuthors[0] ?? 'seat' }] : []; },
      comment: async (pr, text) => { posted.push({ pr, text }); return true; },
      prState: async () => 'OPEN', prNow: async n => items.find(i => i.number === n) ?? null, prUrl: () => null,
      diffStats: () => '3 files changed, 120 insertions(+), 10 deletions(-)',
      ledger, cardMessage: () => null, cardStatus: () => {}, crownIds: () => [],
      sendBack: async () => ({ mailed: false, commented: false }), digest: async () => true,
      reviewHoldPolicy: () => hold, callLLM: null,
      ...(o.triage === false ? {} : { reviewTriagePolicy: () => loadReviewTriagePolicy() }),
      ...(o.contracts ? { contractOf: (p: PrInfo) => o.contracts?.[p.number] ?? null } : {}),
      ...(o.recheckLlm ? { triageRecheckLlm: o.recheckLlm } : {}),
      ...(o.r1Overlap !== undefined ? { r1ClaimOverlap: () => o.r1Overlap ?? null } : {}),
    };
    const out = await runReviewWaiver(ports, policy, { root: join(root, 'graph-state') });
    const audit = readAudit(root, policy);
    const verdict = new Map(audit.filter(a => a.outcome === 'triaged').map(a => [a.pr, String(a.verdict)]));
    const triaged = new Map(audit.filter(a => a.outcome === 'triaged').map(a => [a.pr, (a as { findings?: { cls: string; rule: string }[] }).findings ?? []]));
    return {
      waived: out.waived.map(w => w.pr).sort(), repair: out.repair.map(r => ({ pr: r.pr, reasons: r.reasons })),
      verdict, triaged, triagedRows: audit.filter(a => a.outcome === 'triaged') as Record<string, unknown>[],
      /** the land admission of each sample after the tick (its FAIL ⊕ the waiver rows the tick wrote) */
      admissionAfter: new Map(items.map(p => [p.number, ports.admission!(p)])), waiverRows: samples.map(s => readReviewWaivers(root, hold, s.pr).length).reduce((a, b) => a + b, 0),
      waiverBy: samples.flatMap(s => readReviewWaivers(root, hold, s.pr).map(w => String((w as { by?: unknown }).by))),
      autoRationale: audit.filter(a => a.outcome === 'auto-rationale-posted').length, commentReads, posted,
      rechecks: audit.filter(a => String(a.outcome).startsWith('triage-recheck')).map(a => ({ pr: a.pr, outcome: String(a.outcome), why: String((a as { why?: unknown }).why ?? '') })),
      waiting: out.waiting.length, detail: JSON.stringify({ waived: out.waived, repair: out.repair, waiting: out.waiting, timing: out.timing }).slice(0, 2000),
    };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

/** SEG2 R6 (12-13 path audit): the land admission of a classified terra FAIL with 0 security-4 findings — core open → BLOCK (S2) ·
 *  edge only → admitted as a non-blocking FAIL (S3). */
export function admissionOf(classes: readonly ('core' | 'edge')[]): { admit: boolean; why: string } {
  const head = 'c'.repeat(40);
  const proof = readReviewProof({ findings: classes.map((c, i) => ({ text: `finding ${i + 1}`, class: c })) });
  const rec = { head, verdict: 'fail', reviewer: 'terra', at: '2026-12-12T21:12:00Z', security: 0, must: classes.filter(c => c === 'core').length, proof } as ReviewRecord;
  const f: ReviewHoldFacts = { pr: 99001, head, title: 'synthetic', labels: [], files: ['src/x.ts'], landHold: null,
    pregateSecurity: { status: 'GREEN', candidates: 0 }, postLand: true, reviews: [rec], waivers: [], now: Date.parse('2026-12-12T22:00:00Z'),
    carries: () => ({ same: false, unmeasured: false, reason: 'different' }) } as ReviewHoldFacts;
  const a = reviewAdmission(f, loadReviewHoldPolicy());
  return { admit: a.admit, why: a.why };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-FAIL-AUTO-CLASSIFY-DELEGATE',
  title: 'Ten real terra FAILs: no-core findings are delegated at once, core defects go to repair, a big core is split, security never blocks',
  async run() {
    // S2 · S3: the land admission itself — an open core finding blocks, an edge-only FAIL (0 security-4) does not.
    const s2 = admissionOf(['core', 'edge']); const s3 = admissionOf(['edge', 'edge']);
    if (s2.admit || !s3.admit) return { ok: false, reason: 'admission-core-edge', diff: JSON.stringify({ s2, s3 }) };
    const all = [...SAMPLES_1212, SECURITY_ONLY];
    const r = await runTriageTick(all);
    for (const s of all) {
      if (r.verdict.get(s.pr) !== s.expect) return { ok: false, reason: `triage-${s.pr}`, diff: JSON.stringify({ want: s.expect, got: r.verdict.get(s.pr) ?? null }) };
    }
    const wantWaived = all.filter(s => s.expect === 'delegate').map(s => s.pr).sort();
    if (JSON.stringify(r.waived) !== JSON.stringify(wantWaived) || r.waiverRows !== wantWaived.length)
      return { ok: false, reason: 'delegate-not-waived', diff: JSON.stringify({ want: wantWaived, got: r.waived, rows: r.waiverRows, detail: r.detail }) };
    if (!r.waiverBy.every(b => b.toLowerCase() === 'delegation:crown-1205-1143-over-strict')) return { ok: false, reason: 'waiver-not-delegation', diff: JSON.stringify(r.waiverBy) };
    const repaired = r.repair.map(x => x.pr).sort();
    const wantRepair = all.filter(s => s.expect !== 'delegate').map(s => s.pr).sort();
    if (JSON.stringify(repaired) !== JSON.stringify(wantRepair)) return { ok: false, reason: 'core-not-repaired', diff: JSON.stringify({ want: wantRepair, got: repaired }) };
    const split = r.repair.find(x => x.pr === 45628);
    if (!split?.reasons[0]?.includes('split the rest into new cells')) return { ok: false, reason: 'split-not-named', diff: JSON.stringify(split) };
    // #45149: the secret-in-argv finding also fails VM creation — its functional effect is core (terra r1 #3) · the unparsed
    // placeholder and the edge findings are not named.
    const sec = r.repair.find(x => x.pr === 45149);
    if (!sec || !sec.reasons.some(x => x.includes('admin-password')) || sec.reasons.some(x => x.includes('미파싱'))) return { ok: false, reason: 'core-set-45149', diff: JSON.stringify(sec) };
    if (r.autoRationale !== 0) return { ok: false, reason: 'blanket-ai-rationale', diff: String(r.autoRationale) };
    // The judge settles a delegated FAIL without reading its comments (the one read per PR is collect's priority scan).
    if (wantWaived.some(pr => r.commentReads.filter(x => x === pr).length > 1)) return { ok: false, reason: 'comments-read-for-delegated', diff: JSON.stringify(r.commentReads) };
    // 대표 12-13 «리뷰 라운드가 반복되면 기능 목표 자체를 코어/엣지로 나눠라»: the same core defect after a second FAIL round = split.
    const second = await runTriageTick([SAMPLES_1212.find(s => s.pr === 45845)!], { failRounds: { 45845: 2 } });
    const sr = second.repair.find(x => x.pr === 45845);
    if (second.verdict.get(45845) !== 'split' || !sr?.reasons[0]?.includes('no further review round')) return { ok: false, reason: 'second-round-not-split', diff: JSON.stringify({ v: second.verdict.get(45845), sr }) };
    // Without the triage port nothing changes: no comment = no waiver this tick.
    const before = await runTriageTick(SAMPLES_1212, { triage: false });
    if (before.waived.length !== 0) return { ok: false, reason: 'no-triage-changed', diff: JSON.stringify(before.waived) };
    return { ok: true };
  },
}];
