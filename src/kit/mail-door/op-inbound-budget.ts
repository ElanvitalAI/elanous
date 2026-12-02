// kit/mail-door/op-inbound-budget — OP 앞 발신 예산 (COS-LOOP-V4 PR-3 «발신 정리(B)» · 내부 문서 `DECISION-TIERS` §10).
//
// S: 12-02 OP 앞 2153 행의 68% 가 상태·기록(LAND-GRAPH «no cell» · SUPERVISOR-JOURNAL · ORCHESTRATOR BOARD 알림·30분 숫자) · 예외는
//    주인이 따로 있는데 OP 로 왔다(GRAPH-TRIGGER 루프 예외 → TC · RLA «정체 P0 재배정» → DSP).
// C: 보내는 쪽이 «OP 에게 알리기» 를 기본으로 했다 — 원장에 이미 있는 것을 우편으로 다시 썼다.
// Q: 발신자마다 OP 앞 하루 예산과 예외의 주인을 한 장에 두고, 발신부와 문이 같은 장을 읽게 하려면?
// A: graphs/policies/op-inbound-budget.yaml ⊕ 이 순수 함수들 — opMailAllowed(발신부가 묻는 문) · exceptionOwner(예외의 주인 ·
//    decision-routing 표) · guardVerdict(임시 가드 · 만료 있음 · msg store 쓰기 문) · lintOpInboundBudget(만료·종류 검사).
// 세 얼굴: 관측 = debug.log msg.op-budget {from, skipped|rerouted} ⊕ 발신부 원장 / 판단 근거 = 정책 YAML ⊕ decision-routing.yaml /
//   수복과 인계 = 예산 0 → 원장만 · 예외 → 표의 주인 · 가드 = 아직 안 바뀐 발신부의 초과분을 COS 로(유실 0) · 만료 뒤 lint error.
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'yaml';

export const OP_INBOUND_BUDGET_FILE = resolve(import.meta.dir, '../../../graphs/policies/op-inbound-budget.yaml');
export const BUDGET_TIER_REF = 'door-tier:budget';

export interface SenderBudget { readonly perDay: number; readonly exceptions: string | null; readonly state: string }
export interface OpInboundBudget {
  readonly seat: string;
  readonly windowMs: number;
  readonly senders: ReadonlyMap<string, SenderBudget>;
  readonly guard: { readonly expiresMs: number; readonly expires: string; readonly rerouteTo: string } | null;
}

const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const up = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** Parse the table · errors are returned (the lint shows them; readers get null on any error). Pure. */
export function parseOpInboundBudget(text: string): { budget: OpInboundBudget | null; errors: string[] } {
  const errors: string[] = [];
  let y: Record<string, unknown>;
  try { y = obj(parse(text)); } catch (e) { return { budget: null, errors: [`yaml: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (y.version !== 1) errors.push('version: 1 required');
  const seat = up(y.seat);
  if (!SEAT.test(seat)) errors.push('seat: a seat address');
  const windowH = typeof y.window_h === 'number' && y.window_h > 0 ? y.window_h : NaN;
  if (Number.isNaN(windowH)) errors.push('window_h: a positive number');
  const senders = new Map<string, SenderBudget>();
  for (const [k, v] of Object.entries(obj(y.senders))) {
    const s = obj(v); const from = up(k);
    if (!SEAT.test(from)) { errors.push(`senders.${k}: not an address`); continue; }
    if (typeof s.per_day !== 'number' || !Number.isInteger(s.per_day) || s.per_day < 0) { errors.push(`senders.${from}.per_day: an integer ≥ 0`); continue; }
    senders.set(from, { perDay: s.per_day, exceptions: typeof s.exceptions === 'string' && s.exceptions.trim() ? s.exceptions.trim() : null, state: typeof s.state === 'string' ? s.state : '' });
  }
  const g = obj(y.guard);
  let guard: OpInboundBudget['guard'] = null;
  if (Object.keys(g).length) {
    const expires = typeof g.expires === 'string' ? g.expires.trim() : '';
    const expiresMs = Date.parse(`${expires}T23:59:59+09:00`);
    const to = up(g.reroute_to);
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(expires) || !Number.isFinite(expiresMs)) errors.push('guard.expires: YYYY-MM-DD');
    else if (!SEAT.test(to) || to === seat) errors.push('guard.reroute_to: a seat other than the budget seat');
    else guard = { expiresMs, expires, rerouteTo: to };
  }
  return { budget: errors.length ? null : { seat, windowMs: windowH * 3_600_000, senders, guard }, errors };
}

let cache: { key: string; budget: OpInboundBudget | null } | null = null;
/** The shipped table (cached by mtime) · null = missing / refused (senders keep mailing as before — fail-open). Never throws. */
export function readOpInboundBudget(file = OP_INBOUND_BUDGET_FILE): OpInboundBudget | null {
  try {
    const key = `${file}@${statSync(file).mtimeMs}`;
    if (cache?.key === key) return cache.budget;
    const budget = parseOpInboundBudget(readFileSync(file, 'utf8')).budget;
    cache = { key, budget };
    return budget;
  } catch { return null; }
}

/**
 * The sender's door: may `from` mail `to` (state · record)? false only when `to` is the budget seat and the sender's per_day is 0
 * (its state lives in its ledger). Any other pair · unknown sender · unreadable table → true (today's behaviour). Pure over `budget`.
 */
export function opMailAllowed(from: string, to: string, budget: OpInboundBudget | null = readOpInboundBudget()): boolean {
  if (!budget || up(to) !== budget.seat) return true;
  const b = budget.senders.get(up(from));
  return !(b && b.perDay === 0);
}

/** The decision kind a sender's exceptions are (decision-routing.yaml kinds) · null = none declared. */
export function exceptionKind(from: string, budget: OpInboundBudget | null = readOpInboundBudget()): string | null {
  return budget?.senders.get(up(from))?.exceptions ?? null;
}

/** Where a sender's exception goes now: the routing table's owner for its declared kind · `fallback` when none (fail-open). */
export function exceptionOwner(from: string, fallback: string, budget: OpInboundBudget | null = readOpInboundBudget()): { to: string; kind: string | null } {
  const kind = exceptionKind(from, budget);
  if (!kind) return { to: up(fallback) || fallback, kind: null };
  try {
    const { routeDecisionLive } = require('../decision-routing/index.js') as typeof import('../decision-routing/index.js');
    const r = routeDecisionLive({ kind, from, fallback });
    return { to: r.to, kind: r.kind };
  } catch { return { to: up(fallback) || fallback, kind: null }; }
}

/**
 * Pure: the temporary guard at the msg store's write path — a post to the budget seat from a budgeted sender that is already over
 * its per_day in the window → the guard's seat (COS · `door-tier:budget`). A first-class mail (crown · P0 · decision card ·
 * deadline) is never held back. Off after `expires`.
 */
export function guardVerdict(budget: OpInboundBudget | null, post: { from: string; to: string }, sentInWindow: number | null, firstClass: boolean, nowMs: number): { action: 'pass'; why: string } | { action: 'reroute'; to: string; why: string } {
  if (!budget || up(post.to) !== budget.seat) return { action: 'pass', why: 'not the budget seat' };
  const b = budget.senders.get(up(post.from));
  if (!b) return { action: 'pass', why: 'unbudgeted sender' };
  if (!budget.guard || nowMs > budget.guard.expiresMs) return { action: 'pass', why: 'guard off / expired' };
  if (firstClass) return { action: 'pass', why: 'first-class' };
  if (sentInWindow === null) return { action: 'pass', why: 'count unknown' };
  if (sentInWindow < b.perDay) return { action: 'pass', why: `inside budget ${sentInWindow}/${b.perDay}` };
  return { action: 'reroute', to: budget.guard.rerouteTo, why: `over budget ${sentInWindow}/${b.perDay}` };
}

/** The lint (`eln federation lint` and the rules test): refused table · an expired guard · an exception kind the routing table lacks. */
export interface BudgetFinding { readonly level: 'error' | 'warn'; readonly code: string; readonly line: string }
export function lintOpInboundBudget(text: string, nowMs: number, routingKinds: ReadonlySet<string> | null): BudgetFinding[] {
  const { budget, errors } = parseOpInboundBudget(text);
  const out: BudgetFinding[] = errors.map(e => ({ level: 'error' as const, code: 'op-budget-refused', line: `op-inbound-budget.yaml: ${e}` }));
  if (!budget) return out;
  if (budget.guard && nowMs > budget.guard.expiresMs) out.push({ level: 'error', code: 'op-budget-guard-expired', line: `op-inbound-budget guard expired ${budget.guard.expires} — finish the sender conversion and delete the guard block` });
  for (const [from, b] of budget.senders) {
    if (b.exceptions && routingKinds && !routingKinds.has(b.exceptions)) out.push({ level: 'error', code: 'op-budget-unknown-kind', line: `op-inbound-budget senders.${from}.exceptions: ${b.exceptions} is not a decision-routing kind` });
    if (b.perDay === 0 && !b.state.trim()) out.push({ level: 'warn', code: 'op-budget-no-ledger', line: `op-inbound-budget senders.${from}: per_day 0 without a state ledger named` });
  }
  return out;
}
