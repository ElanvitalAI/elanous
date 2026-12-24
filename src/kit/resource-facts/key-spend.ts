// PAID-CAP-SEES-KEY-SPEND — today's money when the key cannot read the account balance.
// S: the daily limit is measured by how far the balance fell. 12-22 the OpenRouter key was changed for one that may not read the balance:
//    the last reading stayed, the level stayed «fine», and nothing counted for two days.
// C: such a key still answers what IT spent today — but its day is the UTC day (docs: usage_daily = «the current UTC day»), so it goes back
//    to 0 at 09:00 in Seoul. Read alone, one operator day could spend the limit twice (before and after 09:00).
// A: count both days and use the larger: what the counter grew by since the operator's midnight, and what it says for its own day.
import type { LlmStateEvent } from '../../resource-ledger/llm-policy-events.js';
import { raise, resolve, type IncidentIo } from '../incident/index.js';

export type CreditRow = NonNullable<LlmStateEvent['credits']>[string];

/** What the key says it spent in its own (UTC) day — null = it did not say. The row is «unknown» when only the balance is missing. */
export function keySpendToday(row: { readonly status: string; readonly spentTodayUsd?: number } | undefined): number | null {
  const v = row && row.status !== 'error' ? row.spentTodayUsd : undefined;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

/** Pure: the credit row of this pass from the key's own counter. The balance fields keep their last reading. */
export function creditsFromKey(before: CreditRow | undefined, usd: number, day: string, now: Date): CreditRow {
  const utcDay = now.toISOString().slice(0, 10);
  const last = before?.key;
  // A counter that went down began again (its new day, or another key): all it says is new.
  const grew = last && last.utcDay === utcDay && usd >= last.usd ? usd - last.usd : usd;
  // The first reading after balances: both may hold the same calls, so the larger counts, not the sum.
  const sinceMidnight = before?.day !== day ? grew : last ? last.sinceMidnight + grew : Math.max(before.spent ?? 0, usd);
  return { day, startBalance: before?.startBalance ?? 0, balance: before?.balance ?? 0, spent: Math.max(sinceMidnight, usd), key: { utcDay, usd, sinceMidnight } };
}

export const SPEND_UNREAD_INCIDENT = 'hq-or-spend-unread';

/** Neither the balance nor the key's own count could be read for `afterMin` minutes → one incident for GUARDIAN; the first reading closes
 *  it. A notice only: calls go on as they did, since «not measured» is not «limit reached». */
export function watchSpendUnread(t: { readonly unread: readonly string[]; readonly afterMin: number; readonly now: Date; readonly io: IncidentIo | null;
  readonly sent: Readonly<Record<string, string>>; mark(key: string, value: string): void }): 'told' | 'back' | null {
  const key = 'spend-unread-since';
  const since = t.sent[key];
  if (!t.unread.length) {
    if (!since) return null;
    const closed = t.io ? resolve(t.io, SPEND_UNREAD_INCIDENT, { by: 'GUARDIAN', why: 'the spend of today is read again' }, t.now) : null;
    t.mark(key, '');
    return closed ? 'back' : null;
  }
  if (!since) { t.mark(key, t.now.toISOString()); return null; }
  if (t.now.getTime() - Date.parse(since) < t.afterMin * 60_000 || !t.io) return null;
  const r = raise(t.io, { key: SPEND_UNREAD_INCIDENT, owner: 'GUARDIAN', severity: 'P1', by: 'GUARDIAN', actionRequired: true, refs: [...t.unread],
    detail: `못 잼: ${t.unread.join(', ')} 의 오늘 쓴 돈을 ${since.slice(0, 16)}Z 부터 읽지 못한다(잔액도, 열쇠의 오늘 사용도). 하루 상한이 재지지 않는다 · 유료 호출은 막지 않았다.` }, t.now);
  return r.outcome === 'opened' ? 'told' : null;
}

/** Pure: when a stop ends by itself at the latest, if nothing more is spent (null = it does not, or not known: a person's own rule, a balance at
 *  its floor). The day's limit counts the larger of the operator's day and the key's own (UTC) day, so each that is over it must begin again. */
export function paidBackBy(t: { readonly id: string; readonly levels: LlmStateEvent['levels']; readonly credits?: LlmStateEvent['credits']; readonly budget: number | null;
  readonly paceClears?: number; readonly dwellMs: number; readonly now: Date; readonly dayOf: (at: Date) => string }): Date | null {
  const cid = `${t.id}:credits`, level = t.levels[cid]?.level ?? 'L0', row = t.credits?.[cid], now = t.now.getTime();
  if (level === 'L3') return null;
  const step = 5 * 60_000;   // why: the guardian reads the spend every 5 minutes, so nothing goes again between two readings
  const nextDay = (dayOf: (at: Date) => string): number => {
    const today = dayOf(t.now);
    let at = Math.floor(now / step) * step;
    do at += step; while (dayOf(new Date(at)) === today);
    return at;
  };
  const ends: number[] = [];
  if (level === 'L2' && t.budget !== null) {
    if (!row?.key || row.key.sinceMidnight >= t.budget) ends.push(nextDay(t.dayOf));
    if (row?.key && row.key.usd >= t.budget) ends.push(nextDay(at => at.toISOString().slice(0, 10)));
  }
  // Each day's average begins again too.
  if (t.levels[`${cid}:pace`]?.level === 'L1' && t.paceClears !== undefined) ends.push(Math.min(t.paceClears, nextDay(t.dayOf)));
  return ends.length ? new Date(Math.ceil(Math.max(now + t.dwellMs, ...ends) / step) * step) : null;
}

/** One line when the guardian stops paid calls of a prepaid provider and one when it lets them go again — by its own judgement, no one has to
 *  switch them back on. `rows` = that provider's accounts in the decision of this pass; credits the policy itself keeps off are not a stop. */
export function watchPaidStop(t: { readonly provider: string; readonly rows: readonly { readonly credits: { readonly value: boolean; readonly winner: { readonly layer: string; readonly why: string } | null } }[];
  readonly now: Date; /** when it ends by itself, in the operator's words — null = not known */ readonly backBy?: string | null; readonly sent: Readonly<Record<string, string>>; mark(key: string, value: string): void; tell(key: string, body: string): void }): 'stopped' | 'back' | null {
  if (!t.rows.length) return null;
  const why = t.rows.every(r => !r.credits.value && r.credits.winner?.layer !== 'pack') ? t.rows[0]!.credits.winner!.why : null;
  const key = `paid-stop:${t.provider}`;
  const since = t.sent[key];
  if ((why !== null) === !!since) return null;
  t.mark(key, why !== null ? t.now.toISOString() : '');
  if (why !== null) { t.tell(`${key}:${t.now.toISOString()}`, `[GUARDIAN] ${t.provider} 유료 호출을 멈췄다 — ${why}. 구독·수업 중계·고객 자기 열쇠는 그대로 간다 · ${t.backBy ? `더 쓰지 않으면 늦어도 ${t.backBy} 쯤 스스로 다시 켠다` : '조건이 풀리면 스스로 다시 켠다(언제일지는 모른다)'}.`); return 'stopped'; }
  t.tell(`${key}:${since}:back`, `[GUARDIAN] ${t.provider} 유료 호출이 다시 간다 — 멈춤 ${Math.round((t.now.getTime() - Date.parse(since!)) / 60_000)}분.`);
  return 'back';
}
