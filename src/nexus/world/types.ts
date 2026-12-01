// NEXUS · world ledger — 행위자 desired ↔ observed 수렴 원장 (0.4.3 · ACTOR-DESIRED-STATE-CONTROL)
//
// 조율자·루프·손 일괄 제어 = 넥서스 «원하는 상태» 원장 + 각 행위자 수렴(메시지 아닌 상태).
//   desired  — 수호자(GUARDIAN)·OP·대표(KING) 서명 주체만 쓴다(위조 쓰기 거부, guard.ts).
//   observed — 각 런타임(eln 자리·loop agent·els 탭·원격 호스트)이 턴 경계·틱마다
//              desired 를 읽어 수렴한 뒤 같은 원장에 보고한다.
//   차이     — desired ≠ observed 인 순간 사건(world_events)으로 남는다.
// 원장 = sqlite(WAL). 단일 쓰기 규칙(D8)은 nexus 계열과 같다(store.ts 머릿주 참조).

export const ACTOR_KINDS = ['seat', 'loop-agent', 'els-tab', 'remote-host'] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

export const ACTOR_ROLES = ['king', 'op', 'coord', 'hand'] as const;
export type ActorRole = (typeof ACTOR_ROLES)[number];

/** 대표 은 원장 표기상 KING. */
export const ACTOR_RUN_STATES = ['run', 'stop'] as const;
export type RunState = (typeof ACTOR_RUN_STATES)[number];

/** desired 행이 가질 수 있는 필드(셀 정본: provider·model·실행/정지·일시정지·공간·턴 예산·정책 국면). */
export const DESIRED_FIELDS = [
  'model',
  'provider',
  'run',
  'paused',
  'space',
  'turnBudget',
  'policyPhase',
] as const;
export type DesiredField = (typeof DESIRED_FIELDS)[number];

export interface DesiredFields {
  readonly model?: string;
  readonly provider?: string;
  readonly run?: RunState;
  readonly paused?: boolean;
  readonly space?: string;
  readonly turnBudget?: string;
  readonly policyPhase?: string;
}

export interface WorldActor {
  readonly id: string;
  readonly kind: ActorKind;
  readonly role: ActorRole;
  readonly space?: string;
  readonly host?: string;
  readonly grade?: string;
  readonly model?: string;
  readonly provider?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface DesiredRow extends DesiredFields {
  readonly actorId: string;
  readonly revision: number;
  readonly writtenBy: string;
  readonly reason?: string;
  readonly updatedAt: string;
}

/** 런타임이 보고하는 관측 사실(실제 모델·상태·빌드). */
export interface ObservedFields extends DesiredFields {
  readonly build?: string;
}

export interface ObservedRow extends ObservedFields {
  readonly actorId: string;
  readonly reportedBy: string;
  readonly updatedAt: string;
}

export const WORLD_EVENT_TYPES = [
  'actor-upserted',
  'desired',
  'observed',
  'diff',
  'converged',
  'rejected',
  'receipt',
] as const;
export type WorldEventType = (typeof WORLD_EVENT_TYPES)[number];

export interface WorldEventRow {
  readonly seq: number;
  readonly actorId?: string;
  readonly type: WorldEventType;
  /** JSON 원문 — 사건마다 다른 형태(store 이벤트 참조). */
  readonly payload: string;
  readonly at: string;
}

/** desired ↔ observed 대조 결과. */
export interface WorldDiff {
  readonly actorId: string;
  readonly matches: readonly string[];
  readonly mismatches: readonly { readonly field: DesiredField | 'build'; readonly desired: string; readonly observed: string }[];
}