// SEAT-QUIET — SEAT-GOAL-CONTINUE-SWITCH ⊕ SEAT-MAIL-WAKE-CROWN-COS-ONLY (대표 12-19 «auto pilot 은 항상 기본 꺼짐 · goal 설정 기능
// 역효과 · 메시지를 모두 받는 상태가 아니라 프리하게 — 대표 요청을 언제든 들을 수 있게» ⊕ OP 07:1x «COS 카드는 긴급 등급만 깨움 ·
// 나머지는 다음 회의 턴 입력에 결정 필요 n · 목록»).
//
// S: ELN OP 12 h 턴 308 — goal-continue 79 · 우편 알림 127 · 끼어듦 116. 자리가 스스로 턴을 열고 모든 우편이 턴을 열었다.
// C: 사람 입력과 crown 은 언제나 즉시 · 우편은 버리지 않는다 · 판정은 정식 필드만(본문 키워드 0) · 값은 원장(ops-value)·기본은 YAML.
// Q: 자리마다 자가 이어가기 턴과 «턴을 여는 우편»을 어떻게 고르나?
// A: graphs/policies/seat-quiet.yaml(⊕ withOpsValues 원장 덮어쓰기) → {@link seatGoalContinueEnabled} · {@link seatMailWakeMode} ·
//    {@link mailWakesSeat}. 깨우지 않는 우편은 {@link createHeldMailBox} 에 쌓였다가 다음 턴 입력에 한 덩어리로 실린다.
//
// 세 얼굴: 관측 = debug.log('seat.quiet', …) (호출자) · 판단 근거 = 이 파일의 순수 함수 · 수복과 인계 = 보류 우편은 원장에 미확인으로 남고
// 다음 턴 입력의 «결정 필요 n · 목록» 으로 넘어간다(`eln msg list --to <자리>` 로 본문).

import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { withOpsValues } from '../kit/ops-values/live.js';
import { withHeldMailContext } from '../chat/interjection.js';

export const SEAT_QUIET_FILE = 'seat-quiet.yaml';
export const MAIL_WAKE_MODES = ['all', 'crown-urgent-cos'] as const;
export type MailWakeMode = (typeof MAIL_WAKE_MODES)[number];

export interface SeatQuietPolicy {
  readonly goalContinue: { readonly default: boolean; readonly seats: Readonly<Record<string, boolean>> };
  readonly mailWake: { readonly default: MailWakeMode; readonly seats: Readonly<Record<string, MailWakeMode>>; readonly cosUrgentMinPriority: number; readonly carryMax: number;
    /** ORGAN-WAKE-READS-TEST-WORLD: how many different seats may be knocked within one debounce window (5 min) */ readonly knockSeatsMax: number;
    /** a pane whose person typed within this many minutes is not knocked */ readonly personIdleMin: number };
}

/** The built-in fallback when the YAML is missing or broken — the quiet side for OP (대표 12-19), the old rule elsewhere. */
export const SEAT_QUIET_FALLBACK: SeatQuietPolicy = {
  goalContinue: { default: false, seats: {} },
  mailWake: { default: 'all', seats: { OP: 'crown-urgent-cos' }, cosUrgentMinPriority: 1, carryMax: 20, knockSeatsMax: 6, personIdleMin: 30 },
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isMode = (v: unknown): v is MailWakeMode => typeof v === 'string' && (MAIL_WAKE_MODES as readonly string[]).includes(v);

/** Parse the policy document. Every malformed field falls back to {@link SEAT_QUIET_FALLBACK} (field by field). */
export function parseSeatQuietPolicy(doc: unknown): SeatQuietPolicy {
  const root = isObj(doc) ? doc : {};
  const gc = isObj(root.goal_continue) ? root.goal_continue : {};
  const mw = isObj(root.mail_wake) ? root.mail_wake : {};
  const gcDefault = typeof gc.default === 'boolean' ? gc.default : SEAT_QUIET_FALLBACK.goalContinue.default;
  const gcSeats: Record<string, boolean> = {};
  if (isObj(gc.seats)) for (const [seat, v] of Object.entries(gc.seats)) if (typeof v === 'boolean') gcSeats[seat.toUpperCase()] = v;
  const mwDefault = isMode(mw.default) ? mw.default : SEAT_QUIET_FALLBACK.mailWake.default;
  const mwSeats: Record<string, MailWakeMode> = { ...SEAT_QUIET_FALLBACK.mailWake.seats };
  if (isObj(mw.seats)) for (const [seat, v] of Object.entries(mw.seats)) if (isMode(v)) mwSeats[seat.toUpperCase()] = v;
  const minP = typeof mw.cos_urgent_min_priority === 'number' && Number.isInteger(mw.cos_urgent_min_priority) && mw.cos_urgent_min_priority >= 0 && mw.cos_urgent_min_priority <= 2
    ? mw.cos_urgent_min_priority : SEAT_QUIET_FALLBACK.mailWake.cosUrgentMinPriority;
  const carryMax = typeof mw.carry_max === 'number' && Number.isInteger(mw.carry_max) && mw.carry_max >= 1 && mw.carry_max <= 200
    ? mw.carry_max : SEAT_QUIET_FALLBACK.mailWake.carryMax;
  const int = (v: unknown, min: number, max: number, fallback: number): number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : fallback;
  const knockSeatsMax = int(mw.knock_seats_max, 0, 50, SEAT_QUIET_FALLBACK.mailWake.knockSeatsMax);
  const personIdleMin = int(mw.person_idle_min, 1, 240, SEAT_QUIET_FALLBACK.mailWake.personIdleMin);
  return { goalContinue: { default: gcDefault, seats: gcSeats }, mailWake: { default: mwDefault, seats: mwSeats, cosUrgentMinPriority: minP, carryMax, knockSeatsMax, personIdleMin } };
}

const repoRoot = (): string => resolve(import.meta.dir, '../..');
/** The live policy: repo YAML ⊕ the ops-value ledger overlay. Never throws (unreadable = fallback). */
export function loadSeatQuietPolicy(opts: { root?: string; overlay?: (doc: unknown) => unknown } = {}): SeatQuietPolicy {
  try {
    const doc = parse(readFileSync(join(opts.root ?? repoRoot(), 'graphs', 'policies', SEAT_QUIET_FILE), 'utf8')) as unknown;
    return parseSeatQuietPolicy((opts.overlay ?? ((d) => withOpsValues(SEAT_QUIET_FILE, d)))(doc));
  } catch { return SEAT_QUIET_FALLBACK; }
}

/** May this seat open its own goal-continue turns? `null` seat (not a seat TUI) = the old env rule decides (true here). */
export function seatGoalContinueEnabled(policy: SeatQuietPolicy, seat: string | null | undefined): boolean {
  if (!seat) return true;
  return policy.goalContinue.seats[seat.toUpperCase()] ?? policy.goalContinue.default;
}

export function seatMailWakeMode(policy: SeatQuietPolicy, seat: string | null | undefined): MailWakeMode {
  if (!seat) return 'all';
  return policy.mailWake.seats[seat.toUpperCase()] ?? policy.mailWake.default;
}

/** The structured fields the wake rule reads (never the body). */
export interface WakeMail {
  readonly from?: string | null;
  readonly kind?: string | null;
  readonly intent?: string | null;
  readonly crownDirective?: string | null;
  readonly origin?: { readonly kind?: string | null; readonly seat?: string | null } | null;
  readonly priority?: number | null;
}

export type WakeVerdict = { readonly wake: true; readonly why: 'mode-all' | 'crown' | 'human' | 'cos-urgent' } | { readonly wake: false; readonly why: 'held' };

/** CARD_KINDS — the ledger `kind` values a COS card is posted with (OP decision COS-CARD-WAKE-POLICY 12-19 07:2x). */
const CARD_KINDS: ReadonlySet<string> = new Set(['card', 'decision', 'decision-card']);
/**
 * A COS card = a mail whose structured `kind` is a card kind. `intent: decision` alone is NOT a card (an info-kind mail with a
 * decision intent is ordinary mail and waits for the next council input). Never the body.
 */
export function isCosCard(mail: Pick<WakeMail, 'kind'>): boolean {
  return CARD_KINDS.has((mail.kind ?? '').trim().toLowerCase());
}

/** Does this mail open a turn (or join the running one) on a seat in `mode`? */
export function mailWakesSeat(mode: MailWakeMode, mail: WakeMail, cosUrgentMinPriority = SEAT_QUIET_FALLBACK.mailWake.cosUrgentMinPriority): WakeVerdict {
  if (mode === 'all') return { wake: true, why: 'mode-all' };
  if (typeof mail.crownDirective === 'string' && mail.crownDirective.trim()) return { wake: true, why: 'crown' };
  if (mail.origin?.kind === 'human') return { wake: true, why: 'human' };
  const sender = (mail.origin?.seat ?? mail.from ?? '').trim().toUpperCase();
  if (sender === 'COS' && isCosCard(mail) && (mail.priority ?? 0) >= cosUrgentMinPriority) return { wake: true, why: 'cos-urgent' };
  return { wake: false, why: 'held' };
}

export interface HeldMail { readonly msgId: number; readonly from: string; readonly kind?: string | null; readonly intent?: string | null; readonly body: string }

export interface HeldMailBox {
  hold(mail: HeldMail): void;
  size(): number;
  /** Snapshot for the next turn: the text with the «결정 필요 n · 목록» block; `commit` drops exactly those rows once the turn started. */
  prepare(text: string): { text: string; count: number; commit(): number };
}

const oneLine = (s: string, max: number): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return Array.from(t).length > max ? `${Array.from(t).slice(0, max - 1).join('')}…` : t;
};

/** The block a held summary adds in front of the next turn's input (pull · no wake of its own). */
export function heldMailBlock(rows: readonly HeldMail[], carryMax: number): string {
  const shown = rows.slice(0, carryMax);
  const lines = shown.map((m) => `- #${m.msgId} ${m.from}${m.kind ? `·${m.kind}` : ''}${m.intent ? `·${m.intent}` : ''} — ${oneLine(m.body, 80)}`);
  if (rows.length > shown.length) lines.push(`- … 외 ${rows.length - shown.length}통 (eln msg list)`);
  return `[보류 우편 · 결정 필요 ${rows.length}] 깨우지 않고 쌓아 둔 우편이다(원장 미확인 그대로 · 본문은 eln msg list). 이번 턴에 처리할 것만 고른다.\n${lines.join('\n')}`;
}

export function createHeldMailBox(opts: { carryMax?: number } = {}): HeldMailBox {
  const carryMax = opts.carryMax ?? SEAT_QUIET_FALLBACK.mailWake.carryMax;
  let rows: HeldMail[] = [];
  return {
    hold(mail) { if (!rows.some((r) => r.msgId === mail.msgId)) rows = [...rows, mail]; },
    size: () => rows.length,
    prepare(text) {
      const snap = rows;
      if (snap.length === 0) return { text, count: 0, commit: () => 0 };
      return {
        text: withHeldMailContext(text, heldMailBlock(snap, carryMax)),
        count: snap.length,
        commit: () => { const ids = new Set(snap.map((r) => r.msgId)); const before = rows.length; rows = rows.filter((r) => !ids.has(r.msgId)); return before - rows.length; },
      };
    },
  };
}

/** The structured message fields the TUI's two mail readers (notice watcher · seat plan) hand the wake filter. */
export interface QuietMailMessage extends WakeMail { readonly id: number; readonly from: string; readonly body: string }

export interface SeatQuietMail {
  /** The filter both mail readers get (entry.ts): false = held here, never a queue row, plan item or mid-turn carry. */
  wakeFilter(seat: string, message: QuietMailMessage): boolean;
  /** Every turn's input goes through this right before the child starts; `commit` once the child took the prompt. */
  carry(text: string): { text: string; count: number; commit(): number };
  held(): number;
}

/**
 * THE TUI wiring of SEAT-MAIL-WAKE-CROWN-COS-ONLY (entry.ts calls exactly this — no second copy): the wake verdict per mail,
 * the held box, and the turn-input carry. Observation: `log('mail-wake' | 'mail-held' | 'held-carried', …)`.
 */
export function createSeatQuietMail(deps: { policy: () => SeatQuietPolicy; log?: (event: string, data: Record<string, unknown>) => void }): SeatQuietMail {
  const log = (event: string, data: Record<string, unknown>): void => { try { deps.log?.(event, data); } catch { /* observability is fail-open */ } };
  const box = createHeldMailBox({ carryMax: deps.policy().mailWake.carryMax });
  return {
    wakeFilter(seat, message) {
      const policy = deps.policy();
      const verdict = mailWakesSeat(seatMailWakeMode(policy, seat), message, policy.mailWake.cosUrgentMinPriority);
      if (verdict.wake) { if (verdict.why !== 'mode-all') log('mail-wake', { seat, msgId: message.id, why: verdict.why }); return true; }
      box.hold({ msgId: message.id, from: message.from, kind: message.kind ?? null, intent: message.intent ?? null, body: message.body });
      log('mail-held', { seat, msgId: message.id, from: message.from, held: box.size() });
      return false;
    },
    carry(text) {
      const out = box.prepare(text);
      if (out.count > 0) log('held-carried', { count: out.count });
      return out;
    },
    held: () => box.size(),
  };
}
