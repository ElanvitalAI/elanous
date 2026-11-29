// fed-state · waiting-on-missing-party (MAIL-DEAD-ADDRESS-GUARD ② · CEO 11-29 16:0x «서브 조율자는 뭐 하고 있었으며 OP 는 이런
// 미스매칭을 왜 안 보는 구조인가»).
//
// S: TC-H-POOL-2 sat ✋ waiting on «RES 의 영수 회신» — RES has no seat. Nothing compared «who is waited on» with «who can
//    answer», so neither the space coordinator nor OP saw it.
// A: one pure rule over facts the snapshot already reads — open ✋ (receiver) · cell blocks (`on`) · unanswered requests to
//    an address nobody answers — against the party's state: the address book says nobody answers (kit/mail-door) · the seat
//    has no live pane · its pane has been IDLE ≥ idleMinutes. A loop-agent address with an inbox passes. Each finding is an
//    anomaly (fed snapshot ⊕ the OP world card's first lines) and a CASE whose owner is the waiter's coordinator; past the
//    case SLA it climbs to OP once (existing case ledger · mail through the msg store).
// 세 얼굴: 관측 = anomaly `waiting-on-missing-party` ⊕ cases/waiting-on-missing-party.jsonl · 판단 근거 = the address row /
// pane state named in the why · 수복과 인계 = the guide (where to ask instead) to the coordinator, then OP at the SLA.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { addressHasNoAnswer, type MailAddressBook } from '../kit/mail-door/addresses.js';
import { moveCase, openCase, openCases, readCases, overdueCases } from '../kit/case-ledger/index.js';

export const WAITING_MISSING_RULE = 'waiting-on-missing-party';
export const WAITING_CASE_DOMAIN = 'waiting-on-missing-party';

export interface WaitingPolicy { readonly idleMinutes: number; readonly requestWindowMinutes: number; readonly caseSlaMinutes: number; readonly escalateTo: string; readonly sender: string }
/** The policy file cannot be read: the time rules are off (IDLE never counts · no request window · no SLA climb) — the
 *  address-book and no-pane rules still run. Every number lives in waiting-missing.yaml. */
function unreadablePolicy(): WaitingPolicy {
  return { idleMinutes: Number.POSITIVE_INFINITY, requestWindowMinutes: 0, caseSlaMinutes: Number.POSITIVE_INFINITY, escalateTo: 'OP', sender: 'FED-SNAPSHOT' };
}

export function readWaitingPolicy(file: string = join(import.meta.dir, 'waiting-missing.yaml')): WaitingPolicy {
  try {
    const o = parseYaml(readFileSync(file, 'utf8')) as Record<string, unknown>;
    const DEFAULTS = unreadablePolicy();
    const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : d);
    const str = (v: unknown, d: string) => (typeof v === 'string' && v.trim() ? v.trim().toUpperCase() : d);
    return { idleMinutes: num(o.idleMinutes, DEFAULTS.idleMinutes), requestWindowMinutes: num(o.requestWindowMinutes, DEFAULTS.requestWindowMinutes),
      caseSlaMinutes: num(o.caseSlaMinutes, DEFAULTS.caseSlaMinutes), escalateTo: str(o.escalateTo, DEFAULTS.escalateTo), sender: str(o.sender, DEFAULTS.sender) };
  } catch { return unreadablePolicy(); }
}

/** One open wait: `waiter` waits on `party` (via a ✋ · a cell block · a request mail). */
export interface WaitIn { readonly waiter: string; readonly party: string; readonly via: string; readonly since?: string | null }
/** What the rule needs of a seat row (fed snapshot SeatRow). */
export interface PartyState { readonly seat: string; readonly role: string; readonly pane: string; readonly since: string | null }
export interface WaitingFinding { readonly waiter: string; readonly party: string; readonly via: readonly string[]; readonly why: string }

const up = (s: string | null | undefined) => (s ?? '').trim().toUpperCase();

/** Pure: why `party` cannot answer (null = it can, or we cannot tell). */
export function missingPartyWhy(party: string, book: MailAddressBook | null, seats: ReadonlyMap<string, PartyState>, now: Date, policy: WaitingPolicy = readWaitingPolicy()): string | null {
  const row = book ? addressHasNoAnswer(book, party) : null;
  if (row) return `nobody answers ${up(party)} (address book) — ${row.guide}`;
  const s = seats.get(up(party));
  if (!s || s.role === 'loop') return null; // unknown seat → cannot tell · a loop agent's inbox answers
  if (s.pane === 'NO-PANE' || s.pane === 'EXITED') return `${s.seat} has no live pane (${s.pane})`;
  if (s.pane === 'IDLE' && s.since) {
    const min = Math.round((now.getTime() - Date.parse(s.since)) / 60_000);
    if (Number.isFinite(min) && min >= policy.idleMinutes) return `${s.seat} IDLE ${min}m (≥${policy.idleMinutes}m)`;
  }
  return null;
}

/** Pure: one finding per (waiter, party) whose party cannot answer. */
export function detectWaitingOnMissing(waits: readonly WaitIn[], book: MailAddressBook | null, seats: ReadonlyMap<string, PartyState>, now: Date, policy: WaitingPolicy = readWaitingPolicy()): WaitingFinding[] {
  const by = new Map<string, { waiter: string; party: string; via: string[]; why: string }>();
  for (const w of waits) {
    const waiter = up(w.waiter); const party = up(w.party);
    if (!waiter || !party || waiter === party) continue;
    const key = `${waiter}>${party}`;
    const prev = by.get(key);
    if (prev) { if (!prev.via.includes(w.via)) prev.via.push(w.via); continue; }
    const why = missingPartyWhy(party, book, seats, now, policy);
    if (why) by.set(key, { waiter, party, via: [w.via], why });
  }
  return [...by.values()].sort((a, b) => a.waiter.localeCompare(b.waiter) || a.party.localeCompare(b.party));
}

export const waitingCaseId = (f: Pick<WaitingFinding, 'waiter' | 'party'>): string => `wait:${f.waiter}>${f.party}`;

export interface WaitingCaseDeps {
  readonly stateRoot: string;
  readonly now: Date;
  /** The waiter's coordinator (federation ladder) · null = unknown → escalateTo. */
  readonly coordinatorOf: (seat: string) => string | null;
  /** Post one mail idempotently by key (msg store appendWithProvenance) · returns the row id or null. */
  readonly post: (key: string, to: string, body: string) => number | null;
  readonly policy?: WaitingPolicy;
}

export interface WaitingCaseResult { readonly opened: string[]; readonly escalated: string[]; readonly resolved: string[] }

/**
 * Sync the findings into the case ledger: a new finding opens a case owned by the waiter's coordinator (one notice mail
 * to it) · an open case past the SLA climbs ONCE to `escalateTo` · an open case whose finding is gone resolves.
 */
export function syncWaitingCases(findings: readonly WaitingFinding[], deps: WaitingCaseDeps): WaitingCaseResult {
  const policy = deps.policy ?? readWaitingPolicy();
  const res = { opened: [] as string[], escalated: [] as string[], resolved: [] as string[] };
  const before = new Map(readCases(deps.stateRoot, WAITING_CASE_DOMAIN).map((c) => [c.id, c] as const));
  const live = new Set<string>();
  for (const f of findings) {
    const id = waitingCaseId(f);
    live.add(id);
    const prev = before.get(id);
    if (prev && prev.state !== 'resolved') continue;
    const owner = up(deps.coordinatorOf(f.waiter)) || policy.escalateTo;
    const c = openCase(deps.stateRoot, { domain: WAITING_CASE_DOMAIN, id, subject: `${f.waiter} waits on ${f.party}`, owner, slaMin: policy.caseSlaMinutes,
      by: policy.sender, why: f.why.slice(0, 300), refs: f.via.slice(0, 5) }, deps.now);
    if (!c) continue;
    res.opened.push(id);
    deps.post(`${WAITING_CASE_DOMAIN}:${id}:${c.detectedAt}`, owner,
      `[대기 불일치 · ${WAITING_MISSING_RULE}] ${f.waiter} 가 ${f.party} 를 기다린다(${f.via.join(' · ')}) — ${f.why}. 조율자 조치: 답할 주체로 다시 묻게 하거나 직접 답한다 · ${policy.caseSlaMinutes}분 안에 정상화 안 되면 ${policy.escalateTo} 로 오른다.`);
  }
  const cases = readCases(deps.stateRoot, WAITING_CASE_DOMAIN);
  for (const c of openCases(cases)) {
    if (!live.has(c.id)) { if (moveCase(deps.stateRoot, WAITING_CASE_DOMAIN, c.id, 'resolved', { by: policy.sender, why: 'the wait closed or the party answers again' }, deps.now)) res.resolved.push(c.id); }
  }
  for (const c of overdueCases(readCases(deps.stateRoot, WAITING_CASE_DOMAIN), deps.now)) {
    if (!moveCase(deps.stateRoot, WAITING_CASE_DOMAIN, c.id, 'escalated', { by: policy.sender, why: `owner ${c.owner} did not normalize within ${c.slaMin}m` }, deps.now)) continue;
    res.escalated.push(c.id);
    deps.post(`${WAITING_CASE_DOMAIN}:${c.id}:escalated:${c.detectedAt}`, policy.escalateTo,
      `[대기 불일치 상향 · ${c.slaMin}분] ${c.subject} — 칸 주인 조율자 ${c.owner} 가 정상화하지 않았다 (${c.history[0]?.why ?? ''}). 서브 조율자 공백.`);
  }
  return res;
}

/** Unanswered requests (request · decision intent · needs ack · no reply · not acked) to the addresses nobody answers, inside the
 *  window — read straight from the ledger (read-only SQL). */
export function unansweredRequestsTo(db: import('bun:sqlite').Database, addresses: readonly string[], sinceIso: string, limit = 500): WaitIn[] {
  if (!addresses.length) return [];
  const marks = addresses.map(() => '?').join(',');
  const rows = db.query(`SELECT m.id, m.sender, m.recipient, m.created_at FROM msg_messages m
    WHERE m.recipient IN (${marks}) AND m.created_at >= ? AND m.intent IN ('request','decision') AND m.needs_ack = 1
      AND m.id > COALESCE((SELECT c.last_id FROM msg_cursors c WHERE c.recipient = m.recipient), 0)
      AND NOT EXISTS (SELECT 1 FROM msg_message_acks a WHERE a.message_id = m.id)
      AND NOT EXISTS (SELECT 1 FROM msg_messages r WHERE r.reply_to = m.id)
    ORDER BY m.id DESC LIMIT ?`).all(...addresses.map(up), sinceIso, limit) as Array<{ id: number; sender: string; recipient: string; created_at: string }>;
  return rows.map((r) => ({ waiter: r.sender, party: r.recipient, via: `request #${r.id}`, since: r.created_at }));
}
