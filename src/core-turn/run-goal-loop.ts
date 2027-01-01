import type { LLMToolSpec } from '../llm/tool-spec.js';
// Tier 2 · across-turn goal-execution loop (2026-07-19 goal-exec 아크).
//
// `runCoreTurn` 은 ONE within-turn 툴 루프(모델이 툴 호출을 멈추고 최종 텍스트를
// 뱉으면 종료)다. 그게 "끝"이라고 믿고 턴을 닫으면 codex 가 (조기) 완료 선언하는
// 순간 목표가 미완인 채로 멈춘다 — 대표가 겪은 "끝까지 물고 늘어지지 못함"의 근원.
//
// `runGoalLoop` 은 그 위를 감싸는 write-once 코어: runCoreTurn 을 **반복 호출**하며
// 매 across-turn 마다 (1) 목표가 증거 기준으로 실제 완료됐는지 게이트하고 (2) 미완이면
// continuation 프롬프트를 재주입해 다음 턴을 자동 시작한다. maxIterations / no-progress
// 로 폭주를 막고, HITL 은 caller 가 stopReason 을 보고 처리(이 모듈은 headless — dashboard/
// chat/tui/display import 금지, headless-core-guard 테스트가 구조적으로 강제).
//
// 이식 출처(참조): ref/codex `codex-rs/ext/goal` continuation.md(목표는 턴을 넘어
// 생존·성공을 축소 재정의 말 것·증거로 완료 감사) + oh-my-codex `ralph`(완료 약속 없으면
// 계속) + codex-plugin-cc(정지 전 completeness contract). 이 언어가 codex 가 tune 된
// 계약이라, 하니스가 이를 제공하면 모델이 tune 된 대로 물고 늘어진다.
//
// ── Tier 2 정제 (2026-07-19 follow-up) ──
// 완료 신호를 **구조화 tool call(`update_goal`)** 로 승격했다. 텍스트 마커는 spoofable
// (dogfood 에서 산문 부분매칭으로 오완료·2026-07-19)이라, 이제 완료의 유일한 authoritative
// 신호는 `update_goal(status="complete", evidence=…)` 도구 호출이다. tool schema 가
// terminal status 를 enum 으로 제약하고 evidence 를 required 로 강제(evidence-audit).
// 기존 텍스트 마커는 **deprecated fallback** — 마커만 나오면 완료로 인정하지 않고 read-back
// 게이트(ralph)로 "update_goal 로 확정하라"를 재주입한다(2회 무응답 → HITL 승격). 그리고
// 오버플로 컨텍스트에 continuation 을 무작정 재주입하지 않도록 context-pressure bail 을 둔다.

import { extractRecentUserText, runCoreTurn } from './run-core-turn.js';
// ELN-PERSISTENCE-LADDER ③(§⑫ OP orders ELN-UNIVERSAL-AGENT-1124 · OP #144681) — 진척 판정 pure 모듈.
import { EMPTY_PROGRESS_TOKENS, progressBeyondSignature, progressTokens, type ProgressTokens } from './goal-done-when.js';
import type { CoreTurnContext, CoreTurnResult, CoreTurnStopReason } from './types.js';
import { getToolLoopPhaseRejectedTools, TOOL_LOOP_MAX_TURNS_DEFAULT } from '../llm.js';
import { DELEGATE_HINT, shouldHintDelegate } from '../agent/delegate-hint.js';
import type { LLMMessage, ContentBlock } from '../llm.js';
import type { LLMUsage } from '../prompt-cache/types.js';
import { debug, redactSecretText } from '../debug/log.js';
import { publishGoalLifecycle } from '../goals/loop.js';
import { boundReadableText } from '../self-implement/readable-text.js';
import { changedFiles } from '../self-implement/seams.js';
import { getHarnessRole, getHarnessRunId, getHarnessSpace } from '../harness/harness-space.js';
import { CONTROL_INBOX_DIR_ENV, drainControlInbox, drainSoftStopControlInbox, enqueueControlMemo, type ControlInboxDrain, type ControlMemoPayload } from '../harness/control-inbox.js';
import { enqueuePendingUserInput } from '../session/pending-input.js';
import { getCurrentPtyId } from '../agent/pty-identity.js';
import { attachLifecycleBridge } from '../signal/lifecycle-bridge.js';
import { getChannelBus } from '../terminal-matrix/index.js';
import type { ChannelBus } from '../terminal-matrix/channel-bus.js';
import { startChildLivenessHeartbeat } from './child-liveness-heartbeat.js';
import {
  OWNER_APPROVAL_TOOL_NAMES, SEAT_CAP_APPROVAL_DEFER_MAX_MS, SEAT_CAP_DEFERRED_WRAPUP_MS,
  SEAT_IDLE_NO_WORK_NOTICE, SEAT_TOOL_BATCHING_GUIDELINE, SEAT_TURN_CAP_CONTINUE_PROMPT, SEAT_TURN_CAP_TOOL_NOTICE, SeatTurnCapAbort,
  isEmptyMailListResult, isIdleAgentOutputNotReady, isIdleWaitCall, type SeatTurnCapConfig,
} from './seat-turn-cap.js';
import type { TuiChatContext } from './short-question.js';
import { parseCompletionVerdict } from '../model-tier/escalation-rules.js';
import type { CoreAdvisor } from '../model-tier/advisor-checkpoints.js';
import { isCoordinatorSeat } from '../seat/seat-role.js';

export {
  CHILD_LIVENESS_HEARTBEAT_ENV,
  CHILD_LIVENESS_HEARTBEAT_FILE,
  DEFAULT_CHILD_LIVENESS_HEARTBEAT_MS,
  mergeChildLivenessHeartbeat,
  readChildLivenessHeartbeatAt,
  resolveChildLivenessHeartbeatPath,
  startChildLivenessHeartbeat,
} from './child-liveness-heartbeat.js';

interface ProcessLifecycleBridge {
  readonly runId: string;
  readonly ptyId: string;
  readonly detach: () => void;
}

let processLifecycleBridge: ProcessLifecycleBridge | null = null;
let lifecycleBridgeExitHookInstalled = false;

export const GOAL_LOOP_FINAL_TEXT_EXCERPT_MAX_CHARS = 2_000;

function detachProcessLifecycleBridge(): void {
  const bridge = processLifecycleBridge;
  if (!bridge) return;
  processLifecycleBridge = null;
  try {
    bridge.detach();
  } catch (error) {
    debug.log('signal', 'lifecycle.bridge-detach-failed', {
      runId: bridge.runId,
      ptyId: bridge.ptyId,
      error: error instanceof Error ? error.message : String(error),
    }, { level: 'warn' });
  }
}

function installLifecycleBridgeExitHook(): void {
  if (lifecycleBridgeExitHookInstalled) return;
  lifecycleBridgeExitHookInstalled = true;
  process.once('exit', detachProcessLifecycleBridge);
}

function ensureProcessLifecycleBridge(
  bus: ChannelBus,
  attach: (bus: ChannelBus, runId: string) => () => void,
): void {
  const runId = getHarnessRunId();
  const ptyId = getCurrentPtyId();
  if (!runId || !ptyId) {
    debug.log('signal', 'lifecycle.bridge.skip-no-identity', {
      missing: [!runId && 'runId', !ptyId && 'ptyId'].filter(Boolean),
    });
    return;
  }
  if (processLifecycleBridge) return;

  try {
    const detach = attach(bus, runId);
    processLifecycleBridge = { runId, ptyId, detach };
    installLifecycleBridgeExitHook();
    debug.log('signal', 'lifecycle.bridge-attached', { runId, ptyId });
  } catch (error) {
    debug.log('signal', 'lifecycle.bridge-attach-failed', {
      runId, ptyId, error: error instanceof Error ? error.message : String(error),
    }, { level: 'warn' });
  }
}

/** Test seam — releases the process-owned subscription between isolated tests. */
export function resetGoalLoopLifecycleBridgeForTesting(): void {
  detachProcessLifecycleBridge();
}

/** @deprecated 완료의 authoritative 신호는 `update_goal(complete)` 도구다. 이 마커는
 *  텍스트 fallback 으로만 감지되며 단독으로 완료를 확정하지 않는다(read-back 게이트). */
export const GOAL_COMPLETE_MARKER = 'GOAL-COMPLETE';

/** @deprecated blocked 도 `update_goal(blocked)` 가 authoritative. 이 마커는 fallback. */
export const GOAL_BLOCKED_MARKER = 'GOAL-BLOCKED';

/** 목표 종결(완료/차단)을 구조적으로 선언하는 도구 이름. 루프가 매 turn `ctx.tools` 에
 *  주입하고, 모델이 이걸 호출하면 그 결과로 across-turn 을 종료한다. dispatch 는 루프가
 *  가로채 benign ack 를 돌려준다(실 dispatcher 로 새지 않음). */
export const UPDATE_GOAL_TOOL_NAME = 'update_goal';

/** 목표 종결 선언 도구 스펙. status enum + evidence required 로 완료를 증거-게이트한다
 *  (ref codex ext/goal `tool.rs` update_goal — terminal status 를 schema 로 제약). */
export function buildUpdateGoalToolSpec(): LLMToolSpec {
  return {
    name: UPDATE_GOAL_TOOL_NAME,
    description:
      '목표 실행의 종결 상태를 구조적으로 선언한다. 목표가 실제로 완전히 끝났고 현재 상태' +
      '(파일·명령 출력·테스트 결과·PR·런타임 동작)에서 증거로 확인됐을 때만 status="complete" 로 ' +
      '호출하고 그 증거를 evidence 에 구체적으로 적는다. 같은 장애가 반복되고 대안도 없어 진짜로 ' +
      '막혔을 때만 status="blocked" 로 호출한다. 의도·부분진전·이전 작업 기억·그럴듯한 답은 완료 ' +
      '증거가 아니다. 예산 소진/그만두고 싶음을 이유로 complete 하지 마라. 완료도 차단도 아니고 외부 ' +
      '결과(자식 완료·판정·착지)를 기다리는 상태면 status="waiting" 으로 대기 선언 후 턴을 닫아라 — ' +
      '같은 조회를 반복(폴링)하지 마라. 완료 이벤트가 다음 턴을 연다. 완료 신호는 이 도구 호출뿐이다.',
    parameters: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['complete', 'blocked', 'waiting'],
          description: 'complete=모든 요구사항이 증거로 충족 · blocked=같은 장애 반복으로 막힘(대안 없음) · waiting=외부 이벤트 대기(폴링 금지 · 완료 이벤트가 다음 턴을 엶)',
        },
        evidence: {
          type: 'string',
          description:
            '현재 상태에서 실제로 확인한 증거(파일 경로·명령 출력·테스트 결과·PR·런타임 동작). ' +
            'complete 에는 필수 — 비우면 완료로 인정하지 않는다. blocked 면 무엇이 왜 막혔는지.',
        },
        reason: {
          type: 'string',
          description: '보조 설명(선택). blocked 의 시도한 대안 등.',
        },
        attempts: { type: 'integer', minimum: 0, description: 'blocked/waiting 시 시도 횟수(2 이상).' },
        nextCheck: { type: 'string', description: 'blocked/waiting 시 다음 확인 시각 또는 조건.' },
      },
      required: ['status', 'evidence'],
      additionalProperties: false,
    },
  };
}

/** 반려·재요청은 모델에게만 가는 내부 지시다 — 사용자 답에 그 사정(«완료 주장이 거부됐다»·«죄송합니다»)이 새지 않게 한다
 *  (10-14 OPT 점검: evidence·rejected 판정 14회가 사용자 답의 사과 문장으로 나왔다). */
export const GOAL_INTERNAL_NOTICE_RULE =
  '이 반려·재요청은 내부 지시다. 사용자에게 보이는 답에 «완료 주장이 거부됐다/어긋났다»·«죄송합니다» 같은 내부 사정을 쓰지 말고, 고친 결과와 사실만 말하라.';

/** TUI-GOAL-INTERIM-QUIET(0.2.36 · 대표 10-22 «이 멘트 출력할 필요 없어 보인다 · 왜 이런 구조?») —
 *  골이 열린 동안 반복마다 «아직 …못했습니다 · 완료 경로를 보고할 수 없습니다» 같은 최종 보고형 문단이 쌓였다
 *  (n8n 세션 u9yquv 실물: 반복 상한 8회 동안 4회). 중간 답은 진행 한 줄 · 최종 보고는 한 번만. */
export const GOAL_INTERIM_REPLY_RULE =
  '- 목표가 열려 있는 동안의 중간 답은 진행 한 줄(방금 한 것 · 다음 할 것)만 쓴다. «아직 …하지 못했습니다»·«…보고할 수 없습니다» 같은 미완 목록·최종 보고형 문단은 쓰지 마라 — 최종 보고(한 것 · 남은 것 · 증거)는 update_goal(complete|blocked) 때 또는 마지막 반복에서 한 번만 쓴다.';

/** 마지막 반복 직전에 붙이는 한 줄 — 상한으로 끝나도 최종 보고가 «한 번»은 남게. */
export const GOAL_FINAL_ITERATION_NOTE =
  '[last iteration] 이번이 이 목표의 마지막 반복이다. 이번에 끝내지 못하면 답 끝에 최종 보고를 한 번 써라: 한 것 · 남은 것 · 확인한 증거.';

/** ELN-OP-CHARACTER (대표 11-22) — 조율 자리(자리 원장 role=coordinator · OP)의 목표 루프 답 규칙.
 *  진단(DIAG-ELN-OP-COORDINATOR-1122 «캐릭터»): 3단 틀의 출처는 프롬프트가 아니라 이 루프 문면이었다 — 조율자는 결론 먼저 짧은 사실로. */
export const GOAL_COORDINATOR_REPLY_RULE =
  '- 이 자리는 조율 자리다. 답은 결론 먼저, 짧은 사실 보고로 쓴다(중간 답은 진행 한 줄). «한 것 · 남은 것 · 증거» 3단 틀은 사람이 그 형식을 요청했을 때만 쓴다.';

/** 조율 자리의 마지막 반복 줄 — 끝내지 못해도 3단 틀을 강제하지 않는다. */
export const GOAL_COORDINATOR_FINAL_ITERATION_NOTE =
  '[last iteration] 이번이 이 목표의 마지막 반복이다. 이번에 끝내지 못하면 답 끝에 결론 먼저 짧은 사실 보고를 한 번 써라(«한 것 · 남은 것 · 증거» 3단 틀은 사람이 그 형식을 요청했을 때만).';

/** 중간 답이 «최종 보고형»(미완 목록)인가 — 관측 전용(행동을 바꾸지 않는다). */
const INTERIM_REPORT_SHAPED = /(?:보고할 수 없|하지\s?못했습니다|못\s?했습니다|완료되지 않았|검증되지 않았|확인하지 못했|not (?:yet )?(?:verified|completed)|cannot report)/i;
// TUI-FINAL-ANSWER-COMPLETION(S5 · 10-12 S5-01 실측) — «단순 상태·상황 질문 턴»의 결정론 판별.
//   LLM 호출 0 — 질문 문면만으로 분류한다(AL-eb6797f3b7: 첫 조각은 결정론 분류만). 이 턴의 «완료»는
//   파일·시험이 아니라 완결 답변 자체다. 그 밖의 실제 골 턴(코딩·자리 운영·쓰기 지시)은 기존대로
//   update_goal 증거 게이트를 지킨다 — 필요한 작업 도구와 update_goal 을 같은 턴에 쓰는 경로는 그대로다.
export async function isSimpleStatusQuestionTurn(
  userText: string | undefined,
  ctx: TuiChatContext = {},
): Promise<boolean> {
  if (!userText) return false;
  const { classifyTuiChatIntent, isSeatOpsDirective } = await import('./short-question.js');
  if (isSeatOpsDirective(userText)) return false;
  const chat = classifyTuiChatIntent(userText, ctx);
  if (chat.goalLoop || chat.route === '코딩·구현') return false;
  if (chat.route === '조회') return true;
  // 읽기·분석 은 «판정기가 잡지 못한 나머지 전부»의 기본 라우팅이기도 하다(reason 'read') —
  // 작업 지시(예: 「네 편 영상 재촬영」)까지 상태 질문으로 들이면 진행 중인 골이
  // 미완 진행 한 줄 답에 완결 답으로 끊긴다(TUI-GOAL-INTERIM-QUIET 반례). 물음 형태만 수용한다.
  return chat.route === '읽기·분석' && chat.reason === 'short-question';
}

export function isInterimReportShaped(text: string): boolean {
  return INTERIM_REPORT_SHAPED.test(text);
}

// TUI-FACT-TOOL-REPEAT — 턴 안에서 같은 값을 보장하는 안정 read-only 도구만 억제한다.
//   Registry-wide readOnly metadata는 없다(FU). Live/poll·stream-consuming 조회(MsgList,
//   ChecklistList, PtyShellPoll, AgentOutput), 외부 조회와 쓰기 동작은 이 좁은 목록 밖이다.
const GOAL_LOOP_READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set([
  'Read', 'Grep', 'Glob', 'ListDir', 'release_status', 'self_recall', 'ops_seats', 'decisions_pending', 'proact_meter',
]);

/** TUI-FACT-TOOL-REPEAT — 중복 판정 키: 도구명 + 인자의 stable 직렬화(키 순서와 무관하게 같은 내용=같은 키). */
function goalLoopReadOnlyCallKey(name: string, args: Record<string, unknown>): string {
  return `${name}:${stableSerializeToolArgs(args)}`;
}

function stableSerializeToolArgs(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? String(value);
  if (Array.isArray(value)) return `[${value.map(stableSerializeToolArgs).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableSerializeToolArgs(entry)}`);
  return `{${entries.join(',')}}`;
}

type ReadOnlyRepeatCacheEntry =
  | { kind: 'inflight'; pending: Promise<unknown> }
  | { kind: 'ok'; result: unknown }
  | { kind: 'error'; error: unknown };

/** TUI-FACT-TOOL-REPEAT — 오류 캐시 적중 시 재호출 없이 돌려주는 억제 안내: 실패 근거를 실어
 *  이 도구를 다시 호출하지 말고, 이 실패를 설명하는 최종 답으로 종결하게 유도한다. */
function buildReadOnlyRepeatSuppressedNotice(name: string, error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  return `[tool repeat suppressed] ${name} 은(는) 이 턴에서 이미 같은 인자로 실패했습니다(오류: ${reason}). `
    + `재시도는 억제되어 실제로 실행하지 않았습니다 — 이 도구를 다시 호출하지 말고, 이 실패 근거를 설명하는 최종 답을 지금 작성하세요.`;
}

/** 목표 실행 계약 — 첫 turn 앞에 leading system 메시지로 주입. codex 자체 prompt.md /
 *  ext-goal continuation.md 의 지속·anti-shrink·증거완료 언어 이식. ASCII + 한국어. */
export const GOAL_SYSTEM_PREAMBLE = [
  '[goal execution contract]',
  '- 이 목표는 여러 턴에 걸쳐 지속된다. 한 턴이 끝난다고 목표를 지금 맞출 수 있는 크기로 축소하지 마라.',
  '- 더 쉽거나 안전하거나 테스트를 통과하기 쉬운 좁은 해법으로 대체하지 마라. 원래 목표를 끝까지 관철하라.',
  '- 완료는 증거로 판정한다. 모든 요구사항/산출물/검증에 대해 실제 현재 상태에서 증거를 확인하라. 불확실하거나 간접적인 증거는 미달성으로 보고 계속하라.',
  `- 목표가 실제로 완전히 끝났고 증거로 확인됐을 때만 ${UPDATE_GOAL_TOOL_NAME} 도구를 status="complete" 로 호출하고 evidence 에 그 증거를 적어 종료하라. 완료 신호는 이 도구 호출뿐이다(텍스트 문장이 아니다).`,
  '- 아직 할 일이 남았으면 멈추거나 허락을 구하지 말고 다음 최고가치 스텝을 바로 실행하라.',
  '- 외부 이벤트(자식 완료 노크·우편·깨움·판정)를 기다리는 차례면 폴링하지 말고 update_goal(status="waiting") 으로 대기 선언 후 턴을 닫아라 — 완료 이벤트가 다음 턴을 연다.',
  GOAL_INTERIM_REPLY_RULE,
  `- [continue]·[finalize]·[evidence required]·[evidence mismatch]·[tool call rejected] 같은 반려·재요청은 내부 지시다. 사용자에게 보이는 답에 «완료 주장이 거부됐다/어긋났다»·«죄송합니다» 같은 내부 사정을 쓰지 말고, ${UPDATE_GOAL_TOOL_NAME} 호출도 답에서 설명하지 마라.`,
].join('\n');

/** 조율 자리의 목표 계약 — 중간·최종 보고 규칙 한 줄만 조율자 규칙으로 바꾼다(나머지 계약은 같다). */
export const GOAL_COORDINATOR_SYSTEM_PREAMBLE = GOAL_SYSTEM_PREAMBLE.replace(GOAL_INTERIM_REPLY_RULE, GOAL_COORDINATOR_REPLY_RULE);

/** 미완 판정 시 재주입하는 continuation 프롬프트(user turn). */
export const GOAL_CONTINUATION_PROMPT = [
  '[continue]',
  '아직 목표가 완료로 증명되지 않았다. 완료를 미리 선언하지 말고, 현재 상태 대비 실제로 검증하라:',
  '남은 요구사항을 식별하고, 다음 최고가치 스텝을 지금 도구로 실행하라.',
  '이미 사용자에게 한 답을 다시 쓰지 마라 — 새 사실이 없으면 텍스트 없이 update_goal 만 호출하라.',
  '이번 반복의 답은 진행 한 줄만 쓴다(미완 목록·«보고할 수 없습니다» 같은 최종 보고형 문단 금지 — 최종 보고는 complete|blocked 때 한 번).',
  // evidence-audit(ref codex ext/goal continuation.md:41,51) — 스푸핑·조기완료 차단.
  '완료 증거로 의도/부분진전/이전 작업 기억/그럴듯한 답을 쓰지 마라. 현재 상태(파일·명령출력·테스트결과·PR·런타임 동작)를 실제로 확인한 증거만 인정한다.',
  '예산이 곧 소진된다거나 그만두고 싶다는 이유로 완료를 선언하지 마라.',
  `진짜로 진행이 막혔고(같은 장애가 반복) 대안도 없을 때만 ${UPDATE_GOAL_TOOL_NAME} 도구를 status="blocked" 로 호출하고 무엇이 왜 막혔는지 evidence 에 적어라. 단지 어렵거나 느리거나 불확실하다는 이유로는 쓰지 마라.`,
  `모든 요구사항이 증거로 충족됐다면, ${UPDATE_GOAL_TOOL_NAME} 도구를 status="complete" + evidence 로 호출해 종료하라.`,
  `외부 결과만 기다리는 상태면 ${UPDATE_GOAL_TOOL_NAME} 도구를 status="waiting" + evidence 로 대기 선언하고 턴을 닫아라 — 폴링 금지, 완료 이벤트가 다음 턴을 연다.`,
  GOAL_INTERNAL_NOTICE_RULE,
].join('\n');

/** 감독 메모 블록의 머리말 — 자식이 「이것은 부모가 보낸 것」임을 «구별»하게 한다. */
const SUPERVISOR_MEMO_HEADER = '[감독 메모 — 부모가 보냄. 지금 계획을 대체하지 말고 함께 반영하라]';

/** read-back 게이트 — 텍스트로만 완료를 주장(마커·산문)했을 때 재주입. 완료의 유일한
 *  authoritative 신호가 구조화 도구임을 다시 요구(ralph 재검증). */
export const GOAL_READBACK_PROMPT = [
  '[finalize]',
  `완료를 텍스트로만 말했다. 텍스트 문장은 완료 신호가 아니다 — 완료가 사실이면 ${UPDATE_GOAL_TOOL_NAME} 도구를 status="complete" 로 호출하고 evidence 에 현재 상태에서 실제로 확인한 증거(파일·명령출력·테스트·PR)를 적어라.`,
  '아직 미충족 항목이 있으면 완료를 주장하지 말고 다음 스텝을 지금 실행하라.',
  '이미 사용자에게 한 답을 다시 쓰지 마라 — 새 사실이 없으면 텍스트 없이 update_goal 만 호출하라.',
  GOAL_INTERNAL_NOTICE_RULE,
].join('\n');

/** ONE-RUN-WAITS-HERE — what a run without a next turn is told in place of «close the turn, an event opens the next one». */
const ONE_RUN_WAIT_RULE = '이 실행은 한 번뿐이라 다음 턴이 없다. 할 일은 직접 하라. 이미 띄운 서브에이전트의 결과가 꼭 필요하면 update_goal(status="waiting") 으로 말하라 — 이 실행이 여기서 기다렸다가 그 결과를 건네준다.';
const NEXT_TURN_WAIT_RULES = [
  '외부 이벤트(자식 완료 노크·우편·깨움·판정)를 기다리는 차례면 폴링하지 말고 update_goal(status="waiting") 으로 대기 선언 후 턴을 닫아라 — 완료 이벤트가 다음 턴을 연다.',
  `외부 결과만 기다리는 상태면 ${UPDATE_GOAL_TOOL_NAME} 도구를 status="waiting" + evidence 로 대기 선언하고 턴을 닫아라 — 폴링 금지, 완료 이벤트가 다음 턴을 연다.`,
  '완료도 차단도 아니고 외부 결과(자식 완료·판정·착지)를 기다리는 상태면 status="waiting" 으로 대기 선언 후 턴을 닫아라 — 같은 조회를 반복(폴링)하지 마라. 완료 이벤트가 다음 턴을 연다.',
];
/** The same contract for a run without a next turn. */
export function oneRunWords(text: string): string {
  return NEXT_TURN_WAIT_RULES.reduce((said, rule) => said.replace(rule, ONE_RUN_WAIT_RULE), text)
    .replace('waiting=외부 이벤트 대기(폴링 금지 · 완료 이벤트가 다음 턴을 엶)', 'waiting=띄운 서브에이전트의 결과를 이 실행 안에서 기다림');
}

/** ONE-RUN-WAITS-HERE — a run without a next turn declared «waiting», and none of its helpers is alive. */
export const GOAL_NO_NEXT_TURN_PROMPT = [
  '[no next turn]',
  '이 실행은 한 번뿐이다. 턴을 닫으면 프로세스가 끝나고, 완료 이벤트로 다시 열리지 않는다. 기다릴 서브에이전트도 남아 있지 않다.',
  '기다리던 것을 지금 직접 확인하고, 남은 일을 여기서 끝까지 하라.',
].join('\n');

/** GOAL-LOOP-INTENT-STALL (0.2.24 · OP or-audit-1010) — 구현 자식이 «도구를 한 번도 안 부르고 말만 한 턴»에
 *  넣는 재촉. hermes-agent stall guard(`agent/turn_final_response.py` 172-205)를 본떴다.
 *  ⛔ 기존 프롬프트 상수는 건드리지 않는다 — 재촉 문면은 이 상수 하나뿐이다. */
export const GOAL_INTENT_STALL_PROMPT = [
  '[act now]',
  '말로 계획만 적고 도구를 하나도 호출하지 않았다. 지금 바로 실제로 도구를 호출해 첫 스텝을 실행하라(예: 대상 파일 읽기).',
  '설명 문장만으로 이 턴을 끝내지 마라.',
].join('\n');

/** 재촉 상한 — 이 횟수를 쓰고도 텍스트만이면 종전 ④(텍스트 수용)로 그대로 떨어진다. */
export const GOAL_INTENT_STALL_MAX_REPROMPTS = 2;

/** 재촉 가드가 켜지는 provider — 구현 자식을 내는 provider 전부(10-11 · 첫 조각 #25876 은 OpenRouter 한정이었다 ·
 *  실측 GLM Flash 첫 턴 40토큰 말만 하고 abandoned). 재촉은 «도구 0회·텍스트만» 턴에만 걸리므로 도구를 부르는 자식에는 영향이 없다.
 *  목록 밖 provider(local 등)는 종전 그대로 바로 수용한다. */
export const GOAL_INTENT_STALL_PROVIDERS: ReadonlySet<string> = new Set(['openrouter', 'openai-codex', 'anthropic', 'grok', 'bedrock']);

/** evidence 누락 complete 재주입 — update_goal(complete) 를 호출했으나 evidence 가 비었을 때. */
export const GOAL_EVIDENCE_REQUIRED_PROMPT = [
  '[evidence required]',
  `${UPDATE_GOAL_TOOL_NAME}(status="complete") 를 호출했지만 evidence 가 비어 있어 완료로 인정하지 않는다.`,
  '현재 상태(파일·명령출력·테스트결과·PR)에서 실제로 확인한 증거를 evidence 에 채워 다시 호출하거나, 미충족 항목을 마저 실행하라.',
  GOAL_INTERNAL_NOTICE_RULE,
].join('\n');

/** evidence-mismatch 반려 재주입 (OH8 후속 PR-2) — update_goal(complete) 를 호출했으나 그 턴까지의
 *  마지막 `run_tests` 결과가 ok=false(fail>0 또는 미매칭 필터)일 때. 모델이 evidence 텍스트에 무엇을
 *  적었든 실제 툴 출력(spoofable 하지 않은 구조체)의 ok 를 반증으로 쓴다. 구체 수치(fail·unmatched)를
 *  주입해 테스트를 통과시키거나 완료 주장을 철회하도록 유도. `{n}` 은 채워질 자리표시 없이 런타임 조립. */
export function buildEvidenceMismatchPrompt(fail: number, unmatchedFilters: readonly string[]): string {
  const unmatched = unmatchedFilters.length > 0 ? `[${unmatchedFilters.join(', ')}]` : '(none)';
  return [
    '[evidence mismatch]',
    `${UPDATE_GOAL_TOOL_NAME}(status="complete") 를 호출했지만 마지막 run_tests 결과가 실패/미매칭이다 ` +
      `(fail=${fail}, unmatched=${unmatched}). 완료 증거와 실제 테스트 결과가 어긋난다 — 완료로 인정하지 않는다.`,
    '테스트를 실제로 통과시키거나(fail=0 · 모든 필터 매칭), 완료 주장을 철회하고 남은 작업을 마저 실행하라.',
    '통과한 run_tests 없이 complete 를 다시 주장하지 마라.',
    GOAL_INTERNAL_NOTICE_RULE,
  ].join('\n');
}

/** Same-turn followup-guard rejections contradict a completion claim. */
export function buildRejectedToolCompletionPrompt(rejectedTools: readonly string[]): string {
  return [
    '[tool call rejected]',
    `${UPDATE_GOAL_TOOL_NAME}(status="complete") 를 호출했지만 이 turn 에 ${rejectedTools.join(', ')} 도구 호출이 거부되어 실행되지 않았다. 완료 증거와 실제 도구 결과가 어긋난다 — 완료로 인정하지 않는다.`,
    '거부된 작업을 실제로 다시 실행하거나 완료 주장을 철회하고 남은 작업을 마저 실행하라.',
    GOAL_INTERNAL_NOTICE_RULE,
  ].join('\n');
}

/** TUI-GOAL-REPEAT-ANSWER(0.2.32) — goal loop 반복에서 모델이 이전 답을 다시 말할 때 화면에
 * 같은 답이 두 번 그려지는 중복을 스트림 쪽에서 가려내는 «읽기-되돌림 인사(readback preface)»
 * 문형. completion 판정의 readbackPreface(이 파일 하단 duplicate-answer 판정)와 같은 문형을
 * 스트림 쪽에서도 쓴다 — 화면 중복 제거와 원장 중복 제거가 같은 모양을 같은 것으로 본다. 스트림은
 * 문형이 한 글자씩 이어지는 중에도 판정해야 하므로(regex 전체 매칭이 아니라) 어구를 펼쳐둔 목록이다. */
const GOAL_REPEAT_READBACK_VERBS = [
  '', '했습니다', '했지만', '해보니', '해 보니', '해봤지만', '해 봤지만', '했으나', '했는데',
] as const;
const GOAL_REPEAT_READBACK_PHRASES: readonly string[] = [
  '확인 결과',
  ...GOAL_REPEAT_READBACK_VERBS.flatMap((verb) => (verb === ''
    ? ['다시 확인', '방금 다시 확인']
    : [`다시 확인${verb}`, `방금 다시 확인${verb}`])),
];
/** preface 뒤에 올 수 있는 구분자(여백·콜론·마침표 등) — 답 앞에 붙은 만큼 통째로 뗀다. */
const GOAL_REPEAT_PREFACE_SEPS = /^[\s:：,.!?。！？-]+/u;
/** TUI-GOAL-REPEAT-ANSWER — 스트림 쪽 답 비교 정규화: 여백 종류를 하나로 접고 끝여백을 뗀다. */
function goalRepeatStreamNormalize(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** TUI-GOAL-REPEAT-ANSWER — «읽기-되돌림 인사(readback preface) ⊕ 답»에서 인사+구분자를 뗀 나머지(답
 * 부분)를 돌려준다. 인사가 없으면 원문 그대로. 골 루프의 화면 중복 제거(스트림 대기·버림)와 브리지의
 * 재표면화 판정(이미 그린 답인가)이 같은 문형을 같은 것으로 보게 하려고 내보낸다. */
export function stripGoalRepeatReadbackPreface(text: string): string {
  for (const phrase of GOAL_REPEAT_READBACK_PHRASES) {
    if (text.startsWith(phrase)) return text.slice(phrase.length).replace(GOAL_REPEAT_PREFACE_SEPS, '');
  }
  return text;
}

export interface GoalLoopOptions {
  /** 목표 문구(관측·프레이밍용). 생략 시 마지막 user 메시지에서 추출. */
  objective?: string;
  /** ACP 대화형 호출자는 false로 기존 provider 재호출 유지; 비대화형·직접 실행은 기본 단축. */
  terminalCompletionShortcut?: boolean;
  /** across-turn 최대 반복. 폭주 방지 하드캡. 기본 8. (ralph max_iterations 류) */
  maxIterations?: number;
  /** 연속 무진전(동일 tool 시그니처 반복) 허용 횟수 → 초과 시 no_progress 종료로 caller 가
   *  HITL 표면화. 기본 2. spin 방지 레일(ref lazycodex RESUME_CAP). */
  noProgressLimit?: number;
  /** goal preamble 주입 여부. 기본 true. 이미 caller 가 목표 계약을 넣었으면 false. */
  injectPreamble?: boolean;
  /** context-pressure bail — 모델 컨텍스트 윈도우(토큰). 재주입 직전 관측된 input 토큰이
   *  이 값 * ratio 를 넘으면 오버플로 윈도우에 continuation 을 밀어넣지 않고 context_pressure
   *  로 종료해 caller 가 compact 후 재개하게 한다(ref ext/goal anti-spin: overflow 재주입 금지).
   *  0/미지정 = bail 비활성(윈도우 미상). bridge 가 resolveModelContextWindow 로 주입. */
  contextTokenLimit?: number;
  /** context-pressure 임계 비율. 기본 0.85(elanous chat.autoCompact triggerRatio 정합). */
  contextPressureRatio?: number;
  /** 테스트 seam — runCoreTurn 주입(모듈 mock 오염 회피). 기본 = 실제 runCoreTurn. */
  runTurn?: (ctx: CoreTurnContext) => Promise<CoreTurnResult>;
  /** Drain evidence that arrived while the previous iteration was running. */
  drainIterationMessages?: () => readonly LLMMessage[];
  /** ONE-RUN-WAITS-HERE — given by a caller whose process ends with this loop (an implementing body). «waiting» does not close such a run:
   *  the loop waits here for a helper, or tells the model that nothing is coming. Omitted = a later event opens the next turn, as before. */
  awaitHelpers?: (signal: AbortSignal) => Promise<readonly LLMMessage[]>;
  /** Test seam — process-owned lifecycle bridge attach. */
  attachLifecycleBridge?: (bus: ChannelBus, runId: string) => () => void;
  /** Test seam — snapshot the child worktree at successful completion. */
  changedFiles?: (cwd: string) => string[];
  /** Test seam — drain external soft-control at iteration entry. */
  drainControlInbox?: (spaceId: string) => ControlInboxDrain;
  /** Test seam — consume only an external stop latch after each tool result. */
  drainSoftStopControlInbox?: (spaceId: string) => ControlInboxDrain;
  /** Test seam — restore a memo consumed by a racing full drain when stop wins. */
  enqueueControlMemo?: (spaceId: string, memo: string | ControlMemoPayload) => void;
  /** Test seam — running harness/TUI space id. */
  controlSpaceId?: string | null;
  /** Test seam — file-backed child liveness heartbeat. Default starts the workspace-file writer. */
  startLivenessHeartbeat?: typeof startChildLivenessHeartbeat;
  /** GOAL-LOOP-INTENT-STALL — 구현 자식의 LLM provider. GOAL_INTENT_STALL_PROVIDERS 에 있을 때만 «도구 0회·텍스트만» 턴을
   *  최대 2번 재촉한다. 생략하면 harness role 이 executor 인 프로세스에서만 활성 provider 로 푼다.
   *  null = 가드 꺼짐. 시험은 이 인자를 명시해 env 에 기대지 않는다. */
  intentStallProvider?: string | null;
  /** TUI-H1-SEAT-GOALLOOP(#29 처방) — 자리 TUI 의 운영·읽기 지시를 goal loop 로 되돌린 턴에서만 참.
   *  update_goal(complete) 의 evidence 가 비었을 때 «증거 없음» 반려(재주입) 대신 그 턴의 (비지 않은) 답을 증거로 받아 끝낸다
   *  (10-14 OPT: 완료 선언 → 증거 부족 반려 → 재호출이 14회 · 사용자 답에 사과 문장). 시험 실패·거부된 도구 반려는 그대로다. */
  lenientCompletionEvidence?: boolean;
  /** TUI-SEAT-TURN-CAP — 자리 TUI 의 goal loop 에서만 준다(브리지가 route.reason 'seat-*' 로 판정). 없으면 상한·idle 판정 0(종전).
   *  ⓐ core 턴 1회당 도구 수·벽시계 상한 — 닿으면 넘는 도구는 실행하지 않고 «한 줄 진행 요약 ⊕ 턴 마감» 을 안내,
   *     턴이 끝나면 stopReason 을 max_turns 로 두고 다음 반복으로 잇는다(반복 하드캡 maxIterations 는 그대로).
   *  ⓑ 같은 core 턴의 «새 항목 0» 우편 조회가 연속 idleEmptyMsgListLimit 번이면 «할 일 0» 으로 goal 을 완료한다(idle-no-work). */
  seatTurnCap?: SeatTurnCapConfig & { seat: string };
  /** SEAT-CAP-RESUME-NOTICE(연속 큐 미재개) — 상한 소진으로 자리 턴을 마감하기 직전 정확히 1회.
   *  e3cd96b01d 설계(같은 루프 reinject 금지·«사람·다음 자리 턴이 재개»)를 존중해 재개 자체는 하지 않고
   *  호스트가 자리 우편함에 재개 안내를 남길 수 있게 훅만 제공한다. 생략하면 동작 변화 0.
   *  update_goal(complete)+비지 않은 evidence 로 끝나는 경로에서는 발화하지 않는다. */
  onSeatCapExhausted?: (info: { seat: string; finalText: string; iterations: number }) => void | Promise<void>;
  /** Test seam — 벽시계(ms). 기본 Date.now. */
  now?: () => number;
  /** Test seam — accelerate the seat wall-clock cap in simulator scenarios. */
  scheduleSeatWallCap?: (callback: () => void, delayMs: number) => { dispose(): void };
  /** HARNESS-ADVISOR-CHECKPOINTS — 모델 오케스트레이션 코어의 강 모델 조언(계획 직전 · 같은 오류 2회 · 완료 직전).
   *  생략 = 상담·기록 없음(종전 그대로). 그림자에서는 코어가 «상담했을 것»만 적고 undefined 를 돌려준다. */
  advisor?: CoreAdvisor;
}

/** TUI-SEAT-TURN-CAP — 상한·idle 안내 «뒤» 에도 도구 호출이 이만큼 넘게 오면 그 core 턴을 끝낸다. */
const SEAT_CAP_REFUSAL_BACKSTOP = 3;

export type GoalLoopStopReason =
  | CoreTurnStopReason        // aborted | error | end_turn | max_turns (마지막 turn 것)
  | 'goal_complete'           // update_goal(complete)+evidence 로 완료 선언
  | 'soft_stop'               // 외부 inbox stop — 현재 iteration 완료 후 다음 iteration 미진입
  | 'max_iterations'          // 반복 하드캡 도달
  | 'no_progress'             // 연속 무진전 → HITL 필요
  | 'context_pressure'        // 컨텍스트 오버플로 임박 → compact 후 재개 필요
  | 'waiting';                // ELN-WAIT-NOT-POLL — 외부 이벤트 대기 선언으로 종결(완료 아님 · 이벤트가 다음 턴을 엶)

export interface GoalLoopResult {
  toolBudgetExhausted?: true;
  finalText: string;
  iterations: number;
  stopReason: GoalLoopStopReason;
  /** 목표가 증거 기준 완료로 선언됐는지(update_goal(complete)+evidence 감지). */
  goalComplete: boolean;
  /** SEAT-HUMAN-GOAL-PIN ②(OP #131052): goal_complete 종결의 완료 경로 — 핀 해제는 'update_goal' 만. */
  completionVia?: 'update_goal' | 'structured-final-phase' | 'status-question-final-answer';
  /** `auth_rejected` 로 끝났을 때 — 마지막 코어 턴의 공급자 오류 원문(비밀값 가림). */
  errorMessage?: string;
}

/** 완료 마커 감지(deprecated fallback) — 마커가 산문 안에 우연히 포함(예: "상수 값은
 *  GOAL-COMPLETE 이다")돼도 오완료하지 않도록 **단독 줄**로만 인정한다. 이제 이 신호는
 *  완료를 확정하지 않고 read-back 게이트로만 쓴다. */
function hasCompletionMarker(text: string): boolean {
  return text.split('\n').some((line) => line.trim() === GOAL_COMPLETE_MARKER);
}

/** blocked 마커 감지(deprecated fallback) — 단독 줄만 인정(완료 마커와 동형). */
function hasBlockedMarker(text: string): boolean {
  return text.split('\n').some((line) => line.trim() === GOAL_BLOCKED_MARKER);
}

/** 이 turn 의 새 메시지에서 **거부된** 도구 호출 이름을 모은다(중복 제거).
 *  판정 근거는 툴루프 가드의 canonical 거부 스텁 하나이며, 문자열은 `src/llm.ts` 가 소유한다
 *  (`getToolLoopPhaseRejectedTools`) — 여기서 접두사를 다시 하드코딩하지 않는다. */
function findRejectedToolCalls(newMessages: readonly LLMMessage[]): string[] {
  const rejected = new Set<string>();
  for (const message of newMessages) {
    if (typeof message.content === 'string') continue;
    for (const block of message.content) {
      if (block.type !== 'tool_result') continue;
      const contents = typeof block.content === 'string'
        ? [block.content]
        : block.content.filter((item) => item.type === 'text').map((item) => item.text);
      for (const content of contents) {
        for (const name of getToolLoopPhaseRejectedTools(content) ?? []) rejected.add(name);
      }
    }
  }
  return [...rejected];
}

/** `streamLLMWithTools` 의 빈 턴·예산 포기 경고(`buildNoFinalSynthesisNotice`) 문면 — 완료 판정 관측에서 «답 없음»으로 센다.
 *  머리 표지만 보지 않고 런타임 문장까지 맞춰, 그 표지를 인용한 정상 답을 «경고»로 세지 않는다. */
const NO_FINAL_SYNTHESIS_NOTICE = /\[NO FINAL SYNTHESIS\] The model (?:stopped after repeated empty turns|used the available tool-loop turns without writing a plain-text answer)\./;
const KNOWN_ANSWER_RESEARCH_TOOLS: ReadonlySet<string> = new Set([
  'Agent', 'skill_exec', 'WebSearch', 'WebFetch', 'OmniSearch',
]);

export function validGoalWait(args: Record<string, unknown>): boolean {
  return args.status !== 'blocked' && args.status !== 'waiting'
    || (Number.isInteger(args.attempts) && (args.attempts as number) >= 2
      && typeof args.nextCheck === 'string' && args.nextCheck.trim().length > 0);
}

/** 이 turn 의 새 메시지에서 마지막 `update_goal` 도구 호출을 찾아 구조화 종결 상태를
 *  반환한다. status 가 enum 밖이면 무시(null). evidence/reason 은 문자열만 수용. */
function findGoalUpdate(
  newMessages: readonly LLMMessage[],
): { status: 'complete' | 'blocked' | 'waiting'; evidence: string; reason?: string } | null {
  let found: { status: 'complete' | 'blocked' | 'waiting'; evidence: string; reason?: string } | null = null;
  for (const m of newMessages) {
    if (typeof m.content === 'string') continue;
    for (const b of m.content as ContentBlock[]) {
      const bb = b as { type?: string; name?: string; input?: Record<string, unknown> };
      if (bb.type !== 'tool_use' || bb.name !== UPDATE_GOAL_TOOL_NAME) continue;
      const inp = bb.input ?? {};
      const status = inp.status === 'complete' ? 'complete' : inp.status === 'blocked' ? 'blocked' : inp.status === 'waiting' ? 'waiting' : null;
      if (!status || !validGoalWait(inp)) { found = null; continue; }
      found = {
        status,
        evidence: typeof inp.evidence === 'string' ? inp.evidence : '',
        ...(typeof inp.reason === 'string' ? { reason: inp.reason } : {}),
      };
    }
  }
  return found;
}

/** 이 턴의 도구 호출 시그니처(이름+args). 직전 턴과 동일하면 spin(무진전)으로 본다.
 *  ref lazycodex rail#5(ledger movement) 근사 — 관측 가능한 새 활동이 없으면 재주입해도 헛돈다.
 *  update_goal 은 종결 신호라 시그니처에서 제외(완료/차단 선언은 spin 이 아니다). */
function toolCallSignature(newMessages: readonly LLMMessage[]): string {
  const calls: string[] = [];
  for (const m of newMessages) {
    if (typeof m.content === 'string') continue;
    for (const b of m.content as ContentBlock[]) {
      const bb = b as { type?: string; name?: string; input?: unknown };
      if (bb.type === 'tool_use' && bb.name !== UPDATE_GOAL_TOOL_NAME) {
        calls.push(`${bb.name}:${JSON.stringify(bb.input ?? {})}`);
      }
    }
  }
  return calls.join('|');
}

/** 이 across-turn 이 실제 "진전"을 냈는지 — 도구를 호출했으면(tool_use) 진전으로 본다.
 *  순수 텍스트만 나온 턴은 진전 없음(모델이 답만 하고 멈춤). update_goal 도 도구 활동으로 본다. */
function hadToolActivity(newMessages: readonly LLMMessage[]): boolean {
  for (const m of newMessages) {
    if (typeof m.content === 'string') continue;
    for (const b of m.content as ContentBlock[]) {
      if ((b as { type?: string }).type === 'tool_use') return true;
    }
  }
  return false;
}

function extractObjective(messages: readonly LLMMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i]!;
    if (m.role !== 'user') continue;
    if (typeof m.content === 'string') return m.content.slice(0, 200);
    const text = (m.content as ContentBlock[])
      .filter((b): b is { type: 'text'; text: string } =>
        (b as { type?: string }).type === 'text' && typeof (b as { text?: string }).text === 'string')
      .map((b) => b.text).join(' ');
    if (text) return text.slice(0, 200);
  }
  return '(objective unknown)';
}

/**
 * across-turn 목표 실행 루프. `runCoreTurn` 을 목표 완료(증거 게이트)까지 반복한다.
 *
 * 종료 조건:
 *   - goal_complete   : update_goal(complete)+evidence → 목표 달성(authoritative).
 *   - max_iterations  : 반복 하드캡 도달(미완이지만 예산 소진).
 *   - no_progress     : 연속 무진전 / update_goal(blocked) 3연속 / read-back 2회 무응답(caller→HITL).
 *   - context_pressure: 컨텍스트 오버플로 임박(caller 가 compact 후 재개).
 *   - aborted/error   : 마지막 runCoreTurn 이 취소/에러.
 *   - end_turn(순수 텍스트·도구 없음): 모델이 도구 없이 답만 함 = 목표성 작업 아님
 *     (일상 대화). 재주입 없이 그대로 수용(불필요한 루프 방지).
 *
 * 관측: 매 반복 `goal.loop` 카테고리(iteration/verdict/toolActivity) — 제1원칙.
 */
export async function runGoalLoop(
  ctx: CoreTurnContext,
  opts: GoalLoopOptions = {},
): Promise<GoalLoopResult> {
  const maxIterations = opts.maxIterations ?? 8;
  const objective = opts.objective ?? extractObjective(ctx.messages);
  const runTurn = opts.runTurn ?? runCoreTurn;
  const snapshotChangedFiles = opts.changedFiles ?? changedFiles;
  const contextTokenLimit = opts.contextTokenLimit ?? 0;
  const contextPressureRatio = opts.contextPressureRatio ?? 0.85;
  const controlSpaceId = opts.controlSpaceId === undefined ? getHarnessSpace()?.id || null : opts.controlSpaceId;
  const explicitControlInboxDir = process.env[CONTROL_INBOX_DIR_ENV]?.trim() || undefined;
  const drainControl = opts.drainControlInbox ?? ((spaceId: string) => drainControlInbox(spaceId, { explicitInboxDir: explicitControlInboxDir }));
  const drainSoftStop = opts.drainSoftStopControlInbox ?? ((spaceId: string) => drainSoftStopControlInbox(spaceId, { explicitInboxDir: explicitControlInboxDir }));
  const restoreControlMemo = opts.enqueueControlMemo ?? ((spaceId: string, memo: string | ControlMemoPayload) => enqueueControlMemo(spaceId, memo, { explicitInboxDir: explicitControlInboxDir }));

  // ⭐ 표면 판정 입력은 «루프 진입 시 한 번» 정하고 아래로는 인자로만 내려간다.
  //   ⛔ 왜: 이 루프는 라운드 사이에 «기계가 쓴» user 메시지를 여섯 자리에서 밀어 넣는다
  //     (증거요구·계속진행·리드백·재시도 둘). runCoreTurn 이 매 라운드 「마지막 user 메시지」를
  //     다시 읽으면 2라운드부터 그 «기계 문장»으로 표면이 갈린다.
  //   ✅ 진입 시점의 messages 에는 아직 그 기계 문장이 «없다» ⇒ 여기서 뽑은 값이 이 턴의 사람 문장이다.
  //   ⛔ 고정 prefix 사전으로 「기계 문장인지」를 판별하지 «않는다» — 미등록·변형 프롬프트를 오판하기 때문이다.
  const surfaceUserText = ctx.userText ?? extractRecentUserText(ctx.messages);
  // TUI-FINAL-ANSWER-COMPLETION(S5) — 이 턴이 «단순 상태·상황 질문»인가(결정론 분류 · LLM 호출 0).
  //   seatTurnCap 유무를 자리 TUI 판정 신호로 넘긴다 — 자리의 읽기·운영 지시는 기존대로 골 루프를 탄다.
  const statusQuestionTurn = await isSimpleStatusQuestionTurn(
    surfaceUserText,
    { seat: opts.seatTurnCap != null },
  );
  const { classifyKnownAnswerRoute } = await import('./short-question.js');
  const hasAssistantContext = ctx.messages.some((message) => message.role === 'assistant');
  const knownAnswerRoute = surfaceUserText ? classifyKnownAnswerRoute(surfaceUserText, hasAssistantContext) : null;
  const harnessRunId = getHarnessRunId();
  const runAttribution = harnessRunId ? { runId: harnessRunId } : {};
  let knownAnswerResearchUnlocked = false;
  if (knownAnswerRoute) {
    debug.log('core-turn.route-why', knownAnswerRoute.answerFromModel ? 'research-suppressed' : 'research-available', {
      sessionId: ctx.sessionId, ...runAttribution, reason: knownAnswerRoute.reason,
    });
  }

  // 목표 계약 주입(첫 turn 앞). caller 가 이미 넣었으면 injectPreamble:false.
  const messages: LLMMessage[] = [...ctx.messages];
  const advisor = opts.advisor;
  // HARNESS-ADVISOR-CHECKPOINTS — 턴 뒤 같은 오류 상담의 조언은 다음 재주입에 싣는다.
  let pendingAdvice: string | undefined;
  const pendingSameErrors: string[] = [];
  // ELN-OP-CHARACTER — 자리 신원(seatTurnCap.seat)이 원장상 조율 자리면 보고 규칙만 조율자 문면으로.
  const coordinatorSeat = isCoordinatorSeat(opts.seatTurnCap?.seat);
  const finalIterationNote = coordinatorSeat ? GOAL_COORDINATOR_FINAL_ITERATION_NOTE : GOAL_FINAL_ITERATION_NOTE;
  if (opts.injectPreamble !== false) {
    messages.unshift({ role: 'system', content: coordinatorSeat ? GOAL_COORDINATOR_SYSTEM_PREAMBLE : opts.awaitHelpers ? oneRunWords(GOAL_SYSTEM_PREAMBLE) : GOAL_SYSTEM_PREAMBLE });
  }
  // TUI-GOAL-INTERIM-QUIET r2 — 반복이 한 번뿐이면 재주입이 없으니 «마지막 반복» 줄을 첫 turn 앞에 둔다.
  if (maxIterations <= 1) {
    messages.splice(opts.injectPreamble !== false ? 1 : 0, 0, { role: 'system', content: finalIterationNote });
  }
  // ELN-GLM-TOOL-EFFICIENCY — 자리 모드에만 도구 묶음 지침을 목표 계약 바로 뒤에 싣는다(안내문 · 동작 분기 0).
  if (opts.seatTurnCap != null) {
    messages.splice(opts.injectPreamble !== false ? 1 : 0, 0, { role: 'system', content: SEAT_TOOL_BATCHING_GUIDELINE });
  }

  // 종결 선언 도구를 모델 catalog 에 주입. dispatch 는 루프가 가로채 benign ack 를 준다.
  // Its contract, its prompts and its tool all say the same: there is no next turn.
  const words = opts.awaitHelpers ? oneRunWords : (text: string): string => text;
  const updateGoalSpec = opts.awaitHelpers ? JSON.parse(JSON.stringify(buildUpdateGoalToolSpec()), (_key, value: unknown) => typeof value === 'string' ? oneRunWords(value) : value) as LLMToolSpec : buildUpdateGoalToolSpec();
  const tools: LLMToolSpec[] = [...ctx.tools, updateGoalSpec];

  const noProgressLimit = opts.noProgressLimit ?? 2;
  const now = opts.now ?? Date.now;
  const seatTurnStartedAt = now();
  let seatTools = 0;
  let iterations = 0;
  let noProgress = 0;
  let blockedStreak = 0;
  let readbackStreak = 0;
  let evidenceMismatchRetried = 0;
  let rejectedToolCompletionRetried = 0;
  let lastSig = '';
  // ELN-PERSISTENCE-LADDER ③(§⑯) — 직전 턴 산물 토큰(진척 판정용).
  let lastTokens: ProgressTokens = EMPTY_PROGRESS_TOKENS;
  let lastInputTokens = 0;
  let delegateHinted = false;
  let toolCallsThisIteration = 0;
  // ELN-WAIT-NOT-POLL ②' — 이번 반복의 도구 활동이 «살아 있는 백그라운드 자식 peek(AgentOutput
  // not_ready)» 뿐인가: 폴링 대신 waiting 종결을 내리는 관측 플래그(dispatch·onToolResult 에서 갱신).
  let iterationOnlyLiveChildPeeks = true;
  // OP #128955/JUD-B #128953 — 혼합 대기 오완료 수리: 이 반복에서 살아 있는 자식 peek(AgentOutput
  // not_ready)을 «하나라도» 관측했는지. only-peeks 플래그와 달리 다른 도구(MsgList·RunShell 등)가
  // 섞여도 유지되며, idle-no-work 종결 시 goal_complete 가 아니라 waiting 을 내린다(자식 완료
  // 이벤트가 같은 목표를 재개한다).
  let iterationSawLiveChildPeek = false;
  // OH8 후속 PR-2 — 가장 최근에 관측된 `run_tests` 결과(구조체). complete 주장의 반증으로 쓴다.
  // 리셋 판단: iteration 경계에서 리셋하지 않고 "가장 최근 run_tests"를 last-wins 로 유지한다.
  //   근거(오완료 방지): 모델이 이전 턴에 테스트 실패를 보고도 이번 턴에 test 재실행 없이 complete 만
  //   주장하는 케이스에서, 리셋하면 last=null 이 되어 반려가 미발동한다 → 거짓완료 통과. 반면
  //   유지하면 마지막 실패를 기억해 반려한다. 완료를 통과시키려면 모델이 complete 하는 턴에서 test 를
  //   재실행해 ok=true 로 갱신(last-wins)해야 하므로, "그 턴의 마지막 run_tests가 ok" 의미도 보존된다.
  //   ※ 객체 홀더: onToolResult 클로저에서 변이하므로 let narrowing 대신 property 타입으로 읽는다.
  const runTests: { last: { ok: boolean; fail: number; unmatchedFilters: string[]; pass: number } | null } = { last: null };
  let lastResult: CoreTurnResult = { stopReason: 'end_turn', finalText: '' };
  let lastBlockedAnswer = '';
  // GOAL-LOOP-INTENT-STALL — provider 는 루프 진입 시 «한 번» 정한다. 런 전체 도구 활동은 누적한다.
  const intentStallProvider = await resolveIntentStallProvider(opts.intentStallProvider);
  const intentStallGuard = intentStallProvider !== null && GOAL_INTENT_STALL_PROVIDERS.has(intentStallProvider);
  let anyToolActivity = false;
  let askedHuman = false;
  let holdWithoutAttempt = false;
  let intentStallReprompts = 0;
  // GOAL-LOOP-MIDRUN-STALL — 도구를 쓴 «뒤»의 말뿐인 턴 재촉은 런당 1회뿐이다.
  let intentStallMidrunUsed = false;
  // TUI-FINAL-ANSWER-COMPLETION(S5) — 상태 질문 턴의 미완 보고형 답 재촉도 런당 1회뿐이다(④ 참조).
  let statusQuestionInterimReprompted = false;

  debug.log('goal.loop', 'start', {
    sessionId: ctx.sessionId, ...runAttribution, objective, maxIterations, noProgressLimit,
    contextTokenLimit, contextPressureRatio, intentStallGuard, intentStallProvider,
  }, { level: 'info' });
  const bus = getChannelBus();
  ensureProcessLifecycleBridge(bus, opts.attachLifecycleBridge ?? attachLifecycleBridge);
  publishGoalLifecycle(bus, 'started');
  // File-backed liveness starts before the first model/tool wait so a quiet child
  // still speaks on a fixed interval. Detach on every return and throw path.
  const stopLivenessHeartbeat = (opts.startLivenessHeartbeat ?? startChildLivenessHeartbeat)();
  let terminalPublished = false;
  const finish = (
    result: GoalLoopResult,
    completePayload?: { summary: string; changedFiles: readonly string[] },
  ): GoalLoopResult => {
    if (terminalPublished) return result;
    terminalPublished = true;
    if (!result.goalComplete && lastResult.toolBudgetExhausted && !ctx.signal.aborted
      && (result.stopReason === 'max_iterations' || result.stopReason === 'no_progress' || result.stopReason === 'max_turns'))
      result = { ...result, toolBudgetExhausted: true };
    try { debug.log('seat', 'turn-outcome', { sessionId: ctx.sessionId, askedHuman, holdWithoutAttempt, stopReason: result.stopReason }, { level: 'info' }); } catch { /* observation must not block completion */ }
    // TUI-H1-GOALLOOP-EMPTY-TAIL — 완료 판정 한 줄: 목표가 닫혔나(goal-complete) · 사람에게 보일 답이 있나
    //   (answer-present) · 둘 다 아니다(none — 빈 답이거나 «[NO FINAL SYNTHESIS]» 경고가 최종 답).
    try {
      const finalTrimmed = result.finalText.trim();
      const reason = result.goalComplete
        ? 'goal-complete'
        : finalTrimmed.length > 0 && !NO_FINAL_SYNTHESIS_NOTICE.test(finalTrimmed) ? 'answer-present' : 'none';
      debug.log('goal.loop', 'completion-verdict', {
        sessionId: ctx.sessionId, ...runAttribution,
        iterations, reason, stopReason: result.stopReason, finalChars: result.finalText.length,
      }, { level: 'info' });
    } catch {
      // Observability must not change the loop result.
    }
    try {
      if (result.goalComplete) {
        publishGoalLifecycle(bus, 'complete', completePayload ?? {
          summary: `Goal loop completed without an evidence-backed lifecycle summary (stopReason: ${result.stopReason}).`,
          changedFiles: [],
        });
      } else {
        publishGoalLifecycle(bus, 'failed', [result.stopReason, redactSecretText(result.finalText)].filter(Boolean).join(': '));
      }
    } catch (error) {
      debug.log('goal.loop', 'terminal-lifecycle-publish-failed', {
        sessionId: ctx.sessionId, ...runAttribution,
        iterations,
        stopReason: result.stopReason,
        goalComplete: result.goalComplete,
        error: error instanceof Error ? error.message : String(error),
      }, { level: 'warn' });
    }
    return result;
  };

  try {
  /** TUI-GOAL-INTERIM-QUIET — 골이 «실제로» 계속 열려 다음 반복을 재주입하는 모든 자리의 한 길목(r1 must-fix).
   *  ① 다음이 마지막 반복이면 어느 재주입이든 «최종 보고 한 번» 줄을 붙인다
   *  ② 관측은 여기서 — 완료·차단 신호가 반려돼 골이 열린 반복도 빠지지 않는다.
   *  ③ 상한에 닿았으면(다음 반복이 없다) 아무것도 하지 않는다 — 소비되지 않을 메시지·관측을 남기지 않는다(r2 must-fix). */
  const reinject = (content: string): void => {
    if (iterations >= maxIterations) return;
    const lastIteration = iterations === maxIterations - 1;
    const reportShaped = isInterimReportShaped(lastResult.finalText);
    try {
      debug.log('goal.loop', 'interim-reply', {
        sessionId: ctx.sessionId, ...runAttribution, iteration: iterations, lastIteration,
        reportShaped, finalChars: lastResult.finalText.length,
      }, { level: 'debug' });
    } catch { /* 관측 실패가 루프를 막지 않는다 */ }
    // Every non-empty reply that crosses a real iteration boundary is display-only interim;
    // the renderer's shared verdict decides whether it folds, independent of this loop's continuation reason.
    if (lastResult.finalText.trim()) ctx.callbacks?.onGoalInterim?.(lastResult.finalText, iterations);
    const nextIteration = iterations + 1;
    const toolBudget = ctx.maxToolTurns ?? TOOL_LOOP_MAX_TURNS_DEFAULT;
    // A run without a next turn is not told to hand its work to a helper in the background.
    const shouldAttachDelegateHint = !opts.awaitHelpers && shouldHintDelegate({
      iteration: nextIteration, maxIterations, toolCallsThisIteration, toolBudget,
      alreadyHinted: delegateHinted,
    });
    if (shouldAttachDelegateHint) {
      delegateHinted = true;
      const reason = toolBudget > 0 && toolCallsThisIteration >= toolBudget * 0.8
        ? 'tool-budget-80-percent' : 'work-remaining';
      try {
        debug.log('agent.delegate', 'hint', {
          sessionId: ctx.sessionId, ...runAttribution, iteration: nextIteration, reason,
        });
      } catch { /* 관측 실패가 재주입을 막지 않는다 */ }
    }
    const advice = pendingAdvice;
    pendingAdvice = undefined;
    messages.push({ role: 'user', content: [
      words(content),
      ...(advice ? [advice] : []),
      ...(lastIteration ? [finalIterationNote] : []),
      ...(shouldAttachDelegateHint ? [DELEGATE_HINT] : []),
    ].join('\n') });
  };
  /** true = the wait was done here and the next round goes on; false = this run may close as «waiting». */
  const waitedInPlace = async (): Promise<boolean> => {
    if (!opts.awaitHelpers || iterations >= maxIterations || ctx.signal.aborted) return false;
    const startedAt = now();
    const arrived = await opts.awaitHelpers(ctx.signal);
    if (ctx.signal.aborted) return false;
    messages.push(...arrived);
    debug.log('goal.loop', 'waited-in-place', { sessionId: ctx.sessionId, ...runAttribution, iterations, results: arrived.length, waitedMs: now() - startedAt }, { level: 'info' });
    blockedStreak = 0;
    reinject(arrived.length > 0 ? GOAL_CONTINUATION_PROMPT : GOAL_NO_NEXT_TURN_PROMPT);
    return true;
  };
  // ELN-WAIT-NOT-POLL ③' — read-only 중복 억제 캐시를 골 루프 단위로 상향(TUI-FACT-TOOL-REPEAT 턴 단위 계약 갱신):
  //   같은 읽기 도구+같은 인자의 반복은 iteration 경계를 넘어도 실제 실행 1회로 억제된다(폴링 턴 재생 방지).
  //   쓰기·외부 효과 dispatch 는 dispatchEffect 에서 캐시를 무효화한다 — 변경 뒤 읽기는 다시 실제 실행.
  const readOnlyRepeatCache = new Map<string, ReadOnlyRepeatCacheEntry>();
  let readOnlyRepeatGeneration = 0;
  const invalidateReadOnlyRepeatCache = () => {
    readOnlyRepeatGeneration += 1;
    readOnlyRepeatCache.clear();
  };
  while (iterations < maxIterations) {
    // ⭐ 외부 soft-stop 은 **다음 iteration 진입 직전**에 본다(리뷰 must-fix · 2026-07-30).
    //    ⛔ turn 직후에 두면 같은 iteration 의 결과 판정(goal_complete·blocked·error·
    //    context_pressure…)을 전부 건너뛰고 `goalComplete:false` 로 덮어 버린다 — 골이 완료된
    //    iteration 에서 stop 을 만나면 완료가 사라졌다. 계약은 *"현재 iteration 을 마친 뒤 종료"*
    //    이므로 판정은 아래 본문이 다 하고, stop 은 **재진입만** 막는다.
    //    ⊕ 첫 진입에서도 본다 — 사용자가 미리 걸어 둔 stop 이면 turn 을 쓰지 않고 끝내는 것이 맞다.
    if (controlSpaceId) {
      // sessionId가 없으면 메모 레코드는 다음 세션이 배달할 수 있게 그대로 둔다.
      // stop latch만 별도로 소비해 기존 soft-stop 계약은 유지한다.
      const stopControl = drainSoftStop(controlSpaceId);
      const peekedMemoEntries: NonNullable<ControlInboxDrain['peekedMemoEntries']> = stopControl.peekedMemoEntries
        ?? stopControl.peekedMemos?.map((body) => ({ body })) ?? [];
      const orderedPeekedMemoEntries = [
        ...peekedMemoEntries.filter((entry) => entry.structured?.urgency === 'urgent'),
        ...peekedMemoEntries.filter((entry) => entry.structured?.urgency !== 'urgent'),
      ];
      const peekedControlMemos = orderedPeekedMemoEntries.map((entry) => entry.body);
      const peekedReceivedCount = stopControl.peekedReceivedCount;
      const peekedUrgentCount = stopControl.peekedUrgentCount;
      const peekedMalformedFallbackCount = stopControl.peekedMalformedFallbackCount;
      if (stopControl.stop) {
        if (peekedControlMemos.length > 0) {
          debug.log('goal.loop', 'soft-stop-with-control-memo', {
            sessionId: ctx.sessionId, ...runAttribution, iterations, spaceId: controlSpaceId,
            drained: stopControl.count,
            memoCount: peekedControlMemos.length,
            memos: peekedControlMemos,
            ...(peekedReceivedCount === undefined ? {} : { receivedCount: peekedReceivedCount }),
            ...(peekedUrgentCount === undefined ? {} : { urgentCount: peekedUrgentCount }),
            ...(peekedMalformedFallbackCount === undefined ? {} : { malformedFallbackCount: peekedMalformedFallbackCount }),
          }, { level: 'warn' });
        }
        debug.log('goal.loop', 'soft-stop', {
          sessionId: ctx.sessionId, ...runAttribution, iterations, spaceId: controlSpaceId, drained: stopControl.count,
        }, { level: 'info' });
        return finish({ finalText: lastResult.finalText, iterations, stopReason: 'soft_stop', goalComplete: false });
      }
      const control = ctx.sessionId ? drainControl(controlSpaceId) : stopControl;
      const deliveredMemoEntries: NonNullable<ControlInboxDrain['memoEntries']> = control.memoEntries
        ?? control.memos?.map((body) => ({ body })) ?? [];
      const orderedDeliveredMemoEntries = [
        ...deliveredMemoEntries.filter((entry) => entry.structured?.urgency === 'urgent'),
        ...deliveredMemoEntries.filter((entry) => entry.structured?.urgency !== 'urgent'),
      ];
      const controlMemos = orderedDeliveredMemoEntries.map((entry) => entry.body);
      const receivedCount = control.receivedCount;
      const urgentCount = control.urgentCount;
      const malformedFallbackCount = control.malformedFallbackCount;
      if (control.stop) {
        for (const entry of orderedDeliveredMemoEntries) {
          restoreControlMemo(controlSpaceId, entry.structured ?? entry.body);
        }
        if (controlMemos.length > 0) {
          debug.log('goal.loop', 'soft-stop-with-control-memo', {
            sessionId: ctx.sessionId, ...runAttribution, iterations, spaceId: controlSpaceId,
            drained: control.count,
            memoCount: controlMemos.length,
            memos: controlMemos,
            ...(receivedCount === undefined ? {} : { receivedCount }),
            ...(urgentCount === undefined ? {} : { urgentCount }),
            ...(malformedFallbackCount === undefined ? {} : { malformedFallbackCount }),
            restored: true,
          }, { level: 'warn' });
        }
        debug.log('goal.loop', 'soft-stop', {
          sessionId: ctx.sessionId, ...runAttribution, iterations, spaceId: controlSpaceId, drained: control.count,
        }, { level: 'info' });
        return finish({ finalText: lastResult.finalText, iterations, stopReason: 'soft_stop', goalComplete: false });
      }
      // ⭐ 감독 메모는 이어가기 문구 뒤에만 덧붙여 계획을 대체하지 않는다.
      if (controlMemos.length > 0) {
        const memoBlock = `${SUPERVISOR_MEMO_HEADER}\n${controlMemos.map((memo) => `- ${memo}`).join('\n')}`;
        const tail = messages[messages.length - 1];
        if (tail !== undefined && tail.role === 'user' && typeof tail.content === 'string') {
          tail.content = `${tail.content}\n\n${memoBlock}`;
        } else {
          messages.push({ role: 'user', content: memoBlock });
        }
        debug.log('goal.loop', 'control-memo', {
          sessionId: ctx.sessionId, ...runAttribution, iterations, spaceId: controlSpaceId,
          memoCount: controlMemos.length,
          ...(receivedCount === undefined ? {} : { receivedCount }),
          ...(urgentCount === undefined ? {} : { urgentCount }),
          ...(malformedFallbackCount === undefined ? {} : { malformedFallbackCount }),
          appended: tail !== undefined && tail.role === 'user',
        }, { level: 'info' });
      }
    }
    // Child results can arrive while runCoreTurn is active. Harvest them at this live
    // iteration boundary so the next model call sees them without waiting for a new turn.
    try {
      const arrived = opts.drainIterationMessages?.() ?? [];
      if (arrived.length > 0) {
        messages.push(...arrived);
        debug.log('goal.loop', 'iteration-messages-drained', {
          sessionId: ctx.sessionId, ...runAttribution, iteration: iterations + 1, count: arrived.length,
        }, { level: 'info' });
      }
    } catch (error) {
      debug.log('goal.loop', 'iteration-message-drain-failed', {
        sessionId: ctx.sessionId, ...runAttribution, iteration: iterations + 1,
        error: error instanceof Error ? error.message : String(error),
      }, { level: 'warn' });
    }
    iterations += 1;

    // 이 turn 이 누적한 메시지(assistant 텍스트 + tool_use/result)를 회수해 다음
    // 반복의 history 로 이어붙인다. caller 의 onTurnComplete/onUsage 도 계속 통지.
    let turnNewMessages: LLMMessage[] = [];
    let dispatchCount = 0;
    toolCallsThisIteration = 0;
    iterationOnlyLiveChildPeeks = true;
    iterationSawLiveChildPeek = false;
    const dispatchEffect = (
      name: string, args: Record<string, unknown>, dctx: Parameters<CoreTurnContext["dispatchTool"]>[2],
      ack?: () => Promise<unknown>,
    ) => {
      // A write or external effect can change a later read in this same turn. Clear before dispatch,
      // then clear again on settlement so an in-flight read cannot repopulate stale data.
      invalidateReadOnlyRepeatCache();
      let dispatched: Promise<unknown>;
      try {
        dispatched = Promise.resolve(seatDispatch(name, args, dctx, ack ? (() => ack()) : undefined));
      } catch (error) {
        invalidateReadOnlyRepeatCache();
        return Promise.reject(error);
      }
      return dispatched.finally(invalidateReadOnlyRepeatCache);
    };
    let iterInputTokens = 0;
    let iterOutputTokens = 0;
    let iterCacheReadTokens = 0;
    let iterUsageCalls = 0;
    let iterUsageMissing = 0;
    let postToolSoftStop = false;
    let ownerAuthBlocked = false;
    const turnAbortController = new AbortController();
    // TUI-SEAT-TURN-CAP — core 턴마다 도구·벽시계 상한; idle streak 도 core 턴마다 새로 센다.
    const seatCap = opts.seatTurnCap;
    const turnStartedAt = seatTurnStartedAt;
    let seatClosing: 'tools' | 'wall' | 'idle' | null = null;
    let seatRefusedAfterClose = 0;
    let seatCapAborted = false;
    let emptyMailStreak = 0;
    const scheduleSeatWallCap = opts.scheduleSeatWallCap ?? ((callback: () => void, delayMs: number) => {
      const handle = setTimeout(callback, delayMs);
      return { dispose: () => clearTimeout(handle) };
    });
    // APP-BUILD-TOOL-WALL-CAP — 승인을 쥘 수 있는 도구(app_build)가 실행 중이면 상한 abort 를 미룬다.
    //   새 도구는 seatClosing 으로 막고, 진행 중 호출은 끊지 않는다. 그 도구가 돌아오면 요약 여유 뒤,
    //   돌아오지 않으면 승인 창 한 벌 ⊕ 여유(SEAT_CAP_APPROVAL_DEFER_MAX_MS) 뒤 끊는다.
    const approvalToolsInFlight: string[] = [];
    let seatAbortDeferred: 'tools' | 'wall' | 'idle' | 'backstop' | null = null;
    const seatDeferTimers: Array<{ dispose(): void }> = [];
    const abortSeatTurnNow = (capReason: 'tools' | 'wall' | 'idle' | 'backstop') => {
      if (ctx.signal.aborted || turnAbortController.signal.aborted) return;
      seatCapAborted = true;
      turnAbortController.abort(new SeatTurnCapAbort(capReason));
    };
    const requestSeatAbort = (capReason: 'tools' | 'wall' | 'idle' | 'backstop') => {
      if (ctx.signal.aborted || turnAbortController.signal.aborted) return;
      const holder = approvalToolsInFlight[0];
      if (holder === undefined) { abortSeatTurnNow(capReason); return; }
      if (seatAbortDeferred !== null) return;
      seatAbortDeferred = capReason;
      try {
        debug.log('goal.loop', 'seat-turn-cap-deferred', {
          sessionId: ctx.sessionId, ...runAttribution, seat: seatCap?.seat, tool: holder, reason: capReason,
          iteration: iterations, wallMs: now() - seatTurnStartedAt, deferMaxMs: SEAT_CAP_APPROVAL_DEFER_MAX_MS,
        }, { level: 'warn' });
      } catch { /* 관측 실패가 미룸을 깨지 않는다 */ }
      seatDeferTimers.push(scheduleSeatWallCap(() => abortSeatTurnNow(capReason), SEAT_CAP_APPROVAL_DEFER_MAX_MS));
    };
    const seatWallTimer = seatCap ? scheduleSeatWallCap(() => {
      if (ctx.signal.aborted) return;
      seatClosing = 'wall';
      requestSeatAbort('wall');
    }, Math.max(1, seatCap.maxWallMs - (now() - seatTurnStartedAt))) : undefined;
    // ⛔ 상한이 없으면(사람 TUI·하니스 자식) caller dispatcher 의 Promise 를 «그대로» 돌려준다 — async 로 감싸면
    //    새 Promise 가 되어 caller-side dispatch 동일성 계약(core-turn-goal-loop.test)이 깨진다(열차 r19d 회귀).
    //    기본 실행기는 `ctx.dispatchTool(...)` 를 «메서드로» 부른다 — 꺼내 담아 부르면 수신자(this)가 빠진다(리뷰 r5).
    const seatDispatch = (
      name: string, args: Record<string, unknown>, dctx: Parameters<CoreTurnContext['dispatchTool']>[2],
      execute?: CoreTurnContext['dispatchTool'],
    ): Promise<unknown> => {
      const run: CoreTurnContext['dispatchTool'] = execute ?? ((n, a, c) => ctx.dispatchTool(n, a, c));
      if (!seatCap) return run(name, args, dctx);
      return seatCappedDispatch(seatCap, name, args, dctx, run);
    };
    const seatCappedDispatch = async (
      cap: SeatTurnCapConfig, name: string, args: Record<string, unknown>,
      dctx: Parameters<CoreTurnContext['dispatchTool']>[2], execute: CoreTurnContext['dispatchTool'],
    ): Promise<unknown> => {
      if (seatClosing === null && now() - seatTurnStartedAt >= cap.maxWallMs) seatClosing = 'wall';
      if (seatClosing === null && seatTools >= cap.maxTools) seatClosing = 'tools';
      if (seatClosing !== null) {
        seatRefusedAfterClose += 1;
        // 받침 — 안내를 받고도 도구를 계속 부르면 현재 core 턴을 끝낸다; 자리 턴 상한 분기가 전체 loop 를 닫는다.
        if (seatRefusedAfterClose > SEAT_CAP_REFUSAL_BACKSTOP) requestSeatAbort('backstop');
        return { error: seatClosing === 'idle'
          ? SEAT_IDLE_NO_WORK_NOTICE(cap.idleEmptyMsgListLimit)
          : SEAT_TURN_CAP_TOOL_NOTICE(seatClosing, cap) };
      }
      seatTools += 1;
      const approvalHolder = OWNER_APPROVAL_TOOL_NAMES.has(name);
      if (approvalHolder) approvalToolsInFlight.push(name);
      let result: unknown;
      try {
        result = await execute(name, args, dctx);
      } finally {
        if (approvalHolder) {
          approvalToolsInFlight.splice(approvalToolsInFlight.indexOf(name), 1);
          // 미룬 상한 — 승인 도구가 돌아왔다. 결과를 읽고 요약할 여유만 주고 턴을 닫는다.
          const deferred = seatAbortDeferred;
          if (deferred !== null && approvalToolsInFlight.length === 0) {
            seatDeferTimers.push(scheduleSeatWallCap(() => abortSeatTurnNow(deferred), SEAT_CAP_DEFERRED_WRAPUP_MS));
          }
        }
      }
      if (isEmptyMailListResult(name, result) || isIdleAgentOutputNotReady(name, result)) {
        // OP #128955/JUD-B #128953 — not_ready peek 을 섞인 대기 기록에 남긴다(아래 종결 판정에서 waiting 근거).
        if (isIdleAgentOutputNotReady(name, result)) iterationSawLiveChildPeek = true;
        emptyMailStreak += 1;
        if (emptyMailStreak >= cap.idleEmptyMsgListLimit) {
          seatClosing = 'idle';
          return { ...(result as Record<string, unknown>), notice: SEAT_IDLE_NO_WORK_NOTICE(cap.idleEmptyMsgListLimit) };
        }
      } else if (!isIdleWaitCall(name, args)) {
        // 새 우편이 왔거나(비지 않은 조회) 다른 일을 했다 — «할 일 0» 연속이 끊긴다. 대기용 sleep 은 끊지 않는다.
        emptyMailStreak = 0;
      }
      return result;
    };
    const abortForCaller = () => turnAbortController.abort(ctx.signal.reason);
    if (ctx.signal.aborted) abortForCaller();
    else ctx.signal.addEventListener('abort', abortForCaller, { once: true });
    const abortTurnForSoftStop = () => {
      postToolSoftStop = true;
      turnAbortController.abort();
    };
    // TUI-GOAL-REPEAT-ANSWER(0.2.32) — goal loop 반복에서 모델이 이전 iteration 의 답을
    // 다시 말하면 화면에 같은 답이 두 번 그려진다(관측 2026-10-14 05:37). 원장 쪽 중복은
    // 아래 completion 판정이 이미 접는다 — 이 검은 화면 push 만 담당한다: 이번 iteration 의
    // 스트림이 «읽기-되돌림 인사(preface) ⊕ 이전 답»의 접두사로만 진행되는 동안 caller 의
    // onText 로 흘리지 않고 대기하다, 갈라지는 순간(새 내용) 모은 걸 한 번에 흘린 뒤 그대로
    // 흘린다. iteration 마감의 순수 중복 판정·버림은 onTurnComplete 에서 한다.
    const previousFinalText = lastResult.finalText;
    const goalRepeatPreviousAnswer = goalRepeatStreamNormalize(previousFinalText);
    let goalRepeatWithheld = '';
    let goalRepeatWithholding = goalRepeatPreviousAnswer.length > 0;
    const goalRepeatStreamConsistent = (text: string): boolean => {
      if (previousFinalText.startsWith(text)) return true;
      const normalized = goalRepeatStreamNormalize(text);
      if (goalRepeatPreviousAnswer.startsWith(normalized)) return true;
      for (const phrase of GOAL_REPEAT_READBACK_PHRASES) {
        if (phrase.startsWith(normalized)) return true;
        if (!normalized.startsWith(phrase)) continue;
        const rest = normalized.slice(phrase.length).replace(GOAL_REPEAT_PREFACE_SEPS, '');
        if (goalRepeatPreviousAnswer.startsWith(rest)) return true;
      }
      return false;
    };
    const flushGoalRepeatWithheld = (full: string): void => {
      if (goalRepeatWithheld === '') return;
      const withheld = goalRepeatWithheld;
      goalRepeatWithheld = '';
      ctx.callbacks?.onText?.(withheld, full);
    };
    const flushNovelGoalRepeatWithheld = (full: string): void => {
      if (goalRepeatWithheld === '') return;
      const readback = stripGoalRepeatReadbackPreface(goalRepeatWithheld);
      const normalized = goalRepeatStreamNormalize(readback);
      const prior = goalRepeatPreviousAnswer;
      const novel = normalized.startsWith(prior)
        ? normalized.slice(prior.length)
        : normalized;
      goalRepeatWithheld = '';
      if (novel.length > 0) ctx.callbacks?.onText?.(novel, full);
    };
    // HARNESS-ADVISOR-CHECKPOINTS ① — 계획 직전: 강 상담 한 번, 여는 사용자 턴에 붙인다.
    if (advisor && iterations === 1) {
      try {
        const planAdvice = await advisor.plan(surfaceUserText ?? ctx.userText ?? '');
        if (planAdvice) appendAdvisorToLastUser(messages, planAdvice.block);
      } catch { /* 조언 실패는 루프를 막지 않는다 */ }
    }
    const turnCtx: CoreTurnContext = {
      ...ctx,
      messages,
      tools: knownAnswerRoute?.answerFromModel && !knownAnswerResearchUnlocked
        ? tools.filter((tool) => !KNOWN_ANSWER_RESEARCH_TOOLS.has(tool.name))
        : tools,
      signal: turnAbortController.signal,
      // 진입 시 한 번 정한 사람 문장을 매 라운드에 그대로 내린다(위 주석 참조).
      ...(surfaceUserText !== undefined ? { userText: surfaceUserText } : {}),
      // TUI-GOAL-LOOP-FRICTION(#46·#63) — update_goal 은 도구 예산 거부를 받지 않고, 답과 함께 오면 그 턴으로 마감한다.
      terminalToolNames: [...(ctx.terminalToolNames ?? []), UPDATE_GOAL_TOOL_NAME],
      ...(opts.terminalCompletionShortcut !== false ? {
        terminalCompletionAccepted: (name: string, args: Record<string, unknown>) => name === UPDATE_GOAL_TOOL_NAME
          && (args.status === 'complete' || args.status === 'waiting') && validGoalWait(args)
          && typeof args.evidence === 'string' && args.evidence.trim().length > 0,
      } : {}),
      // The visible-answer hint also guards ACP's legacy empty-tail path; only
      // the validated completion shortcut is caller-scoped.
      ...(previousFinalText.trim().length > 0 ? { terminalPriorAnswerVisible: true } : {}),
      // update_goal 은 종결 신호 — 실 dispatcher 로 새지 않게 가로채 ack 만 돌려준다.
      dispatchTool: (name, args, dctx) => {
        if (ownerAuthBlocked) return Promise.resolve({
          error: 'verified member connection required', code: 'VERIFIED_OWNER_REQUIRED',
        });
        dispatchCount += 1;
        if (name === 'AskUserQuestion' || name === 'ask_user_question' || name === 'HarnessAskUser') askedHuman = true;
        if (name !== UPDATE_GOAL_TOOL_NAME) toolCallsThisIteration += 1;
        // ELN-WAIT-NOT-POLL ②' — AgentOutput peek 외의 도구가 하나라도 오면 이 반복은 «대기만 남은» 모양이 아니다.
        if (name !== UPDATE_GOAL_TOOL_NAME && name !== 'AgentOutput') iterationOnlyLiveChildPeeks = false;
        try {
          debug.log('goal.loop', 'dispatch', {
            sessionId: ctx.sessionId, ...runAttribution,
            iteration: iterations,
            tool: name,
            dispatchCount,
          }, { level: 'debug' });
        } catch {
          // Observability must not prevent the selected tool from dispatching.
        }
        if (name === UPDATE_GOAL_TOOL_NAME) {
          if (!validGoalWait(args)) {
            holdWithoutAttempt = true;
            return Promise.resolve({ error: 'blocked/waiting requires attempts >= 2 and a nonempty nextCheck' });
          }
          const ack = () => Promise.resolve({ ok: true, recorded: (args as { status?: unknown }).status ?? null });
          // TUI-SEAT-TURN-CAP — 진행 선언도 «다른 일» 이다: 빈 우편 조회 연속을 끊는다(리뷰 r1).
          emptyMailStreak = 0;
          // 완료 신호(complete)는 상한 «뒤» 에도 받고 도구로 세지 않는다 — 상한 안내가 바로 «마감하라» 이고,
          // 종결 신호는 예산 거부를 받지 않는다(#28503 terminalToolNames 계약과 같은 방향). 그 밖의 진행 선언
          // (in_progress·blocked)은 도구 한 번으로 세고 상한 뒤엔 같은 안내로 거부한다(리뷰 r2 — 61번 넘게 불러도 안 막히던 구멍).
          const declaredStatus = (args as { status?: unknown }).status;
          const declaredEvidence = (args as { evidence?: unknown }).evidence;
          // ELN-WAIT-NOT-POLL ①' — 대기 선언(waiting+evidence)도 종결 신호다: ack 로 받고 턴을 닫는다.
          if (declaredStatus === 'complete'
            || (declaredStatus === 'waiting' && typeof declaredEvidence === 'string' && declaredEvidence.trim().length > 0)) return ack();
          return dispatchEffect(name, args, dctx, ack);
        }
        // TUI-FACT-TOOL-REPEAT — update_goal 가로채기 판정 «뒤» read-only 실 실행 직전:
        //   동일 read-only tool+args 는 이 턴에서 실제 실행 1회 이하(성공 결과 재사용 · 오류 재시도 억제).
        //   쓰기·외부 효과 도구는 허용목록 밖이라 억제 없이 매번 실제 실행된다(경계 보존).
        if (GOAL_LOOP_READ_ONLY_TOOL_NAMES.has(name)) {
          const repeatKey = goalLoopReadOnlyCallKey(name, args);
          const cachedRepeat = readOnlyRepeatCache.get(repeatKey);
          if (cachedRepeat !== undefined) {
            try {
              debug.log('goal.loop', 'readonly-tool-repeat-suppressed', {
                sessionId: ctx.sessionId, ...runAttribution, iteration: iterations,
                tool: name, dispatch: dispatchCount, outcome: cachedRepeat.kind,
              }, { level: 'info' });
            } catch {
              // Observability must not change the suppressed result.
            }
            if (cachedRepeat.kind === 'inflight') return cachedRepeat.pending;
            if (cachedRepeat.kind === 'ok') return Promise.resolve(cachedRepeat.result);
            return Promise.resolve(buildReadOnlyRepeatSuppressedNotice(name, cachedRepeat.error));
          }
          const generation = readOnlyRepeatGeneration;
          const dispatchedRead = Promise.resolve(seatDispatch(name, args, dctx));
          readOnlyRepeatCache.set(repeatKey, { kind: 'inflight', pending: dispatchedRead });
          dispatchedRead.then(
            (result) => { if (generation === readOnlyRepeatGeneration) readOnlyRepeatCache.set(repeatKey, { kind: 'ok', result }); },
            (error) => { if (generation === readOnlyRepeatGeneration) readOnlyRepeatCache.set(repeatKey, { kind: 'error', error }); },
          );
          return dispatchedRead;
        }
        return dispatchEffect(name, args, dctx);
      },
      callbacks: {
        ...ctx.callbacks,
        // TUI-GOAL-REPEAT-ANSWER — 이번 iteration 의 스트림이 이전 답의 재방출로만 진행되는
        // 동안은 caller 의 onText 로 흘리지 않고 대기한다(중복 후보). 갈라지는 순간 모은 걸
        // 한 번에 흘리고 이후 그대로 흘린다. 빈 청크(라운드 경계·commit)는 상태와 무관하게
        // 그대로 흘린다 — TUI 의 라운드 확정 신호를 끊지 않는다.
        onText: (delta, full) => {
          if (delta !== '' && goalRepeatWithholding) {
            if (goalRepeatStreamConsistent(goalRepeatWithheld + delta)) {
              goalRepeatWithheld += delta;
              return;
            }
            goalRepeatWithholding = false;
            const combined = goalRepeatWithheld + delta;
            if (opts.terminalCompletionShortcut !== false && previousFinalText
              && stripGoalRepeatReadbackPreface(combined).startsWith(previousFinalText)) {
              goalRepeatWithheld = combined;
              flushNovelGoalRepeatWithheld(full);
              return;
            }
            flushGoalRepeatWithheld(full);
          }
          ctx.callbacks?.onText?.(delta, full);
        },
        // OH8 후속 PR-2 — run_tests 결과를 캡처(last-wins). 텍스트 파싱이 아니라 구조체 ok 를 본다.
        onToolResult: (call) => {
          if (call.name === 'run_tests' && call.result && typeof call.result === 'object') {
            const r = call.result as Partial<{ ok: boolean; fail: number; unmatchedFilters: string[]; pass: number }>;
            if (typeof r.ok === 'boolean') {
              runTests.last = {
                ok: r.ok,
                fail: typeof r.fail === 'number' ? r.fail : 0,
                unmatchedFilters: Array.isArray(r.unmatchedFilters) ? r.unmatchedFilters : [],
                pass: typeof r.pass === 'number' ? r.pass : 0,
              };
            }
          }
          // ELN-WAIT-NOT-POLL ②' — AgentOutput 결과 분류: not_ready(살아 있는 자식)만 대기 모양을 유지.
          if (call.name === 'AgentOutput' && !isIdleAgentOutputNotReady(call.name, call.result)) {
            iterationOnlyLiveChildPeeks = false;
          }
          // OP #128955/JUD-B #128953 — 스트림 경로 도구 결과에서도 살아 있는 자식 peek 을 기록한다.
          if (call.name === 'AgentOutput' && isIdleAgentOutputNotReady(call.name, call.result)) {
            iterationSawLiveChildPeek = true;
          }
          if (call.result && typeof call.result === 'object'
            && (call.result as { code?: unknown }).code === 'VERIFIED_OWNER_REQUIRED'
            && typeof (call.result as { error?: unknown }).error === 'string') {
            ownerAuthBlocked = true;
            turnAbortController.abort(new Error('verified member connection required'));
          }
          if (advisor && call.name !== UPDATE_GOAL_TOOL_NAME) {
            try {
              const repeated = advisor.noteToolResult(call.name, call.result);
              if (repeated) pendingSameErrors.push(repeated);
            } catch { /* 관측은 루프를 막지 않는다 */ }
          }
          ctx.callbacks?.onToolResult?.(call); // ⚠️ 기존 콜백 체이닝(끊지 말 것).
          if (controlSpaceId && ctx.sessionId) {
            // Consume only the stop latch first: a concurrent memo stays queued for the next turn.
            if (drainSoftStop(controlSpaceId).stop) {
              debug.log('goal.loop', 'soft-stop-after-tool-result', {
                sessionId: ctx.sessionId, ...runAttribution, iterations, spaceId: controlSpaceId,
              }, { level: 'info' });
              abortTurnForSoftStop();
            } else {
              const control = drainControl(controlSpaceId);
              const controlMemos = control.memos ?? [];
              if (controlMemos.length > 0) {
                for (const memo of controlMemos) enqueuePendingUserInput(ctx.sessionId, memo);
                debug.log('goal.loop', 'control-memo-after-tool-result', {
                  sessionId: ctx.sessionId, ...runAttribution, iterations, spaceId: controlSpaceId,
                  memoCount: controlMemos.length,
                }, { level: 'info' });
              }
            }
          } else if (controlSpaceId && drainSoftStop(controlSpaceId).stop) {
            debug.log('goal.loop', 'soft-stop-after-tool-result', {
              sessionId: ctx.sessionId, ...runAttribution, iterations, spaceId: controlSpaceId,
            }, { level: 'info' });
            abortTurnForSoftStop();
          }
        },
        onTurnComplete: (msgs) => {
          // TUI-GOAL-REPEAT-ANSWER — iteration 마감: 순수 중복이면(이전 답 ± preface 전부)
          // 흴린 건 버린다 — 이전 답이 이미 화면에 그려져 있어 두 번째는 필요 없다. 아니면
          // 모은 걸 한 번에 흘린 다음 마감을 넘긴다(브리지 재표면화 판정이 흘린 분량을 본다).
          if (goalRepeatWithholding) {
            goalRepeatWithholding = false;
            const normalized = goalRepeatStreamNormalize(goalRepeatWithheld);
            const pureRepeat = normalized === goalRepeatPreviousAnswer
              || GOAL_REPEAT_READBACK_PHRASES.some((phrase) => normalized.startsWith(phrase)
                && normalized.slice(phrase.length).replace(GOAL_REPEAT_PREFACE_SEPS, '') === goalRepeatPreviousAnswer);
            if (!pureRepeat) {
              // A completion-only round may have skipped LLM onText because the prior
              // answer is already visible. Keep only its genuinely new suffix.
              if (opts.terminalCompletionShortcut !== false && previousFinalText
                && stripGoalRepeatReadbackPreface(goalRepeatWithheld).startsWith(previousFinalText)) {
                flushNovelGoalRepeatWithheld(goalRepeatWithheld);
              } else {
                // ACP keeps its legacy normalized iteration-flush behavior.
                flushGoalRepeatWithheld(normalized);
              }
            }
          }
          turnNewMessages = msgs;
          ctx.callbacks?.onTurnComplete?.(msgs);
        },
        onUsage: (usage: LLMUsage) => {
          iterUsageCalls += 1;
          const inputTokens = usage.inputTokens;
          const outputTokens = usage.outputTokens;
          const cacheReadInputTokens = usage.cacheReadInputTokens;
          if (typeof inputTokens === 'number') iterInputTokens += inputTokens;
          if (typeof outputTokens === 'number') iterOutputTokens += outputTokens;
          if (typeof cacheReadInputTokens === 'number') iterCacheReadTokens += cacheReadInputTokens;
          if (
            typeof inputTokens !== 'number'
            || typeof outputTokens !== 'number'
            || typeof cacheReadInputTokens !== 'number'
          ) iterUsageMissing += 1;
          // input 토큰 = 프롬프트 점유(컨텍스트 occupancy proxy). 턴당 여러 번 발화 —
          // 최대값을 유지해 context-pressure 판정에 쓴다.
          if (typeof inputTokens === 'number' && inputTokens > lastInputTokens) {
            lastInputTokens = inputTokens;
          }
          ctx.callbacks?.onUsage?.(usage);
        },
      },
    };

    try {
      lastResult = await runTurn(turnCtx);
      if (lastResult.finalText.trim()) lastBlockedAnswer = lastResult.finalText;
    } finally {
      seatWallTimer?.dispose();
      for (const timer of seatDeferTimers.splice(0)) timer.dispose();
      ctx.signal.removeEventListener('abort', abortForCaller);
    }
    // TUI-SEAT-TURN-CAP — 상한·idle 안내 뒤 «정상 마감» 했거나 받침이 끊은 core 턴만 고쳐 읽는다.
    //   사람 중단(caller signal)·error·auth_rejected 는 그대로 둔다 — 실제 오류를 상한으로 덮지 않는다(리뷰 r1).
    if (seatCap && !ctx.signal.aborted) {
      if (now() - seatTurnStartedAt >= seatCap.maxWallMs) seatClosing = 'wall';
      else if (seatTools >= seatCap.maxTools) seatClosing = 'tools';
    }
    // Read through a typed accessor because tool callbacks can set `idle` across the awaited turn;
    // TypeScript otherwise narrows the closure-mutated value to only the post-await assignments above.
    const closingAfterTurn = ((): 'tools' | 'wall' | 'idle' | null => seatClosing)();
    const deferredAfterTurn = ((): 'tools' | 'wall' | 'idle' | 'backstop' | null => seatAbortDeferred)();
    const seatClosedTurn = seatCap !== undefined && !ctx.signal.aborted && closingAfterTurn !== null
      && (lastResult.stopReason === 'end_turn' || lastResult.stopReason === 'max_turns'
        || (lastResult.stopReason === 'aborted' && seatCapAborted));
    const seatCapHit = seatClosedTurn && (closingAfterTurn === 'tools' || closingAfterTurn === 'wall');
    const seatIdleHit = seatClosedTurn && closingAfterTurn === 'idle';
    if (seatCapHit) lastResult = { ...lastResult, stopReason: 'max_turns' };
    else if (seatIdleHit && lastResult.stopReason === 'aborted') lastResult = { ...lastResult, stopReason: 'end_turn' };
    messages.push(...turnNewMessages);
    // HARNESS-ADVISOR-CHECKPOINTS ② — 같은 오류가 두 번째로 돌아왔다: 상담 한 번, 다음 재주입이 싣는다.
    if (advisor && pendingSameErrors.length > 0 && !ctx.signal.aborted) {
      try {
        const sameAdvice = await advisor.sameError(surfaceUserText ?? ctx.userText ?? '', pendingSameErrors.splice(0));
        if (sameAdvice) pendingAdvice = pendingAdvice ? `${pendingAdvice}\n\n${sameAdvice.block}` : sameAdvice.block;
      } catch { /* 조언 실패는 루프를 막지 않는다 */ }
    }

    // A host authentication denial needs the user, not another autonomous iteration.
    // Preserve caller cancellation; never turn an auth failure into goal completion.
    if (ownerAuthBlocked && !ctx.signal.aborted) {
      debug.log('goal.loop', 'verified-owner-required', {
        sessionId: ctx.sessionId, ...runAttribution, iteration: iterations,
        action: 'return-to-user', code: 'VERIFIED_OWNER_REQUIRED',
      }, { level: 'warn' });
      return finish({
        finalText: '회원 연결이 필요합니다. 승인된 회원 연결을 완료한 뒤 다시 요청해 주세요. 요청한 작업은 완료되지 않았습니다.',
        iterations, stopReason: 'no_progress', goalComplete: false,
      });
    }

    const goalUpdate = findGoalUpdate(turnNewMessages);
    const rejectedTools = findRejectedToolCalls(turnNewMessages);
    const toolBudgetExhausted = lastResult.toolBudgetExhausted === true;
    // The router can compact away tool rows before emitting turn completion.
    // A router-confirmed cap still represents unfinished work in this goal loop.
    const toolActivity = toolBudgetExhausted || hadToolActivity(turnNewMessages);
    if (toolActivity) anyToolActivity = true;
    const markerComplete = hasCompletionMarker(lastResult.finalText);
    const markerBlocked = hasBlockedMarker(lastResult.finalText);

    const finalTextExcerpt = boundReadableText(lastResult.finalText, GOAL_LOOP_FINAL_TEXT_EXCERPT_MAX_CHARS);
    debug.log('goal.loop', 'iteration', {
      sessionId: ctx.sessionId, ...runAttribution, iteration: iterations,
      stopReason: lastResult.stopReason, toolActivity, toolBudgetExhausted, dispatchCount,
      goalUpdate: goalUpdate?.status ?? null, rejectedTools, markerComplete, markerBlocked,
      lastInputTokens, iterInputTokens, iterOutputTokens, iterCacheReadTokens, iterUsageCalls, iterUsageMissing,
      finalChars: lastResult.finalText.length,
      finalTextExcerpt: finalTextExcerpt.text, finalTextExcerptTruncated: finalTextExcerpt.truncated,
    }, { level: 'debug' });

    // A short question can also qualify as a status-style one-turn answer. Check the model's
    // explicit uncertainty before that completion shortcut so research can be enabled once.
    if (lastResult.stopReason === 'end_turn' && goalUpdate == null
      && knownAnswerRoute?.answerFromModel && !knownAnswerResearchUnlocked
      && /(?:모르겠|모릅니다|알지\s*못|알\s*수\s*없|확실하지\s*않|확신할\s*수\s*없|확인할\s*수\s*없|잘\s*모르|uncertain|not sure|don't know|do not know|cannot confirm)/i.test(lastResult.finalText)) {
      knownAnswerResearchUnlocked = true;
      debug.log('core-turn.route-why', 'research-unlocked', {
        sessionId: ctx.sessionId, ...runAttribution, reason: 'model-uncertain', routeReason: knownAnswerRoute.reason,
      });
      reinject('확실한 답을 낼 수 없다고 판단했다. 이제 조사 도구를 사용해 답을 확인하고, 확인 결과를 요약하라.');
      continue;
    }

    // ①-0 #29 처방 — 자리 운영 턴은 빈 evidence 를 반려하지 않고 이 턴의 답을 증거로 받는다(관측 남김).
    //      답도 비었으면 받을 증거가 없다 — 종전 반려(evidence required)로 그대로 간다.
    //      TUI-FINAL-ANSWER-COMPLETION(S5) — 단순 상태 질문 턴도 같은 수용을 받는다: 이 턴의 «완료»는
    //      완결 답변 자체다. 빈 evidence 로 반려·재주입하면 답 뒤 빈 턴이 [NO FINAL SYNTHESIS] 로
    //      떨어져 최종 답이 비었다(10-12 S5-01 실측). 그 안내 문면 자체는 «증거»가 아니다.
    const lenientScope: 'seat' | 'status-question' | null = opts.lenientCompletionEvidence === true
      ? 'seat'
      : statusQuestionTurn && !lastResult.finalText.includes('[NO FINAL SYNTHESIS]')
        ? 'status-question'
        : null;
    const lenientAnswer = lenientScope === null
      ? ''
      : boundReadableText(lastResult.finalText, 200).text.trim();
    const lenientCompletionAccepted = !seatCapHit && goalUpdate?.status === 'complete'
      && goalUpdate.evidence.trim().length === 0 && lenientAnswer.length > 0;
    if (lenientCompletionAccepted && goalUpdate) {
      goalUpdate.evidence = `${lenientScope === 'status-question' ? '(상태 질문 턴 — 완결 답을 증거로 수용)' : '(자리 운영 턴 — 답을 증거로 수용)'} ${lenientAnswer}`;
      debug.log('goal.loop', 'complete-evidence-lenient', {
        sessionId: ctx.sessionId, ...runAttribution, iterations, finalChars: lastResult.finalText.length,
        scope: lenientScope,
      }, { level: 'info' });
    }
    // A lenient seat completion cannot turn a capped, evidence-less turn into completion.
    const explicitCompletionWithEvidence = goalUpdate?.status === 'complete'
      && goalUpdate.evidence.trim().length > 0;
    if (seatCapHit && seatCap) {
      debug.log('goal.loop', 'seat-turn-cap', {
        sessionId: ctx.sessionId, ...runAttribution, seat: seatCap.seat, reason: seatClosing, iteration: iterations,
        tools: seatTools, wallMs: now() - turnStartedAt, maxTools: seatCap.maxTools, maxWallMs: seatCap.maxWallMs,
        backstopAborted: seatCapAborted, maxIterations, ...(deferredAfterTurn !== null ? { deferred: deferredAfterTurn } : {}),
      }, { level: 'info' });
    }
    if (seatCapHit && seatCap && !explicitCompletionWithEvidence) {
      debug.log('goal.loop', 'seat-turn-cap-exhausted', {
        sessionId: ctx.sessionId, ...runAttribution, seat: seatCap.seat,
        iterations, maxIterations, capHits: 1, notify: 'seat-op',
      }, { level: 'warn' });
      // SEAT-CAP-RESUME-NOTICE(연속 큐 미재개) — 루프 반환 직전 정확히 1회. 같은 루프 reinject 부활 금지(e3cd96b01d):
      // 재개 안내 우편은 호스트 콜백이 맡는다. 콜백 실패가 마감을 깨지 않게 감싼다.
      try {
        await opts.onSeatCapExhausted?.({
          seat: seatCap.seat,
          finalText: lastResult.finalText,
          iterations,
        });
      } catch (error) {
        debug.log('goal.loop', 'seat-cap-exhausted-notify-error', {
          sessionId: ctx.sessionId, seat: seatCap.seat, error: String(error),
        }, { level: 'warn' });
      }
      return finish({ finalText: lastResult.finalText, iterations, stopReason: 'max_turns', goalComplete: false });
    }

    // ① authoritative 완료 — update_goal(complete) + 비지 않은 evidence.
    if (goalUpdate?.status === 'complete') {
      if (goalUpdate.evidence.trim().length > 0) {
        // ①-a evidence 대조(OH8 후속 PR-2) — 마지막 run_tests 가 ok=false 면 완료 주장 반증.
        //   coding scope 자동: run_tests 는 coding agent 만 노출되므로 매매/비코딩 루프엔
        //   lastRunTests=null → 검사 스킵 → 반려 미발동(매매 fail-closed 불변 자연 보존).
        const rt = runTests.last;
        if (rt && !rt.ok && evidenceMismatchRetried < 1) {
          evidenceMismatchRetried += 1;
          debug.log('goal.loop', 'complete-rejected-evidence-mismatch', {
            sessionId: ctx.sessionId, ...runAttribution, iterations,
            fail: rt.fail, unmatched: rt.unmatchedFilters, pass: rt.pass,
          }, { level: 'warn' });
          blockedStreak = 0;
          readbackStreak = 0;
          reinject(buildEvidenceMismatchPrompt(rt.fail, rt.unmatchedFilters));
          continue;
        }
        // ①-b 재시도 후에도 불일치 → fail-open: 통과시키되 관측에 기록(코딩툴 fail-open 계약·
        //   feedback_hitl_fail_open_coding_scope_2026_07_17). 절대 hard-block 금지.
        if (rt && !rt.ok) {
          debug.log('goal.loop', 'complete-evidence-mismatch-failopen', {
            sessionId: ctx.sessionId, ...runAttribution, iterations,
            fail: rt.fail, unmatched: rt.unmatchedFilters, pass: rt.pass,
          }, { level: 'warn' });
        }
        // ①-c same-turn rejected tool call — canonical guard stubs are structural proof that
        // a claimed action did not run. Keep its retry budget independent from test evidence.
        if (rejectedTools.length > 0 && rejectedToolCompletionRetried < 1) {
          rejectedToolCompletionRetried += 1;
          debug.log('goal.loop', 'complete-rejected-tool-call', {
            sessionId: ctx.sessionId, ...runAttribution, iterations, rejectedTools,
          }, { level: 'warn' });
          blockedStreak = 0;
          readbackStreak = 0;
          reinject(buildRejectedToolCompletionPrompt(rejectedTools));
          continue;
        }
        // ①-d retry exhausted → fail-open for coding tool guards, recorded for observability.
        if (rejectedTools.length > 0) {
          debug.log('goal.loop', 'complete-rejected-tool-call-failopen', {
            sessionId: ctx.sessionId, ...runAttribution, iterations, rejectedTools,
          }, { level: 'warn' });
        }
        // ①-e HARNESS-ADVISOR-CHECKPOINTS ③ — 완료 직전 강 판정 한 번. «revise» 는 남은 라운드가 있을 때만 한 라운드를 더 산다.
        if (advisor && !ctx.signal.aborted) {
          let verdictAdvice: Awaited<ReturnType<CoreAdvisor['beforeComplete']>>;
          try {
            verdictAdvice = await advisor.beforeComplete(surfaceUserText ?? ctx.userText ?? '', goalUpdate.evidence, { iteration: iterations, maxIterations });
          } catch { verdictAdvice = undefined; }
          if (verdictAdvice && parseCompletionVerdict(verdictAdvice.text) === 'revise') {
            debug.log('goal.loop', 'complete-advisor-revise', { sessionId: ctx.sessionId, ...runAttribution, iterations }, { level: 'info' });
            blockedStreak = 0;
            readbackStreak = 0;
            reinject(`${verdictAdvice.block}\n\n위 판정의 빠진 항목을 실제로 채우고 확인한 뒤 update_goal 로 다시 마감하라.`);
            continue;
          }
        }
        let completionChangedFiles: string[] = [];
        let completionSummary = goalUpdate.evidence;
        try {
          completionChangedFiles = snapshotChangedFiles(process.cwd());
        } catch (error) {
          const snapshotFailure = error instanceof Error ? error.message : String(error);
          debug.log('goal.loop', 'complete-lifecycle-snapshot-failed', {
            sessionId: ctx.sessionId, ...runAttribution,
            iterations,
            error: snapshotFailure,
          }, { level: 'warn' });
          completionSummary = `${goalUpdate.evidence}\n\nChanged-files snapshot failed: ${snapshotFailure}`;
        }
        // `runTests` is declared inside this runGoalLoop invocation, so its captured result only
        // lives for this call. A child can normally run tests and declare completion on different
        // turns; no current-turn comparison result does not mean that the whole run executed no tests.
        const evidenceCheck = rt === null
          ? 'skipped-no-current-turn-run-tests'
          : rt.ok
            ? 'matched'
            : 'mismatch-failopen';
        debug.log('goal.loop', 'complete', {
          sessionId: ctx.sessionId, ...runAttribution, iterations, via: 'update_goal', evidenceCheck,
        }, { level: 'info' });
        const normalizeAnswer = (text: string) => text.trim().replace(/\s+/g, ' ');
        const previousAnswer = normalizeAnswer(previousFinalText);
        const completionAnswer = normalizeAnswer(lastResult.finalText);
        const previousAt = previousAnswer ? completionAnswer.indexOf(previousAnswer) : -1;
        const prefix = previousAt >= 0 ? completionAnswer.slice(0, previousAt).trim() : '';
        const suffix = previousAt >= 0 ? completionAnswer.slice(previousAt + previousAnswer.length).trim() : '';
        // Only a readback preface is non-factual; a new sentence before the old answer
        // (including one joined by a colon) must survive just like a new suffix.
        const readbackPreface = /^(?:확인 결과|(?:방금\s+)?다시\s+확인(?:했습니다|했지만|해보니|해 보니|해봤지만|해 봤지만|했으나|했는데))[\s:：,.!?。！？-]*$/u;
        const hasNewFact = (prefix.length > 0 && !readbackPreface.test(prefix)) || /\p{L}|\p{N}/u.test(suffix);
        const duplicateAnswer = previousAnswer.length > 0 && (
          completionAnswer.length === 0 || (previousAt >= 0 && !hasNewFact)
        );
        if (duplicateAnswer) {
          debug.log('goal.loop', 'complete-duplicate-answer-suppressed', {
            sessionId: ctx.sessionId, ...runAttribution, iterations, chars: lastResult.finalText.length,
          });
        }
        return finish(
          // A209: progress 억제 후 합성 턴의 문단 구분자('\n\n') 잔류가 최종 답 앞에 남는 결함 가드.
          { finalText: (duplicateAnswer ? previousFinalText : lastResult.finalText).replace(/^\n{1,2}(?=\S)/, ''), iterations, stopReason: 'goal_complete', goalComplete: true, completionVia: 'update_goal' },
          { summary: completionSummary, changedFiles: completionChangedFiles },
        );
      }
    }

    // A post-tool stop follows only an accepted authoritative completion. Incomplete updates,
    // deprecated markers, and read-back retries must not bypass the stop latch.
    if (postToolSoftStop) {
      return finish({ finalText: lastResult.finalText, iterations, stopReason: 'soft_stop', goalComplete: false });
    }

    // 취소/에러 → 즉시 종료. (OH10 계측 공백 신설 — 종전엔 debug.log 가 아예 없어
    // 취소·에러로 죽은 루프가 직전 iteration 뒤 침묵으로만 추론됐다.)
    if (lastResult.stopReason === 'aborted' || lastResult.stopReason === 'error' || lastResult.stopReason === 'auth_rejected') {
      debug.log('goal.loop', lastResult.stopReason, {
        sessionId: ctx.sessionId, ...runAttribution, iterations, stopReason: lastResult.stopReason,
        finalChars: lastResult.finalText.length,
      }, { level: 'error' });
      return finish({
        finalText: lastResult.finalText, iterations, stopReason: lastResult.stopReason, goalComplete: false,
        ...(lastResult.errorMessage !== undefined ? { errorMessage: lastResult.errorMessage } : {}),
      });
    }

    // TUI-SEAT-TURN-CAP ⓑ — «할 일 0»(빈 우편 조회 연속): 이 반복을 닫는다(ELN-WAIT-NOT-POLL r4 ·
    // OP #128843/JUD-B #128840 — 빈 우편 streak 에 AgentOutput not_ready 가 섞여 있으면 대기 중 자식이
    // 있는 것이므로 «완료»가 아니다: waiting · goalComplete=false 로 닫고 자식 완료 이벤트가 같은 목표를 재개한다).
    if (seatIdleHit && seatCap) {
      const hasLiveChild = (iterationOnlyLiveChildPeeks || iterationSawLiveChildPeek) && toolCallsThisIteration > 0;
      debug.log('goal.loop', hasLiveChild ? 'idle-no-work-waiting' : 'idle-no-work', {
        sessionId: ctx.sessionId, ...runAttribution, seat: seatCap.seat, iteration: iterations,
        tools: seatTools, wallMs: now() - turnStartedAt, emptyMailStreak,
      }, { level: 'info' });
      if (hasLiveChild) {
        return finish(
          { finalText: lastResult.finalText.replace(/^\n{1,2}(?=\S)/, ''), iterations, stopReason: 'waiting', goalComplete: false },
          { summary: `idle-no-work-waiting — live child peeks among ${emptyMailStreak} consecutive empty checks (seat ${seatCap.seat}); child completion event reopens this goal`, changedFiles: [] },
        );
      }
      return finish(
        { finalText: lastResult.finalText.replace(/^\n{1,2}(?=\S)/, ''), iterations, stopReason: 'goal_complete', goalComplete: true },
        { summary: `idle-no-work — ${emptyMailStreak} consecutive empty mailbox checks (seat ${seatCap.seat})`, changedFiles: [] },
      );
    }
    // ①' ELN-WAIT-NOT-POLL — update_goal(status="waiting"): 대기 선언으로 across-turn 을 닫는다(완료
    //    아님). 폴링 금지 — 완료 이벤트(캡슐 노크·우편·깨움)가 다음 턴을 연다(OP 진단
    //    DIAG-ELN-OP-COORDINATOR-1122 · «도착했는지 확인하겠습니다» 폴링 원인 ①).
    if (goalUpdate?.status === 'waiting') {
      if (await waitedInPlace()) continue;
      debug.log('goal.loop', 'waiting', { sessionId: ctx.sessionId, ...runAttribution, iterations, via: 'update_goal' }, { level: 'info' });
      return finish({ finalText: lastResult.finalText, iterations, stopReason: 'waiting', goalComplete: false });
    }
    // ②' ELN-WAIT-NOT-POLL — 이번 반복의 도구 활동이 «살아 있는 백그라운드 자식 peek(AgentOutput
    //    not_ready)» 뿐이면 폴링 대신 waiting 으로 닫는다(대기 선언을 못 한 경우의 자동 길 · 원인 ②).
    if (toolCallsThisIteration > 0 && iterationOnlyLiveChildPeeks) {
      if (await waitedInPlace()) continue;
      debug.log('goal.loop', 'waiting-auto-close', { sessionId: ctx.sessionId, ...runAttribution, iterations }, { level: 'info' });
      return finish({ finalText: lastResult.finalText, iterations, stopReason: 'waiting', goalComplete: false });
    }
    // Evidence-less completion is not authoritative; only retry after stop and terminal outcomes
    // from this same turn have received priority.
    if (goalUpdate?.status === 'complete') {
      debug.log('goal.loop', 'complete-rejected-no-evidence', { sessionId: ctx.sessionId, ...runAttribution, iterations }, { level: 'warn' });
      blockedStreak = 0;
      readbackStreak = 0;
      reinject(GOAL_EVIDENCE_REQUIRED_PROMPT);
      continue;
    }

    // An explicit provider final phase is a bounded terminal signal for a
    // substantial structured answer outside the coding executor. A finished
    // report must not reopen tools solely because update_goal was omitted.
    const structuredFinalAnswer = !toolBudgetExhausted && lastResult.finalPhaseAnswer === true
      && getHarnessRole() !== 'executor'
      && lastResult.finalText.trim().length >= 1_200
      && (lastResult.finalText.match(/^#{1,3}\s+\S+/gm)?.length ?? 0) >= 2
      && goalUpdate == null
      && rejectedTools.length === 0
      && !markerComplete
      && !markerBlocked
      && runTests.last?.ok !== false
      && !seatCapHit;
    if (structuredFinalAnswer) {
      debug.log('goal.loop', 'complete', {
        sessionId: ctx.sessionId, ...runAttribution, iterations, via: 'structured-final-phase',
        finalChars: lastResult.finalText.length,
      }, { level: 'info' });
      return finish(
        { finalText: lastResult.finalText, iterations, stopReason: 'goal_complete', goalComplete: true, completionVia: 'structured-final-phase' },
        { summary: 'Structured answer completed in the provider final phase.', changedFiles: [] },
      );
    }

    // ③-5 TUI-FINAL-ANSWER-COMPLETION(S5) — 단순 상태 질문 턴의 완결한 최종 답 = 그 턴의 목표 달성이다.
    //     structuredFinalAnswer 가 «대형 보고서»의 종결 신호라면, 이것은 그 «한 줄 답» 짝이다. «완료 신호는
    //     update_goal 호출뿐»이라는 계약은 실제 골 턴(코딩·자리 운영·쓰기)의 것이다 — 상태 질문 턴에 그대로
    //     밀면 완결 답 뒤에 불필요한 update_goal 재촉이 이어붙고 빈 턴이 [NO FINAL SYNTHESIS] 로 떨어져
    //     최종 답이 비었다(10-12 S5-01 실측 · 0.2.28 TUI-NO-SYNTH-FALLBACK은 그 빈 답의 사람 말 안내일 뿐).
    //     결정론 분류(statusQuestionTurn) 턴에서 이번 반복이 도구·신호 없이 완결 답으로 끝났으면 추가 골
    //     도구 0으로 종결한다. 미완 보고형(isInterimReportShaped)과 [NO FINAL SYNTHESIS] 안내 문면은 완결 답이 아니다.
    const statusQuestionFinalAnswer = !toolBudgetExhausted && statusQuestionTurn
      && getHarnessRole() !== 'executor'
      && goalUpdate == null
      && rejectedTools.length === 0
      && !markerComplete
      && !markerBlocked
      && runTests.last?.ok !== false
      && !seatCapHit
      && lastResult.stopReason === 'end_turn'
      && lastResult.finalText.trim().length > 0
      && !isInterimReportShaped(lastResult.finalText)
      && !lastResult.finalText.includes('[NO FINAL SYNTHESIS]');
    if (statusQuestionFinalAnswer) {
      debug.log('goal.loop', 'complete', {
        sessionId: ctx.sessionId, ...runAttribution, iterations, via: 'status-question-final-answer',
        finalChars: lastResult.finalText.length,
      }, { level: 'info' });
      return finish(
        { finalText: lastResult.finalText, iterations, stopReason: 'goal_complete', goalComplete: true, completionVia: 'status-question-final-answer' },
        { summary: '상태 질문 턴 완결 답 종결 — 추가 골 도구 0 (TUI-FINAL-ANSWER-COMPLETION S5)', changedFiles: [] },
      );
    }

    // ② blocked(구조화 or 마커) — 3연속(hysteresis)일 때만 수용(조기 give-up 방지).
    if (goalUpdate?.status === 'blocked' || markerBlocked) {
      blockedStreak += 1;
      const via = goalUpdate?.status === 'blocked' ? 'update_goal' : 'marker';
      debug.log('goal.loop', 'blocked-signal', { sessionId: ctx.sessionId, ...runAttribution, iteration: iterations, blockedStreak, via }, { level: 'debug' });
      if (blockedStreak >= 3) {
        debug.log('goal.loop', 'blocked-accepted', { sessionId: ctx.sessionId, ...runAttribution, iterations }, { level: 'warn' });
        // A run without a next turn has only its answer: what blocked it was declared in the tool call, and nobody reads that afterwards.
        const why = redactSecretText(goalUpdate?.evidence.trim() ?? '');
        return finish({ finalText: why && !lastBlockedAnswer.includes(why) ? `${lastBlockedAnswer.trimEnd()}\nBLOCKED: ${why}`.trimStart() : lastBlockedAnswer, iterations, stopReason: 'no_progress', goalComplete: false });
      }
      reinject(GOAL_CONTINUATION_PROMPT);
      continue;
    }
    blockedStreak = 0;

    // ③ deprecated 텍스트 마커로만 완료 주장 → read-back 게이트(ralph). 마커는 spoofable 이라
    //    단독으로 완료를 확정하지 않고 update_goal 로 재확정을 요구한다. 2회 무응답 → HITL 승격.
    if (markerComplete) {
      readbackStreak += 1;
      debug.log('goal.loop', 'marker-readback', { sessionId: ctx.sessionId, ...runAttribution, iteration: iterations, readbackStreak }, { level: 'debug' });
      if (readbackStreak >= 2) {
        debug.log('goal.loop', 'marker-readback-exhausted', { sessionId: ctx.sessionId, ...runAttribution, iterations }, { level: 'warn' });
        return finish({ finalText: lastResult.finalText, iterations, stopReason: 'no_progress', goalComplete: false });
      }
      reinject(GOAL_READBACK_PROMPT);
      continue;
    }
    readbackStreak = 0;

    // ④-0 GOAL-LOOP-INTENT-STALL — OpenRouter 구현 자식이 런 내내 도구를 한 번도 안 부르고 말만 했다
    //    (예: 「먼저 파일을 읽겠습니다」 후 멈춤). 일상 답변으로 수락하기 전에 «실제로 도구를 호출하라»를
    //    최대 GOAL_INTENT_STALL_MAX_REPROMPTS 번 넣는다. 재촉 턴도 maxIterations 에 센다(하드캡이 이긴다).
    //    상한을 쓰고도 텍스트만이면 포기 이벤트만 남기고 아래 ④ 로 «그대로» 떨어진다(포기 경로 불변).
    //    ⛔ 가드가 꺼졌거나(다른 provider·비-executor) 한 번이라도 도구를 불렀으면 이 블록은 아무것도 안 한다.
    //    ⭐ 빈 답(finalChars 0)도 «도구 0회»면 같은 정체로 본다 — 빈 답도 종전엔 text-only-accept 로 abandoned 됐다.
    if (!toolActivity && intentStallGuard && !anyToolActivity) {
      if (intentStallReprompts < GOAL_INTENT_STALL_MAX_REPROMPTS) {
        intentStallReprompts += 1;
        debug.log('goal.loop', 'intent-stall-reprompt', {
          sessionId: ctx.sessionId, ...runAttribution, iterations, attempt: intentStallReprompts,
          finalChars: lastResult.finalText.length, provider: intentStallProvider,
        }, { level: 'info' });
        reinject(GOAL_INTENT_STALL_PROMPT);
        continue;
      }
      debug.log('goal.loop', 'intent-stall-exhausted', {
        sessionId: ctx.sessionId, ...runAttribution, iterations, attempts: intentStallReprompts,
        provider: intentStallProvider,
      }, { level: 'warn' });
    }

    // ④-0b GOAL-LOOP-MIDRUN-STALL — 앞서 도구를 썼는데 이번 턴은 도구 없이 말로 끝났다
    //    (예: 파일을 읽은 뒤 「이제 수정하겠습니다」 후 멈춤 → 변경 0 abort · 10-10). 같은 가드에서
    //    같은 GOAL_INTENT_STALL_PROMPT 를 «런당 1회»만 넣는다. 재촉 턴도 maxIterations 에 센다.
    //    두 번째 중간 정체는 아래 ④ 로 «그대로» 떨어진다(text-only-accept 불변).
    //    ⛔ 가드가 꺼졌으면(다른 provider·비-executor) 이 블록은 아무것도 안 한다 · ④-0 과는 anyToolActivity 로 배타.
    if (!toolActivity && intentStallGuard && anyToolActivity && !intentStallMidrunUsed) {
      intentStallMidrunUsed = true;
      debug.log('goal.loop', 'intent-stall-midrun', {
        sessionId: ctx.sessionId, ...runAttribution, iterations,
        finalChars: lastResult.finalText.length, provider: intentStallProvider,
      }, { level: 'info' });
      reinject(GOAL_INTENT_STALL_PROMPT);
      continue;
    }

    // ④ 순수 텍스트(도구 없음)로 끝났고 종결 신호도 없음 = 일상 답변(목표성 작업 아님).
    //    재주입하지 않고 그대로 수용해 trivial chat 을 이중 루프하지 않는다.
    //    TUI-FINAL-ANSWER-COMPLETION(S5) — 단 하나의 예외: «단순 상태 질문» 턴의 미완 보고형 답
    //    (예: 「아직 확인하지 못했습니다」)은 유효한 최종 답이 아니다. 런당 1회만 continuation 을
    //    재주입해 답을 완성하게 한다(④-0b «런당 1회» 관례와 같은 상한). 두 번째에도 그 모양이면
    //    이곳의 수용으로 그대로 끝난다 — 이중 루프 방지·maxIterations 하드캡 불변.
    if (!toolActivity) {
      if (statusQuestionTurn
        && !seatCapHit
        && lastResult.finalText.trim().length > 0
        && isInterimReportShaped(lastResult.finalText)
        && !lastResult.finalText.includes('[NO FINAL SYNTHESIS]')
        && !statusQuestionInterimReprompted) {
        statusQuestionInterimReprompted = true;
        debug.log('goal.loop', 'status-question-interim-reprompt', {
          sessionId: ctx.sessionId, ...runAttribution, iterations, finalChars: lastResult.finalText.length,
        }, { level: 'info' });
        reinject(GOAL_CONTINUATION_PROMPT);
        continue;
      }
      debug.log('goal.loop', 'text-only-accept', { sessionId: ctx.sessionId, ...runAttribution, iterations }, { level: 'info' });
      return finish({ finalText: lastResult.finalText, iterations, stopReason: lastResult.stopReason, goalComplete: false });
    }

    // ⑤ context-pressure bail — 오버플로 임박 윈도우엔 continuation 을 재주입하지 않고
    //    종료해 caller 가 compact 후 재개(무작정 재주입 시 프롬프트 truncation·품질 붕괴).
    if (contextTokenLimit > 0 && lastInputTokens >= contextTokenLimit * contextPressureRatio) {
      debug.log('goal.loop', 'context-pressure-bail', {
        sessionId: ctx.sessionId, ...runAttribution, iterations, lastInputTokens, contextTokenLimit, contextPressureRatio,
      }, { level: 'warn' });
      return finish({ finalText: lastResult.finalText, iterations, stopReason: 'context_pressure', goalComplete: false });
    }

    // ⑥ spin 감지(ref lazycodex rail#5) — 직전 턴과 동일 tool 시그니처가 반복되면 무진전.
    //    ELN-PERSISTENCE-LADDER ③(§⑫): 턴 상한 끊음은 «진척 없음» 기준만 — 진척 = 새 파일·새 근거·새 산출.
    //    같은 시그니처여도 progressBeyondSignature 가 새 산물을 보면 noProgress 를 리셋하고 이어 돈다.
    const sig = toolCallSignature(turnNewMessages);
    const tokens = progressTokens(turnNewMessages);
    if (sig !== '' && sig === lastSig && !progressBeyondSignature(lastTokens, tokens)) {
      noProgress += 1;
      debug.log('goal.loop', 'no-progress-tick', { sessionId: ctx.sessionId, ...runAttribution, iteration: iterations, noProgress }, { level: 'debug' });
      if (noProgress >= noProgressLimit) {
        debug.log('goal.loop', 'no-progress-stop', { sessionId: ctx.sessionId, ...runAttribution, iterations }, { level: 'warn' });
        return finish({ finalText: lastResult.finalText, iterations, stopReason: 'no_progress', goalComplete: false });
      }
    } else {
      noProgress = 0;
    }
    lastSig = sig;
    lastTokens = tokens;

    // ⑦ 도구를 썼지만 완료 신호가 없음 = 진행 중 → continuation 재주입 후 다음 반복.
    //    다음이 마지막 반복이면 «최종 보고 한 번» 줄을 붙인다(TUI-GOAL-INTERIM-QUIET).
    reinject(GOAL_CONTINUATION_PROMPT);
  }

  debug.log('goal.loop', 'max-iterations', { sessionId: ctx.sessionId, ...runAttribution, iterations }, { level: 'warn' });
  return finish({ finalText: lastResult.finalText, iterations, stopReason: 'max_iterations', goalComplete: false });
  } finally {
    stopLivenessHeartbeat();
  }
}

/** 가드 provider 를 정한다. 명시 인자가 이긴다(시험·호출부). 생략하면 «구현 자식»(harness role executor)
 *  프로세스에서만 활성 provider(`resolveActiveProvider` — `ELANOUS_LLM_PROVIDER` 릴레이 포함)를 읽는다.
 *  ⛔ executor 가 아닌 프로세스(ACP 대시보드·`chat --goal-loop`)는 읽지도 않는다 ⇒ null = 가드 꺼짐.
 *  읽기 실패도 null(fail-open = 종전 동작). */
async function resolveIntentStallProvider(explicit: string | null | undefined): Promise<string | null> {
  if (explicit !== undefined) return explicit?.trim().toLowerCase() || null;
  if (getHarnessRole() !== 'executor') return null;
  try {
    const { getUserConfig, resolveActiveProvider } = await import('../user-config.js');
    return resolveActiveProvider(getUserConfig());
  } catch (error) {
    // fail-open(가드 꺼짐 = 종전 동작)이지만 «왜 꺼졌나»는 남긴다 — 조용한 꺼짐은 관측 안 한 것이다.
    debug.log('goal.loop', 'intent-stall-provider-unresolved', {
      error: error instanceof Error ? error.message : String(error),
    }, { level: 'warn' });
    return null;
  }
}

/** 첫 턴 앞 조언은 여는 사용자 메시지에 붙인다 — 연속된 사용자 턴 두 개를 만들지 않는다. */
function appendAdvisorToLastUser(messages: LLMMessage[], block: string): void {
  const last = messages[messages.length - 1];
  if (last?.role === 'user' && typeof last.content === 'string') {
    messages[messages.length - 1] = { ...last, content: `${last.content}\n\n${block}` };
    return;
  }
  if (last?.role === 'user' && Array.isArray(last.content)) {
    messages[messages.length - 1] = { ...last, content: [...last.content, { type: 'text', text: block }] } as LLMMessage;
    return;
  }
  messages.push({ role: 'user', content: block });
}
