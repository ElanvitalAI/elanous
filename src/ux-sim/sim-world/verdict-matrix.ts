// ── verdict-matrix — TARGET-1124 §1~§3 판정선 각 줄 ↔ 시뮬 월드 시나리오 대조표 ──
//
// 원칙: TARGET-1124 §1(TA 그래프 전환), §2(그래프 러너·외부 사건·체크포인트),
// §3(감독자·기억·공유 원장)의 모든 판정선 줄은 최소 1개 이상의 시뮬 월드 시나리오와
// 검증 계약에 매핑되어야 하며 빈 칸(unmapped)은 0 이어야 한다.

export type Target1124Section = '§1-ta-cutover' | '§2-graph-runner' | '§3-supervisors-and-memory';

export type SimWorldSuite = 'ta' | 'graph' | 'supervisors' | 'memory';

export type VerdictRowStatus = 'passing' | 'xfail' | 'unmapped';

export interface VerdictMatrixRow {
  readonly rowId: string;
  readonly section: Target1124Section;
  readonly verdictLine: string;
  readonly suite: SimWorldSuite;
  readonly scenarioIds: readonly string[];
  readonly evidenceContract: string;
  readonly status: VerdictRowStatus;
}

export interface VerdictMatrixAuditResult {
  readonly ok: boolean;
  readonly totalRows: number;
  readonly mappedRows: number;
  readonly unmappedRowIds: readonly string[];
  readonly duplicateRowIds: readonly string[];
  readonly missingScenarioIds: readonly string[];
  readonly sectionCounts: Readonly<Record<Target1124Section, number>>;
}

/** TARGET-1124 §1~§3 판정선 정본 대조표(빈 칸 0). */
export const TARGET_1124_VERDICT_MATRIX: readonly VerdictMatrixRow[] = [
  // §1 — TA 그래프 전환 (make-code@2 · author/plan/decompose · preflight · walk legality)
  {
    rowId: 'T1124-1.1',
    section: '§1-ta-cutover',
    verdictLine: 'authorAndPreflight 는 미그라운딩 1회차에 rework, 2회차에 needs-human 으로 수렴한다',
    suite: 'ta',
    scenarioIds: ['ta/author-ungrounded-rework-then-needs-human'],
    evidenceContract: 'stage verdict receipt {grounded:false,attempt:1->rework,attempt:2->needs-human}',
    status: 'passing',
  },
  {
    rowId: 'T1124-1.2',
    section: '§1-ta-cutover',
    verdictLine: 'make-code@2 부모 런은 자식 런 완료 훅을 받아 launched 에 멎지 않고 재개한다',
    suite: 'ta',
    scenarioIds: ['ta/make-code-await-child-resume'],
    evidenceContract: 'child wait ledger status=resumed + parentRunId terminal completion',
    status: 'passing',
  },
  {
    rowId: 'T1124-1.3',
    section: '§1-ta-cutover',
    verdictLine: '실 런 걸음이 si-pipeline 선언 간선 밖으로 불법 전이하면 즉시 탐지한다',
    suite: 'ta',
    scenarioIds: ['ta/si-walk-legality-shadow'],
    evidenceContract: 'legality shadow report illegalTransitions=0 on valid runs, >0 on injected illegal hop',
    status: 'passing',
  },
  {
    rowId: 'T1124-1.4',
    section: '§1-ta-cutover',
    verdictLine: 'TA 발사 전 6조건(HEAD·digest·2파일/owner·예산·중복결속·grounding) 미충족 시 fail-closed 거부한다',
    suite: 'ta',
    scenarioIds: ['ta/preflight-six-conditions-gate'],
    evidenceContract: 'preflight receipt verdict=FAIL with explicit missing condition code',
    status: 'passing',
  },

  // §2 — 그래프 러너·예산·외부 사건·체크포인트·계약
  {
    rowId: 'T1124-2.1',
    section: '§2-graph-runner',
    verdictLine: 'loop.budget.wall 초과 시 다음 노드 진입 전 fail-closed 중단하고 사유를 기록한다',
    suite: 'graph',
    scenarioIds: ['graph/loop-wall-budget-exceeded'],
    evidenceContract: 'run state status=failed reason=loop-budget-wall-exceeded:<wall>',
    status: 'passing',
  },
  {
    rowId: 'T1124-2.2',
    section: '§2-graph-runner',
    verdictLine: '외부 압박 사건(과부하·drain·디스크·축출) 수신 시 체크포인트 저장 손실 0 으로 일시정지/종료한다',
    suite: 'graph',
    scenarioIds: ['graph/external-event-drain-checkpoint', 'graph/corrupt-latest-checkpoint-recovery'],
    evidenceContract: 'verified SHA-256 checkpoint recovered cleanly after simulated torn write',
    status: 'passing',
  },
  {
    rowId: 'T1124-2.3',
    section: '§2-graph-runner',
    verdictLine: '승인 대기 중 턴 상한·시간 초과가 발생해도 노드는 거절이 아니라 보류·재개 가능 상태를 유지한다',
    suite: 'graph',
    scenarioIds: ['graph/approval-boundary-survives-turn-cap'],
    evidenceContract: 'approval node remains pending/resumable with zero false rejection',
    status: 'passing',
  },
  {
    rowId: 'T1124-2.4',
    section: '§2-graph-runner',
    verdictLine: '노하우 팩 버전 고정과 종단 별칭 vocab 선언이 러너 하드코딩 없이 검증된다',
    suite: 'graph',
    scenarioIds: ['graph/pack-version-pin-and-vocab-terminal'],
    evidenceContract: 'manifest version pin match + declared terminal alias routing pass',
    status: 'passing',
  },

  // §3 — 감독자·공유 원장·기억 트리아지
  {
    rowId: 'T1124-3.1',
    section: '§3-supervisors-and-memory',
    verdictLine: '호스트 간 동일 런/인시던트 선점은 배타적이며 만료 후 인계 시 구 보유자의 쓰기는 fencing token 으로 차단한다',
    suite: 'supervisors',
    scenarioIds: ['supervisors/shared-ledger-exclusive-claim-fencing'],
    evidenceContract: 'competing host receives already-held; evicted writer receives stale-fencing-token',
    status: 'passing',
  },
  {
    rowId: 'T1124-3.2',
    section: '§3-supervisors-and-memory',
    verdictLine: 'run-doctor 는 진단만 수행하고 최종 액터로 변질되지 않으며 guardian 정리 레시피와 책임이 분리된다',
    suite: 'supervisors',
    scenarioIds: ['supervisors/run-doctor-diagnose-only', 'supervisors/guardian-reap-recipe'],
    evidenceContract: 'run-doctor mutationCount=0; guardian claim-fenced reap completes cleanly',
    status: 'passing',
  },
  {
    rowId: 'T1124-3.3',
    section: '§3-supervisors-and-memory',
    verdictLine: '기억 쓰기·읽기·수명 트리아지는 결정적 규칙/System-One 경로로 동작하고 LLM 호출 0 을 유지한다',
    suite: 'memory',
    scenarioIds: ['memory/triage-no-llm-fallback-deterministic'],
    evidenceContract: 'llmCalls=0 across write/read/staleness gates with bounded injection',
    status: 'passing',
  },
  {
    rowId: 'T1124-3.4',
    section: '§3-supervisors-and-memory',
    verdictLine: '시간 민감·시사·시장 질문은 검색 선행·근거 인용·검색 불가 명시 규율을 5/5 만족한다',
    suite: 'memory',
    scenarioIds: ['memory/grounding-first-timely-five-of-five'],
    evidenceContract: '5/5 grounded pass with citations; 5/5 ungrounded refusal catch',
    status: 'passing',
  },
];

/** 대조표에 빈 칸(미매핑 행, 시나리오 누락, 중복 ID, 빈 근거 계약)이 0인지 감사한다. */
export function auditVerdictMatrix(
  rows: readonly VerdictMatrixRow[] = TARGET_1124_VERDICT_MATRIX,
  registeredScenarioIds?: ReadonlySet<string>,
): VerdictMatrixAuditResult {
  const seenIds = new Set<string>();
  const duplicateRowIds: string[] = [];
  const unmappedRowIds: string[] = [];
  const missingScenarioIds: string[] = [];
  const sectionCounts: Record<Target1124Section, number> = {
    '§1-ta-cutover': 0,
    '§2-graph-runner': 0,
    '§3-supervisors-and-memory': 0,
  };

  let mappedRows = 0;

  for (const row of rows) {
    sectionCounts[row.section] += 1;
    if (seenIds.has(row.rowId)) {
      duplicateRowIds.push(row.rowId);
    } else {
      seenIds.add(row.rowId);
    }

    const hasScenario = row.scenarioIds.length > 0 && row.scenarioIds.every((id) => id.trim().length > 0);
    const hasContract = row.evidenceContract.trim().length > 0;
    const isMapped = row.status !== 'unmapped' && hasScenario && hasContract;

    if (!isMapped) {
      unmappedRowIds.push(row.rowId);
    } else {
      mappedRows += 1;
    }

    if (registeredScenarioIds) {
      for (const scenarioId of row.scenarioIds) {
        if (!registeredScenarioIds.has(scenarioId)) {
          missingScenarioIds.push(scenarioId);
        }
      }
    }
  }

  const allSectionsCovered =
    sectionCounts['§1-ta-cutover'] > 0 &&
    sectionCounts['§2-graph-runner'] > 0 &&
    sectionCounts['§3-supervisors-and-memory'] > 0;

  return {
    ok:
      rows.length > 0 &&
      allSectionsCovered &&
      unmappedRowIds.length === 0 &&
      duplicateRowIds.length === 0 &&
      missingScenarioIds.length === 0,
    totalRows: rows.length,
    mappedRows,
    unmappedRowIds,
    duplicateRowIds,
    missingScenarioIds,
    sectionCounts,
  };
}

/** 대조표를 보고용 마크다운 표로 렌더링한다. */
export function formatVerdictMatrixMarkdown(
  rows: readonly VerdictMatrixRow[] = TARGET_1124_VERDICT_MATRIX,
): string {
  const header = [
    '| Row | Section | Verdict Line | Suite | Scenarios | Status |',
    '|---|---|---|---|---|---|',
  ];
  const body = rows.map(
    (r) =>
      `| \`${r.rowId}\` | ${r.section} | ${r.verdictLine} | \`${r.suite}\` | ${r.scenarioIds.map((s) => `\`${s}\``).join(', ')} | ${r.status} |`,
  );
  return [...header, ...body].join('\n');
}
