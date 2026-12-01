// ── openai-relay-request-log — OpenAI 릴레이 요청 관측 한 줄(값·비밀 0) ──
//
// A203 관측 공백 수리: 독립 OpenAI 릴레이 리스너(scripts/openai-relay-server.ts)의
// 매 요청마다 원천(tailnet 피어)·모델·상태·지연을 `openai-relay` 카테고리로 1줄 기록한다.
// 본문·프롬프트·Authorization·쿼리 문자열 등 값/비밀은 절대 기록하지 않는다.

import { debug } from '../../debug/log.js';

export type OpenAiRelayRequestOutcome = 'ok' | 'client-error' | 'server-error';

export interface OpenAiRelayRequestLogEntry {
  readonly peer: string;
  readonly method: string;
  readonly path: string;
  readonly model: string | null;
  readonly stream: boolean;
  readonly status: number;
  readonly latencyMs: number;
  readonly outcome: OpenAiRelayRequestOutcome;
}

export interface OpenAiRelayRequestLogInput {
  readonly peerAddress?: string | null;
  readonly headers?: Headers | null;
  readonly method: string;
  readonly pathname: string;
  readonly model?: string | null;
  readonly stream?: boolean;
  readonly status: number;
  readonly startedAtMs: number;
  readonly finishedAtMs?: number;
}

const SAFE_MODEL_PATTERN = /^[a-zA-Z0-9._:/@-]{1,96}$/;

function firstHeaderHop(value: string | null | undefined): string | null {
  if (!value) return null;
  const first = value.split(',')[0]?.trim() ?? '';
  if (!first) return null;
  return first.replace(/^::ffff:/i, '');
}

/** tailnet 피어 주소를 안전하게 추출한다(소켓 피어 우선, 없으면 전달 헤더의 첫 홉). */
export function resolveOpenAiRelayPeer(
  peerAddress: string | null | undefined,
  headers?: Headers | null,
): string {
  const direct = peerAddress?.trim().replace(/^::ffff:/i, '');
  if (direct) return direct;
  const forwarded = firstHeaderHop(headers?.get('x-forwarded-for'));
  if (forwarded) return forwarded;
  const realIp = firstHeaderHop(headers?.get('x-real-ip'));
  if (realIp) return realIp;
  return 'unknown';
}

/** 모델 이름만 안전 문자로 정제한다(본문/비밀 누출 차단). */
export function sanitizeRelayModelName(model: string | null | undefined): string | null {
  if (typeof model !== 'string') return null;
  const trimmed = model.trim();
  if (!trimmed || !SAFE_MODEL_PATTERN.test(trimmed)) return null;
  return trimmed;
}

/** 요청 경로에서 쿼리 문자열·프래그먼트를 제거한다. */
export function sanitizeRelayPathname(pathname: string): string {
  const withoutQuery = pathname.split('?')[0]?.split('#')[0] ?? '/';
  return withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
}

export function classifyRelayStatusOutcome(status: number): OpenAiRelayRequestOutcome {
  if (status >= 500) return 'server-error';
  if (status >= 400) return 'client-error';
  return 'ok';
}

/** 값·비밀이 0인 구조화 관측 레코드를 조립한다. */
export function buildOpenAiRelayRequestLogEntry(
  input: OpenAiRelayRequestLogInput,
): OpenAiRelayRequestLogEntry {
  const endMs = input.finishedAtMs ?? Date.now();
  const latencyMs = Math.max(0, Math.round(endMs - input.startedAtMs));
  return {
    peer: resolveOpenAiRelayPeer(input.peerAddress, input.headers),
    method: input.method.toUpperCase(),
    path: sanitizeRelayPathname(input.pathname),
    model: sanitizeRelayModelName(input.model),
    stream: input.stream === true,
    status: input.status,
    latencyMs,
    outcome: classifyRelayStatusOutcome(input.status),
  };
}

/** `eln logs --category openai-relay` 로 조회 가능한 `openai-relay` / `request` 1줄을 기록한다. */
export function logOpenAiRelayRequest(
  input: OpenAiRelayRequestLogInput,
  logSink: (category: string, event: string, data: Record<string, unknown>) => void = (c, e, d) =>
    debug.log(c, e, d),
): OpenAiRelayRequestLogEntry {
  const entry = buildOpenAiRelayRequestLogEntry(input);
  try {
    logSink('openai-relay', 'request', { ...entry });
  } catch {
    /* fail-soft: 관측 실패가 릴레이 응답을 깨지 않는다. */
  }
  return entry;
}
