/**
 * OBSERVE-TURN-EVENT-LIFECYCLE — 모든 `turn-life` 관측의 단일 진입점(계약은 TC §1.5 관측 지점 표).
 * 관측은 동작을 바꾸지 않는다: 이 호출이 던지면 삼키고 턴 생명주기는 그대로 간다.
 * deps/options 주입형 라이브러리 파일(queue.ts · next-wakeup.ts 등)은 이것을 직접 import 하지
 * 않고 선택 dep `turnLifeLog` 로 주입받는다(기본값 = emitTurnLife). 직접 쓰는 곳은 조립부뿐이다.
 */
import { debug } from './log.js';

/** OBSERVE-TURN-LIFE-DIAG-COMPLETE ① — 상관 id 표준 칸. 있는 것만 칸이 채워진다(사건 정의는 그대로). */
export interface TurnLifeIds {
  /** 턴(문)의 식별자 — turnSessionId 등. */
  turnId?: string;
  /** 캡슐(분리 실행)의 식별자. */
  capsuleId?: string;
  /** 사건 자체(우편·깨움·큐 항목 등)의 식별자 — itemId · msgId · wakeupId · callId. */
  eventId?: string;
}

function mergeIds(data: Record<string, unknown>, ids?: TurnLifeIds): Record<string, unknown> {
  if (!ids) return data;
  // ⛔ 이미 있는 값은 호출자 정의가 이긴다 — 표준 칸은 «보강»이지 덮어쓰기가 아니다.
  const merged: Record<string, unknown> = { ...data };
  for (const [key, value] of Object.entries(ids)) {
    if (value !== undefined && !(key in merged)) merged[key] = value;
  }
  return merged;
}

/** 방출 형태: debug.log('turn-life', 'turn-life:<event>', data) — 사건 이름 리터럴이 event 인자에 통째로 들어간다. */
export function emitTurnLife(event: string, data: Record<string, unknown>, ids?: TurnLifeIds): void {
  // observability is fail-open — a logging failure must never break the turn lifecycle.
  try { debug.log('turn-life', event, mergeIds(data, ids)); } catch { /* observability is fail-open */ }
}
