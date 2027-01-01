// TUI-SEAT-TURN-CAP — 자리 TUI 의 goal loop 호출(자리 턴) 전체에서 쓰는 도구·벽시계 상한 ⊕ «할 일 0» 판정.
//
// 배경(10-16 실측): H1(#28487)로 자리 TUI 운영 지시가 goal loop 를 타면서 «1턴 정지» 는 풀렸지만, 자리 턴이
// 도구 121개·18분+ 이어졌다(운영 `llm.maxTurns.codex = null` = 무제한). 전역 config 는 하니스 자식까지 걸리므로
// 자리 TUI 한정 손잡이를 둔다. 또 일이 떨어진 뒤 빈 MsgList 를 연달아 부르며 턴 안에서 폴링했다(«할 일 0 = 완료» 신호 부재).
//
// ⛔ 이 모듈은 import 0 — user-config 가 파서를 가져다 쓴다(순환 없음).

export interface SeatTurnCapConfig {
  /** 자리 턴 1회당 실행할 도구 수 상한. update_goal 진행 선언(in_progress·blocked)도 한 번으로 세고, 완료 신호(complete)만 뺀다.
   *  넘는 호출은 실행하지 않는다. */
  maxTools: number;
/** 자리 턴 1회당 벽시계 상한(ms). 넘으면 현재 core 턴을 중단하고 자리 턴을 마감한다. */
  maxWallMs: number;
  /** 같은 core 반복에서 «새 항목 0» 우편 조회(MsgList)가 연속 이만큼이면 «할 일 0» 으로 완료. */
  idleEmptyMsgListLimit: number;
}

// SEAT-TURN-CAP-DEFAULT-15M(0.3.30 · NIGHT-0330-ASSIGNMENT) — chat.seatTurnCap 옵션 삭제: 상한은 이 기본값 한 벌.
//   벽시계 45분 (대표 11-20 01:2x 복원 · 턴 중 우편 수신 SEAT-TURN-MIDTURN-MAIL 0.3.31 전까지).
export const SEAT_TURN_CAP_DEFAULTS: SeatTurnCapConfig = {
  maxTools: 60,
  maxWallMs: 45 * 60_000,
  idleEmptyMsgListLimit: 2,
};

// SEAT-TURN-CAP-DEFAULT-15M — 역할 갈래(implementer/operator)·레지스트리 runtime 조회·역할 상한 병합을 삭제했다:
//   옵션이 없으므로 자리·역할 무관 상한은 SEAT_TURN_CAP_DEFAULTS 한 벌. idle «할 일 0» 판정은 그대로.

/** 재개 우편에 실을 체크포인트. 빈 요약은 넣지 않는다(다음 턴이 «처음부터»로 읽지 않게). */
export const SEAT_CAP_CHECKPOINT_MAX_CHARS = 1500;

export function seatCapCheckpoint(finalText: string): string {
  const trimmed = finalText.trim();
  if (!trimmed) return '';
  const clipped = trimmed.length > SEAT_CAP_CHECKPOINT_MAX_CHARS
    ? `${trimmed.slice(0, SEAT_CAP_CHECKPOINT_MAX_CHARS)}…`
    : trimmed;
  return `\n[CHECKPOINT]\n${clipped}`;
}

// SEAT-TURN-CAP-DEFAULT-15M — chat.seatTurnCap 파서(parseSeatTurnCapConfig)와 resolveSeatTurnCap 을 삭제했다(옵션 없음 = 기본값 한 벌).

// APP-BUILD-TOOL-WALL-CAP(11-17 run d2eab21a) — 자리 턴 벽시계 상한이 회원 게시 승인 창을 쥔 app_build 를 끊었다.
//   승인을 쥘 수 있는 도구가 실행 중이면 상한은 «미룬다»: 새 도구는 막되 진행 중 호출은 끊지 않고,
//   그 도구가 돌아오거나 승인 창 마감이 지나면 턴을 닫는다.

/** 회원 게시 승인 창을 쥘 수 있는 도구. 출처: src/plugins/core/app-build-autofill.ts APP_BUILD_TOOL_NAME(이 모듈은 import 0 이라 문자열로 둔다). */
export const OWNER_APPROVAL_TOOL_NAMES: ReadonlySet<string> = new Set(['app_build']);

/** 게시 승인 노드에서 여는 신뢰 승인 창 길이. 출처: src/cli/child-plugin-runtime.ts app-build-owner-publish-approval invoke(종전 리터럴 15 * 60_000). */
export const APP_BUILD_OWNER_APPROVAL_WINDOW_MS = 15 * 60_000;

/** 창 마감 뒤 승인 노드가 실패를 기록하고 도구가 돌아올 여유. 출처: 승인 transport 1회 상한 5s(capability-providers/app-build-publish-approval.ts) 의 12배. */
export const SEAT_CAP_APPROVAL_DEFER_GRACE_MS = 60_000;

/** 상한이 승인 도구 때문에 미룰 수 있는 최장 시간 — 기본 벽시계(45분) 이후에도 2시간 빌드 봉인 수명(출처: src/nexus/apps/app-build-run-authority.ts TTL_MS = 2 * 60 * 60 * 1_000) 잔여 ⊕ 여유까지 버티고, 예산 밖의 무한 실행은 끊는다. */
export const SEAT_CAP_APPROVAL_DEFER_MAX_MS = Math.max(APP_BUILD_OWNER_APPROVAL_WINDOW_MS, 2 * 60 * 60 * 1_000 - SEAT_TURN_CAP_DEFAULTS.maxWallMs) + SEAT_CAP_APPROVAL_DEFER_GRACE_MS;

/** 미룬 상한에서 승인 도구가 돌아온 뒤 모델이 결과를 읽고 한 줄 요약으로 마감할 여유. 출처: 상한 안내(SEAT_TURN_CAP_TOOL_NOTICE) 뒤 요약 1회 응답 — 기본 벽시계 상한(45분) 안의 여유(2분 고정값). */
export const SEAT_CAP_DEFERRED_WRAPUP_MS = 2 * 60_000;

/** 자리 턴 상한이 core 턴을 끊을 때 쓰는 abort reason. 하위 승인 노드는 이 reason 으로 «상한에 끊김» 을 사람 거절과 가른다. */
export const SEAT_TURN_CAP_ABORT_CODE = 'SEAT_TURN_CAP_ABORT';
export class SeatTurnCapAbort extends Error {
  readonly code = SEAT_TURN_CAP_ABORT_CODE;
  constructor(readonly capReason: 'tools' | 'wall' | 'idle' | 'backstop') {
    super(`seat turn cap reached (${capReason})`);
    this.name = 'SeatTurnCapAbort';
  }
}

export function isSeatTurnCapAbort(reason: unknown): boolean {
  return !!reason && typeof reason === 'object' && (reason as { code?: unknown }).code === SEAT_TURN_CAP_ABORT_CODE;
}

/** 우편 조회 도구 이름(카탈로그 aliases). */
export const MAIL_LIST_TOOL_NAMES: ReadonlySet<string> = new Set(['MsgList', 'msg_list']);

/** 결과가 «새 항목 0» 인 우편 조회인가. 구조체 `count === 0` 만 본다(문자열·messages 길이 추정 없음 — 리뷰 r1). */
export function isEmptyMailListResult(name: string, result: unknown): boolean {
  if (!MAIL_LIST_TOOL_NAMES.has(name)) return false;
  if (!result || typeof result !== 'object') return false;
  return (result as { count?: unknown }).count === 0;
}

/** ELN-WAIT-NOT-POLL ④' — 살아 있는 백그라운드 자식 peek(AgentOutput not_ready)도 «할 일 0»
 *  스트릭에 센다: 자식 완료 이벤트(캡슐 노크·우편)가 다음 턴을 여므로 이 턴은 더 조회하지 않고
 *  닫는다(OP 진단 DIAG-ELN-OP-COORDINATOR-1122 · «도착했는지 확인하겠습니다» 반복 폴링의 원인 ③). */
export function isIdleAgentOutputNotReady(name: string, result: unknown): boolean {
  if (name !== 'AgentOutput') return false;
  if (!result || typeof result !== 'object') return false;
  return (result as { retrievalStatus?: unknown }).retrievalStatus === 'not_ready';
}

/** 셸 도구 이름(카탈로그 aliases — RunShell·Bash 계열). */
export const SHELL_TOOL_NAMES: ReadonlySet<string> = new Set(['RunShell', 'run_shell', 'exec_argv', 'Bash', 'PowerShell', 'shell']);

/** 대기용 셸 호출(`sleep N`)인가 — 폴링 사이의 기다림은 «할 일 0» 연속을 끊지 않는다. 셸 도구에만 예외(리뷰 r2). */
export function isIdleWaitCall(name: string, args: unknown): boolean {
  if (!SHELL_TOOL_NAMES.has(name)) return false;
  if (!args || typeof args !== 'object') return false;
  const command = (args as { command?: unknown }).command;
  return typeof command === 'string' && /^\s*sleep\s+\d+(?:\.\d+)?[smh]?\s*;?\s*$/.test(command);
}

export const SEAT_TURN_CAP_TOOL_NOTICE = (reason: 'tools' | 'wall', cap: SeatTurnCapConfig): string =>
  `SEAT TURN CAP — this seat turn reached its ${reason === 'tools' ? `tool limit (${cap.maxTools} tools)` : `wall-clock limit (${Math.round(cap.maxWallMs / 60_000)} min)`}; this call was NOT run. `
  + 'Do not call more tools. Write a one-line progress summary now (what is done · what remains) and end the seat turn. The person or next seat turn will resume later.';

export const SEAT_IDLE_NO_WORK_NOTICE = (limit: number): string =>
  `NO NEW WORK — ${limit} consecutive mailbox checks returned 0 new messages. Do not poll again in this turn. `
  + 'Write a one-line status and end the turn; this goal is complete (waiting for new mail is handled outside the turn).';

/** Kept as an import-compatible label for callers that distinguish the legacy cap continuation. */
export const SEAT_TURN_CAP_CONTINUE_PROMPT =
  '앞 core 턴이 자리 턴 상한(도구 수 또는 벽시계)에 닿아 마감됐다. 위의 진행 요약을 이어받아 남은 일을 계속하라. '
  + '다 끝났으면 update_goal(status:"complete", evidence) 로 마감하라.';

/** ELN-GLM-TOOL-EFFICIENCY(0.3.28) — 자리 모드(seatTurnCap 이 있는 goal loop)에만 싣는 도구 묶음 지침.
 *  모델에게 주는 안내문일 뿐이다 — 어떤 동작도 이 문면을 읽거나 키워드로 판정하지 않는다(R-SIG).
 *  실제 병렬 실행은 카탈로그 구조 필드 `supportsParallel`(src/session-runtime/parallel-dispatch.ts)이 정하고,
 *  효과는 `core.turn` · `dispatch-summary` 의 parallelDispatchCount · repeatedReadCount 로 잰다. */
export const SEAT_TOOL_BATCHING_GUIDELINE = [
  '[seat tool batching]',
  '- 서로 독립인 읽기(파일 읽기·검색·목록 조회)는 한 응답에 도구 호출 여러 개로 한꺼번에 낸다 — 읽기 전용 도구는 함께 실행된다.',
  '- 이 턴에서 이미 읽은 파일은 다시 읽지 않는다. 그 뒤에 그 파일을 고쳤을 때만 다시 읽는다.',
  '- cd 만 하는 셸 호출을 따로 내지 않는다 — 경로는 명령 안에 쓰거나 도구의 경로 인자로 준다.',
  '- 쓰기(편집·파일 쓰기·셸 실행)는 앞 결과를 본 뒤 하나씩 낸다.',
].join('\n');
