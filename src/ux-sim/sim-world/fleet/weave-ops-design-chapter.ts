// WEAVE-OPS-DESIGN-CHAPTER — Every runner concept has a documented weave form and cell link.
// 칸: WEAVE-OPS-DESIGN-CHAPTER · SCENE-AUTHOR-84701A2D9354C7965D1B4A9E
// Reviewed landed change #53776 at 9a270e3b570c34c67f0d19ffd6dcb6d94e35fa9c.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

type RequiredRow = {
  readonly text: string;
  readonly omitted: boolean;
};

// Independent literals from the landed design table. The scene must not derive these from the document it checks.
const REQUIRED_ROWS: readonly RequiredRow[] = [
  { text: '| 시각·사건 시작, 예산, 반복 상한, 계약, 뒤 조건, 능력 요구, 런 입력, 동시 상한, 끝의 뜻, 상태, 부품 꼴, 그래프 감독 | 산다 | — |', omitted: false },
  { text: '| 내부 기능 `handler:` | 조용히 빠짐 | WEAVE-CALLS-BUILT-IN-HANDLERS |', omitted: true },
  { text: '| 명령 `cmd:` | 조용히 빠짐 | WEAVE-RUNS-DECLARED-COMMANDS |', omitted: true },
  { text: '| 승인 관문 `approval:` | 조용히 빠짐 | WEAVE-APPROVAL-GATE |', omitted: true },
  { text: '| 루프의 주인, 목표, 실패 처리 | 조용히 빠짐 | WEAVE-LOOP-OWNER-GOAL-FAILURE |', omitted: true },
  { text: '| 조건 간선 `when` | 조용히 빠짐 | WEAVE-EDGE-WHEN |', omitted: true },
  { text: '| 대신 갈 곳 `fallback` | 조용히 빠짐 | WEAVE-EDGE-FALLBACK |', omitted: true },
  { text: '| 자원 잠금 | 조용히 빠짐 | WEAVE-RESOURCE-LOCKS |', omitted: true },
  { text: '| 신호 `emits` · `subscribes` | 조용히 빠짐 | WEAVE-NODE-SIGNALS |', omitted: true },
  { text: '| 자식 런 펼치기 `fan_out` | 조용히 빠짐 | WEAVE-CHILD-RUNS |', omitted: true },
  { text: '| 판단 노드의 질문과 근거 | 조용히 빠짐 | WEAVE-DECISION-NODE |', omitted: true },
  { text: '| 필요한 힘 `needs`, 건너뛸 조건 | 조용히 빠짐 | WEAVE-NEEDS-AND-SKIP |', omitted: true },
  { text: '| 단계 이름, 진행 알림, 끝 단계 | 조용히 빠짐 | WEAVE-STAGES-AND-PROGRESS |', omitted: true },
  { text: '| 노드 감독 | 조용히 빠짐 | WEAVE-NODE-SUPERVISOR |', omitted: true },
  { text: '| 경고 갈래 | 조용히 빠짐 | WEAVE-KEEPS-EVERY-RUNNER-CONCEPT |', omitted: true },
  { text: '| 나란히 `branches` · `join` | 거절 | WEAVE-PARALLEL-AND-JOIN |', omitted: true },
  { text: '| 사람 묻기의 선택지 | 거절(운영 그래프에서 75곳) | WEAVE-PERSON-CHOICES |', omitted: true },
  { text: '| 부품의 모양 바꾸기 | 위브로 쓴 부품은 거절 | WEAVE-UNIT-SHAPE |', omitted: true },
  { text: '| 착지·검사의 정책 말 | 거절 | WEAVE-POLICY-WORDS |', omitted: true },
] as const;

const DOC_PATH = join(import.meta.dir, '../../../../docs/conductor/WEAVE-OPERATIONS.md');
const EXPECTED_BINDING = '칸: WEAVE-OPS-DESIGN-CHAPTER · SCENE-AUTHOR-84701A2D9354C7965D1B4A9E';

function missingRows(document: string): string[] {
  return REQUIRED_ROWS.filter(row => !document.includes(row.text)).map(row => row.text);
}

function documentFailures(document: string): string[] {
  const failures: string[] = [];
  if (!document.includes('| 그래프러너의 개념 | 위브에 넣으면 | 칸 |')) failures.push('runner concept table header is missing');
  for (const row of missingRows(document)) failures.push(`missing runner concept row: ${row}`);
  const missingReasons = REQUIRED_ROWS.filter(row => row.omitted && !document.includes(row.text));
  if (missingReasons.length > 0) failures.push(`intentional omission has no explicit reason and cell: ${missingReasons.map(row => row.text).join(' || ')}`);
  return failures;
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WEAVE-OPS-DESIGN-CHAPTER',
  title: 'Every runner concept has a documented weave form and cell link',
  async run(ctx) {
    const document = readFileSync(DOC_PATH, 'utf8');
    const failures = documentFailures(document);
    if (failures.length > 0) return simWorldFailure(`C1 document contract failed: ${failures.join('; ')}`);
    ctx.recorder.event('weave-ops.design.document-complete', { rows: REQUIRED_ROWS.length });

    const firstRow = REQUIRED_ROWS[0]!.text;
    const mutatedPath = join(ctx.universeRoot, 'WEAVE-OPERATIONS.missing-concept.md');
    writeFileSync(mutatedPath, document.replace(firstRow, ''), 'utf8');
    const mutationFailures = documentFailures(readFileSync(mutatedPath, 'utf8'));
    if (mutationFailures.length === 0) return simWorldFailure('C2 disabling mutation was accepted: a missing runner concept did not turn red');
    ctx.recorder.event('weave-ops.design.missing-concept-red', { mutation: 'removed first runner concept row', failures: mutationFailures.length });

    const omissionRows = REQUIRED_ROWS.filter(row => row.omitted);
    if (!omissionRows.every(row => document.includes(row.text))) {
      return simWorldFailure('E1 an intentional omission lacks its explicit reason and cell link');
    }
    ctx.recorder.event('weave-ops.design.intentional-omissions-reasoned', { omissions: omissionRows.length });

    if (ctx.scenarioId !== 'WEAVE-OPS-DESIGN-CHAPTER' || !DOC_PATH.endsWith('/docs/conductor/WEAVE-OPERATIONS.md')) {
      return simWorldFailure(`U1 real entry point is wrong: ${JSON.stringify({ scenarioId: ctx.scenarioId, path: DOC_PATH })}`);
    }
    ctx.recorder.event('weave-ops.design.real-entry-point', { path: 'docs/conductor/WEAVE-OPERATIONS.md', binding: EXPECTED_BINDING });
    return { ok: true };
  },
}];
