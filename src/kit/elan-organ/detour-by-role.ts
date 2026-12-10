// ELAN-DETOUR-BY-ROLE · 채널 끊김 우회 — 수신 주소는 탭이 아니라 역할.
// 우편·카드·신호는 역할 주소(RoleMail)로 보내고, 배달 실패(pane 없음)·무응답 N분이면
// liaison-map 사다리(대리 → 상위 캡틴 → OP)를 따라 자동 승계한다.
// 기다리는 쪽도 대체 경로(다른 공급자·다른 호스트·다른 손)를 스스로 탐색하고,
// 승계·우회 행은 전부 원장(jsonl)에 남는다. 칸: 0.4.10 ELAN-DETOUR-BY-ROLE · done-when 정본.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/** 역할 주소 우편 — 받는 쪽은 탭 id가 아니라 역할이다. */
export interface RoleMail { readonly id: string; readonly role: string; readonly body: string }

/** 수신자 상태 — 실배선은 pane 관측·응답 원장에서, 시뮬은 이 경계만 위조한다. */
export interface RecipientState { readonly alive: boolean; readonly responds: boolean }

export type DetourRoute = 'primary' | 'deputy' | 'captain' | 'op' | 'alternate';

/** 승계·우회 원장 행 — kind: no-response(무응답/pane 없음) · escalate(승계) · handled(처리됨) · detour(대체 경로). */
export interface DetourRow {
  readonly at: string;
  readonly mail: string;
  readonly kind: 'no-response' | 'escalate' | 'handled' | 'detour';
  readonly route: DetourRoute;
  readonly fromRole: string;
  readonly toRole: string;
  readonly minute: number;
  readonly why: string;
}

export interface DetourConfig {
  /** 무응답 판정 분(N분) — 첫 배달 후 이만큼 조용하면 승계한다. */
  readonly noResponseMinutes: number;
  /** 대리 처리 기한 분(완료선: 15분). */
  readonly handleDeadlineMinutes: number;
  /** liaison-map 사다리: 역할 → [대리, 상위(캡틴), OP]. */
  readonly ladder: Readonly<Record<string, readonly string[]>>;
}

export interface DetourDeps {
  readonly config: DetourConfig;
  /** 역할 수신 상태 관측 경계. */
  readonly recipient: (role: string) => RecipientState | null;
  /** 원장 경로 — null이면 기록하지 않는다(순수 계산 재사용). */
  readonly ledgerPath: string | null;
}

export interface DeliverOutcome {
  readonly mail: string;
  readonly route: DetourRoute;
  readonly handledBy: string | null;
  readonly minute: number;
  readonly withinDeadline: boolean;
  readonly rows: readonly DetourRow[];
}

function appendRows(ledgerPath: string | null, rows: readonly DetourRow[]): void {
  if (!ledgerPath || rows.length === 0) return;
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
}

function routeForCandidate(index: number): DetourRoute {
  return index === 0 ? 'deputy' : index === 1 ? 'captain' : 'op';
}

/**
 * 역할 주소 우편 한 통 배달. 주인이 응답하면 그대로 처리하고,
 * pane 이 죽었으면(배달 실패) 즉시, 살아있는데 N분 무응답이면 사다리를 따라 승계한다.
 * 매 승계·처리 행을 원장에 남긴다.
 */
export async function deliverByRole(mail: RoleMail, deps: DetourDeps, minuteAtAttempt: number, firstAttemptMinute = minuteAtAttempt): Promise<DeliverOutcome> {
  const { config } = deps;
  const rows: DetourRow[] = [];
  const at = new Date().toISOString();
  const primary = deps.recipient(mail.role);
  if (primary && primary.alive && primary.responds) {
    rows.push({ at, mail: mail.id, kind: 'handled', route: 'primary', fromRole: mail.role, toRole: mail.role, minute: minuteAtAttempt, why: 'primary answered' });
    appendRows(deps.ledgerPath, rows);
    return { mail: mail.id, route: 'primary', handledBy: mail.role, minute: minuteAtAttempt, withinDeadline: true, rows };
  }
  const silent = primary !== null && primary.alive && !primary.responds;
  const elapsed = minuteAtAttempt - firstAttemptMinute;
  if (silent && elapsed < config.noResponseMinutes) {
    return { mail: mail.id, route: 'primary', handledBy: null, minute: minuteAtAttempt, withinDeadline: true, rows: [] };
  }
  rows.push({ at, mail: mail.id, kind: 'no-response', route: 'primary', fromRole: mail.role, toRole: mail.role, minute: minuteAtAttempt, why: primary && primary.alive ? `silent ≥ ${config.noResponseMinutes}min` : 'pane dead (no pane)' });
  const ladder = config.ladder[mail.role] ?? ['OP'];
  let fromRole = mail.role;
  for (let i = 0; i < ladder.length; i++) {
    const candidate = ladder[i];
    const route = routeForCandidate(i);
    const state = deps.recipient(candidate);
    if (i > 0) rows.push({ at, mail: mail.id, kind: 'escalate', route, fromRole, toRole: candidate, minute: minuteAtAttempt, why: `${fromRole} did not answer` });
    if (state && state.alive && state.responds) {
      rows.push({ at, mail: mail.id, kind: 'handled', route, fromRole, toRole: candidate, minute: minuteAtAttempt, why: 'deputy handled the role-addressed mail' });
      appendRows(deps.ledgerPath, rows);
      return { mail: mail.id, route, handledBy: candidate, minute: minuteAtAttempt, withinDeadline: minuteAtAttempt <= config.handleDeadlineMinutes, rows };
    }
    rows.push({ at, mail: mail.id, kind: 'no-response', route, fromRole, toRole: candidate, minute: minuteAtAttempt, why: state && state.alive ? 'silent' : 'pane dead (no pane)' });
    fromRole = candidate;
  }
  appendRows(deps.ledgerPath, rows);
  return { mail: mail.id, route: 'op', handledBy: null, minute: minuteAtAttempt, withinDeadline: minuteAtAttempt <= config.handleDeadlineMinutes, rows };
}

/** 기다리는 쪽이 스스로 탐색하는 대체 경로 — 다른 공급자·다른 호스트·다른 손을 순서대로 시도한다. */
export interface AlternateRoute { readonly provider: string; readonly host: string; readonly hand: string; readonly alive: boolean }
export interface AlternateOutcome { readonly chosen: AlternateRoute | null; readonly rows: readonly DetourRow[] }

export function exploreAlternates(need: { readonly id: string; readonly role: string }, routes: readonly AlternateRoute[], ledgerPath: string | null, minute: number): AlternateOutcome {
  const at = new Date().toISOString();
  for (const r of routes) {
    const row: DetourRow = { at, mail: need.id, kind: 'detour', route: 'alternate', fromRole: need.role, toRole: `${r.provider}/${r.host}/${r.hand}`, minute, why: r.alive ? 'alternate route alive — detoured' : 'alternate route dead — keep exploring' };
    appendRows(ledgerPath, [row]);
    if (r.alive) return { chosen: r, rows: [row] };
  }
  return { chosen: null, rows: [] };
}
