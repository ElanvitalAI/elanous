// DEC-TG(대표 10-02 07:1x) — «밖에 있어도 주요 결정을 텔레그램·디스코드로 다 끝낸다».
// `elanous decisions raise` 로 올라온 결정 → 대표 DM 카드(SCQA 요약 ⊕ 선택지 버튼 ⊕ 메모 달기) → 누르면 CLI `decide` 와 같은
// 원장 메서드로 기록 → 올린 자리에 회신 → 카드는 «결정됨: A · 시각»으로 바뀐다.
// ⛔ 보안: 버튼은 대표 id 만 받는다(그 밖은 무시 ⊕ 관측). 되돌릴 수 없는 범주(결제·외부 게시·보안·비가역)는 «되돌릴 수 없음» ⊕ 두 번 확인.
// 플랫폼(텔레그램·디스코드)은 `CardTransport` 하나만 구현한다 — 판단은 전부 여기 있다.
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { readCardStatus } from './card-status.js';
import { dirname, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import { readPendingQuestions } from '../ask-user-question/pending-questions.js';
import { DecisionLedger, type ApprovalProofBinding, type DecisionEntry, type HumanProof } from './decision-ledger.js';
import { proofWanted, signApprovalProof, type SignOutcome } from './approval-signer.js';
import { applyCliConfirm, CLI_CONFIRM_APPLIED_PREFIX, cliConfirmAppliedLine, cliConfirmExpired, isCliConfirmCard, type CliConfirmApply } from './cli-oob-confirm.js';
import { appendCardStatus } from './card-status.js';
import { OWNER_QUESTION_CARD_AGENT, OWNER_QUESTION_EXPIRED } from '../browser-shared/owner-question.js';

export type CardPlatform = 'telegram' | 'discord' | 'slack' | 'webpush';
export interface CardButton { label: string; data: string }
export interface CardView { text: string; buttons: CardButton[][] }
export interface CardRef { chat: string; message: string }

/** What a platform must provide. Every method is best-effort; failures are observed, never thrown to the poller. */
export interface CardTransport {
  platform: CardPlatform;
  /** Owner DM destinations (Telegram chat id = user id for a DM; Discord DM channel id). */
  ownerChats(): Promise<string[]>;
  send(chat: string, view: CardView): Promise<CardRef | null>;
  edit(ref: CardRef, view: CardView): Promise<void>;
  /** Plain text (reminders, list replies). */
  notify(chat: string, text: string): Promise<void>;
}

const IRREVERSIBLE = new Set(['money', 'publish', 'security', 'irreversible', 'secret']);
export const DECISION_DATA_PREFIX = 'dec:';
/** LAND-REVIEW-WAIVER-DELEGATION — a card carrying this ref is a crown signature (e.g. a review waiver): its buttons count only
 *  when the owner taps them in the owner's own private chat (chat id = owner id), never in a group the owner is part of. */
export const CROWN_SIGN_PRIVATE_REF = 'crown-sign:private';
const REMIND_BEFORE_MS = 2 * 3600_000;
const WEBPUSH_MAX_SEND_ATTEMPTS = 3;

export function isIrreversible(entry: Pick<DecisionEntry, 'category'>): boolean {
  return IRREVERSIBLE.has(entry.category);
}

const kst = (at: string) => Number.isFinite(Date.parse(at))
  ? new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(at))
  : '읽을 수 없음';

/** The card opens with a short pitch; the full question and choice buttons remain below it. */
export function renderCardText(e: DecisionEntry, extra: { note?: string; confirm?: string } = {}): string {
  const recommendedKey = 'option' in e.recommendation ? e.recommendation.option : undefined;
  const recommended = e.options.find(o => o.key === recommendedKey);
  const alternative = e.options.find(o => o.key === e.alternative);
  const lines = [
    `🗳 결정 요청 ${e.id}${isIrreversible(e) ? ' · ⚠️ 되돌릴 수 없음' : ''}`,
    `«${e.title}» · 올린 자리: ${e.raisedBy.agent}${e.raisedBy.track ? `(${e.raisedBy.track})` : ''}`,
    '',
    `S: ${e.scqa.s.replace(/\s+/g, ' ')}`,
    `C: ${e.scqa.c.replace(/\s+/g, ' ')}`,
    `Q: ${(e.scqa.q ?? '(비움)').replace(/\s+/g, ' ')}`,
    `A: ${(e.scqa.a ?? '(비움)').replace(/\s+/g, ' ')}`,
    'skipped' in e.recommendation ? `권고 없음: ${e.recommendation.reason}` : `권고: ${recommended?.label ?? e.recommendation.option} — ${e.recommendation.why}`,
    ...(alternative ? [`대안: ${alternative.label} — ${alternative.consequence}`] : []),
    e.crossCheck?.length ? `교차 확인: ${e.crossCheck.map(check => `${check.seat} ✓ ${check.note.replace(/\s+/g, ' ')}`).join(' · ')}` : `교차 확인 없음(${e.crossCheckSkipped ?? '미기재'})`,
    ...(e.dissent ? [`이견: ${e.dissent}`] : []),
    ...(e.dueAt ? [`기한: ${kst(e.dueAt)} KST`] : []),
    ...(e.pendingQuestion ? ['', `대기 질문 전문:\n${e.pendingQuestion}`] : []),
    '',
    ...e.options.map((o) => `${o.key.toUpperCase()}) ${o.label} — ${o.consequence}`),
    ...(extra.note ? ['', `📝 메모: ${extra.note}`] : []),
  ];
  if (extra.confirm) {
    const option = e.options.find((o) => o.key === extra.confirm);
    lines.push('', `⚠️ ${extra.confirm.toUpperCase()}) ${option?.label ?? ''} — 되돌릴 수 없습니다. 정말 이것으로 정할까요?`);
  }
  return lines.join('\n');
}

/** LAND-REVIEW-WAIVER-DELEGATION (대표 12-05 15:52) — the v2 card: a decision carrying this ref gets the compact 3-line card
 *  (무엇 · 왜 막힘 · 권고), reason chips on options that declare `reasons`, 🔍 자세히 · ⏸ 나중에 buttons, reminders, a batch digest and
 *  a one-time nonce in every button (rotated on each accepted tap · a replayed callback is refused). Numbers =
 *  graphs/policies/decision-card-ui.yaml. Any decision kind may opt in — nothing here names the review waiver. */
export const CARD_V2_REF = 'card:v2';
/** `pendingQuestion` = «card body» ⊕ this marker ⊕ «detail»: a v2 card shows the body, 🔍 자세히 replies with the detail. */
export const CARD_DETAIL_MARKER = '\n—— 자세히 ——\n';
/** Batch group (`batch:<group>`) and «모두 YES» eligibility (`batch-yes:<group>`: decide the recommended option with its first chip). */
export const CARD_BATCH_REF_PREFIX = 'batch:';
export const CARD_BATCH_YES_REF_PREFIX = 'batch-yes:';
export const DECISION_BATCH_DATA_PREFIX = 'decb:';
/** A question for the person who uses this computer, not for the headquarters: the title, two sentences and the choices. */
export const CARD_PLAIN_REF = 'card:plain';
const isPlain = (e: Pick<DecisionEntry, 'refs'>): boolean => !!e.refs?.includes(CARD_PLAIN_REF);
/** The first line is the one every transport knows the card by. */
const renderPlainCard = (e: DecisionEntry, data: (key: string) => string): CardView => {
  const text = [`🗳 결정 요청 ${e.id}`, e.title, '', e.scqa.s, e.scqa.c].join('\n');
  if (e.status !== 'open') return { text: `${text}\n\n${e.status === 'decided' ? `✅ ${e.options.find(o => o.key === e.choice)?.label ?? ''}` : e.raisedBy.agent === OWNER_QUESTION_CARD_AGENT ? (e.withdrawReason || 'This question is closed and can no longer be answered.') : '↩️'}`, buttons: [] };
  return { text, buttons: [e.options.map(o => ({ label: o.label, data: data(o.key) }))] };
};
export const isCardV2 = (e: Pick<DecisionEntry, 'refs'>): boolean => !!e.refs?.includes(CARD_V2_REF);

export interface DecisionCardUi { snoozeMin: number; reminderEveryMin: number; reminderMax: number; batchMin: number; nonceHex: number }
export const DECISION_CARD_UI_FILE = resolve(import.meta.dir, '../../graphs/policies/decision-card-ui.yaml');
/** Every key required (a missing knob is an error, never a silent default). */
export function parseDecisionCardUi(text: string): DecisionCardUi {
  const p = parseYaml(text) as Record<string, unknown> | null;
  const int = (k: string, min: number, max = Number.MAX_SAFE_INTEGER): number => {
    const v = p?.[k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`decision-card-ui policy: ${k} must be an integer in ${min}..${max}`);
    return v;
  };
  return { snoozeMin: int('snooze_min', 1), reminderEveryMin: int('reminder_every_min', 1), reminderMax: int('reminder_max', 0), batchMin: int('batch_min', 2), nonceHex: int('nonce_hex', 6, 16) };
}
export function loadDecisionCardUi(path = DECISION_CARD_UI_FILE): DecisionCardUi { return parseDecisionCardUi(readFileSync(path, 'utf8')); }

export { appendCardStatus, cardStatusPath, readCardStatus } from './card-status.js';

const cardBody = (e: DecisionEntry): string => (e.pendingQuestion ?? '').split(CARD_DETAIL_MARKER)[0]!.trim();
/** The 🔍 자세히 text: the detail after the marker (or the whole pending question). */
export function cardDetail(e: DecisionEntry): string {
  const q = e.pendingQuestion ?? '';
  const i = q.indexOf(CARD_DETAIL_MARKER);
  return `🔍 ${e.id} «${e.title}»\n\n${(i >= 0 ? q.slice(i + CARD_DETAIL_MARKER.length) : q).trim() || '(자세한 내용 없음)'}`;
}

/** v2: mobile-first — 3-line summary (무엇 · 왜 막힘 · 권고), then the card body (collapsed findings · links), then the options. */
export function renderCompactText(e: DecisionEntry, extra: { note?: string } = {}): string {
  const recommendedKey = 'option' in e.recommendation ? e.recommendation.option : undefined;
  const recommended = e.options.find(o => o.key === recommendedKey);
  const body = cardBody(e);
  return [
    `🗳 ${e.title}${isIrreversible(e) ? ' · ⚠️ 되돌릴 수 없음' : ''}`,
    `무엇: ${e.scqa.s.replace(/\s+/g, ' ')}`,
    `왜 막힘: ${e.scqa.c.replace(/\s+/g, ' ')}`,
    'skipped' in e.recommendation ? `권고: 없음 — ${e.recommendation.reason}` : `권고: ${recommended?.label ?? e.recommendation.option} — ${e.recommendation.why}`,
    ...(e.dueAt ? [`기한: ${kst(e.dueAt)} KST`] : []),
    ...(body ? ['', body] : []),
    ...(extra.note ? ['', `📝 메모: ${extra.note}`] : []),
    '', `${e.id} · 올린 자리 ${e.raisedBy.agent}`,
  ].join('\n');
}

export interface RenderExtra {
  note?: string; confirm?: string;
  /** v2: the one-time nonce appended to every button (`:n<hex>`). */
  nonce?: string;
  /** v2: show the reason chips of this option instead of the choices. */
  reasonsFor?: string;
  /** Status lines appended at the end (any state). */
  status?: readonly string[];
  snoozedUntil?: string;
}

export function renderCard(e: DecisionEntry, extra: RenderExtra = {}): CardView {
  const v2 = isCardV2(e);
  const n = extra.nonce ? `:n${extra.nonce}` : '';
  const d = (tail: string) => `${DECISION_DATA_PREFIX}${e.id}:${tail}${n}`;
  if (isPlain(e)) return renderPlainCard(e, d);
  const status = extra.status?.length ? `\n\n${extra.status.join('\n')}` : '';
  const text = (v2 ? renderCompactText(e, extra.note ? { note: extra.note } : {}) : renderCardText(e, extra)) + status;
  if (e.status === 'decided') {
    const option = e.options.find((o) => o.key === e.choice);
    const base = v2 ? renderCompactText(e) : renderCardText(e);
    return { text: `${base}\n\n✅ 결정됨: ${e.choice?.toUpperCase() ?? '?'}) ${option?.label ?? ''} · ${e.decidedAt ? kst(e.decidedAt) : ''}${e.note ? (option?.reasons || option?.defaultReason ? `\n사유${option.defaultReason === e.note ? '(🤖 AI)' : ''}: ${e.note}` : `\n📝 ${e.note}`) : ''}${status}`, buttons: [] };
  }
  if (e.status === 'withdrawn') return { text: `${v2 ? renderCompactText(e) : renderCardText(e)}\n\n↩️ 철회됨${e.withdrawReason ? `: ${e.withdrawReason}` : ''}${status}`, buttons: [] };
  if (extra.confirm) {
    return { text, buttons: [[
      { label: `✅ 예, ${extra.confirm.toUpperCase()} 로 정한다`, data: d(`${extra.confirm}:ok`) },
      { label: '취소', data: d('-') },
    ]] };
  }
  if (extra.reasonsFor) {
    const option = e.options.find(o => o.key === extra.reasonsFor);
    const chips = (option?.reasons ?? []).map((r, i) => ({ label: r, data: d(`${extra.reasonsFor}:r${i}`) }));
    const rows: CardButton[][] = [];
    for (let i = 0; i < chips.length; i += 2) rows.push(chips.slice(i, i + 2));
    rows.push([{ label: '✍️ 기타 (답장으로 입력)', data: d(`${extra.reasonsFor}:rx`) }, { label: '취소', data: d('-') }]);
    return { text: `${text}\n\n${extra.reasonsFor.toUpperCase()}) ${option?.label ?? ''} — 사유를 고르세요`, buttons: rows };
  }
  const recommendedKey = 'option' in e.recommendation ? e.recommendation.option : undefined;
  const choices = e.options.map((o) => {
    const suffix = o.key === recommendedKey ? ' (권고)' : '';
    const label = Array.from(`${o.key.toUpperCase()}) ${o.label}`).slice(0, 60 - Array.from(suffix).length).join('') + suffix;
    return { label, data: d(o.key) };
  });
  const rows: CardButton[][] = [];
  // v2: an option with a pre-written reason (an AI draft) gets its one-tap button first — the default answer is one tap.
  if (v2) for (const o of e.options) if (o.defaultReason && !isIrreversible(e)) rows.push([{ label: `${o.label.split(' · ')[0]} · 🤖 AI 사유로`, data: d(`${o.key}:rd`) }]);
  for (let i = 0; i < choices.length; i += 2) rows.push(choices.slice(i, i + 2));
  if (v2) rows.push([{ label: '🔍 자세히', data: d('info') }, { label: '⏸ 나중에', data: d('snooze') }]);
  rows.push([{ label: '📝 메모 달기', data: d('memo') }]);
  return { text: extra.snoozedUntil ? `${text}\n\n⏸ 나중에 — ${kst(extra.snoozedUntil)} KST 에 다시 보냅니다` : text, buttons: rows };
}

export type ParsedTap =
  | { id: string; action: 'choose'; key: string; confirmed: boolean; nonce?: string }
  | { id: string; action: 'reason'; key: string; reason: number; nonce?: string }
  | { id: string; action: 'reason-reply'; key: string; nonce?: string }
  | { id: string; action: 'reason-default'; key: string; nonce?: string }
  | { id: string; action: 'memo' | 'cancel' | 'info' | 'snooze' | 'show'; nonce?: string };

export function parseTap(data: string): ParsedTap | null {
  const m = /^dec:(D-\d{8}-\d+):(?:([a-z])(?::(ok|r\d|rx|rd))?|(memo|info|snooze|show|-))(?::n([0-9a-f]{4,16}))?$/.exec(data);
  if (!m) return null;
  const id = m[1]!;
  const nonce = m[5] ? { nonce: m[5] } : {};
  if (m[4]) return { id, action: m[4] === '-' ? 'cancel' : m[4] as 'memo' | 'info' | 'snooze' | 'show', ...nonce };
  const key = m[2]!;
  if (m[3] === 'rx') return { id, action: 'reason-reply', key, ...nonce };
  if (m[3] === 'rd') return { id, action: 'reason-default', key, ...nonce };
  if (m[3]?.startsWith('r')) return { id, action: 'reason', key, reason: Number(m[3].slice(1)), ...nonce };
  return { id, action: 'choose', key, confirmed: m[3] === 'ok', ...nonce };
}

interface CardSlot {
  refs: CardRef[]; closed?: boolean; closePendingRefs?: CardRef[]; remindedAt?: string; note?: string; attempts?: number; noSubscribers?: boolean;
  // ── v2 ──
  nonce?: string; sentAt?: string; stage?: string; pendingReason?: string; snoozeUntil?: string; reminders?: number; lastPingAt?: string; statusSeen?: number;
  /** v2: the nonce rotated but no message took the new buttons — re-rendered on the next tick. */
  resync?: boolean;
}
interface CardState {
  /** First start of this platform's service — decisions raised before it are not pushed (no burst of old items at
   *  deploy); they stay reachable through `/decisions`. */
  since?: string;
  cards: Record<string, CardSlot>;
  deferred?: Record<string, true>;
  testOriginQuestions?: Record<string, true>;
  /** v2 batch digests by group: the decisions listed, the digest's own nonce and where it was sent. */
  batches?: Record<string, { ids: string[]; nonce: string; refs: CardRef[]; done?: boolean; chip?: string; shown?: string[] }>;
}

export interface DecisionCardServiceOptions {
  transport: CardTransport;
  /** Owner user ids for this platform — taps from anyone else are refused and observed. */
  ownerIds: readonly string[];
  ledger?: DecisionLedger;
  pendingQuestions?: typeof readPendingQuestions;
  /** Where this platform keeps which card it sent (one file per platform — the two bots may run in different processes). */
  statePath?: string;
  now?: () => Date;
  /** Optional gate for new-card delivery. Omit to send every eligible open decision. */
  sendFilter?: (entry: DecisionEntry, now: Date) => boolean;
  /** Label recorded in the `push-deferred` observation when `sendFilter` holds a decision back. */
  deferredReason?: (entry: DecisionEntry, now: Date) => string;
  /** Tell the seat that raised it. Default: none (observed only). */
  replyToRaiser?: (entry: DecisionEntry, via: CardPlatform) => Promise<void>;
  /** RELEASE-HUMAN-PROOF-TRUST-ROOT — signs an owner-confirmed critpath approval. Default: the ledger state's signer on
   *  Telegram only (discord · webpush stay unverified); null = never sign. */
  signer?: ((binding: ApprovalProofBinding) => SignOutcome) | null;
  /** v2 card knobs (graphs/policies/decision-card-ui.yaml) · absent / null = snooze · reminders · batch digest off. */
  ui?: DecisionCardUi | null;
  /** v2 nonce source (tests inject a deterministic one). */
  nonce?: () => string;
}

export type TapOutcome =
  | { kind: 'refused'; reason?: string } | { kind: 'ignored' } | { kind: 'unknown' }
  | { kind: 'confirm'; view: CardView; toast: string }
  | { kind: 'decided'; view: CardView; toast: string }
  | { kind: 'cancelled'; view: CardView; toast: string }
  | { kind: 'memo-requested'; toast: string }
  | { kind: 'closed'; view: CardView; toast: string }
  // ── v2 ──
  | { kind: 'reasons'; view: CardView; toast: string }
  | { kind: 'reason-requested'; view: CardView; toast: string; id: string; key: string }
  | { kind: 'info'; view: CardView; toast: string; text: string }
  | { kind: 'snoozed'; view: CardView; toast: string }
  | { kind: 'shown'; view: CardView; toast: string };

/** One per platform bot. `tick()` sends new cards, closes decided ones, sends reminders; `tap()` handles a button. */
export class DecisionCardService {
  private readonly ledger: DecisionLedger;
  private readonly statePath: string;
  private readonly now: () => Date;
  private readonly signer: ((binding: ApprovalProofBinding) => SignOutcome) | null;
  constructor(private readonly opts: DecisionCardServiceOptions) {
    this.ledger = opts.ledger ?? new DecisionLedger();
    this.statePath = opts.statePath ?? join(this.ledger.path, '..', `cards-${opts.transport.platform}.json`);
    this.now = opts.now ?? (() => new Date());
    // The signer state lives next to the ledger it proves (<state>/decisions/decisions.jsonl → <state>/release/signer).
    const stateDir = dirname(dirname(this.ledger.path));
    this.signer = opts.signer !== undefined ? opts.signer
      : opts.transport.platform === 'telegram' ? (binding) => signApprovalProof(binding, { stateDir }) : null;
  }

  /** Every state-changing entry point runs one at a time: a nonce is checked and consumed (saved) before the next tap reads it —
   *  two concurrent callbacks with the same nonce can never both be accepted (the second sees the rotated nonce). */
  private chain: Promise<unknown> = Promise.resolve();
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }
  private load(): CardState {
    try { return JSON.parse(readFileSync(this.statePath, 'utf8')) as CardState; } catch { return { cards: {} }; }
  }
  private save(state: CardState): void {
    mkdirSync(join(this.statePath, '..'), { recursive: true });
    const tmp = `${this.statePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(tmp, this.statePath);
  }

  isOwner(userId: string): boolean { return this.opts.ownerIds.includes(userId); }

  /** Send cards for new open decisions · close cards decided elsewhere · remind two hours before a deadline. */
  tick(): Promise<{ sent: number; closed: number; reminded: number }> { return this.serial(() => this.tickNow()); }
  private async tickNow(): Promise<{ sent: number; closed: number; reminded: number }> {
    const platform = this.opts.transport.platform;
    const state = this.load();
    let sent = 0; let closed = 0; let reminded = 0;
    let all: DecisionEntry[];
    try { all = this.ledger.list({ status: 'all' }); } catch (error) {
      debug.log('decisions.telegram', 'ledger-unreadable', { platform, reason: error instanceof Error ? error.message.slice(0, 80) : 'unknown' }, { level: 'warn' });
      return { sent, closed, reminded };
    }
    // The decision ledger is the durable outbox: replay approvals even after a crash
    // between recording the choice and publishing. Bus source keys make replay safe.
    for (const entry of all) {
      if (entry.status !== 'decided' || entry.choice !== 'a' || !entry.refs?.some(ref => ref.startsWith('crown-digest-v1:'))) continue;
      try {
        const { publishCrownDigest } = await import('../op-context-bus/crown-digest-approval.js');
        const payload = JSON.parse(entry.pendingQuestion!) as { space: string; items: import('../op-context-bus/crown-digest-card.js').CrownDigestItem[] };
        publishCrownDigest(dirname(dirname(this.ledger.path)), entry.id, payload.items, payload.space);
      } catch (error) {
        debug.log('decisions.telegram', 'crown-publish-retry-failed', { id: entry.id, reason: error instanceof Error ? error.message.slice(0, 80) : 'unknown' }, { level: 'warn' });
      }
    }
    let dirty = false;
    if (!state.since) { state.since = this.now().toISOString(); dirty = true; debug.log('decisions.telegram', 'baseline', { platform, since: state.since }); }
    // Same state root as the ledger — the H2 answer writer delivers under the ledger's stateDir, so the questions are read there too.
    const pending = this.opts.pendingQuestions ? this.opts.pendingQuestions() : readPendingQuestions({ root: () => join(this.ledger.path, '..', '..') });
    if (pending.ok) {
      const seen = new Set(all.flatMap(entry => entry.resume ? [entry.resume.questionId] : []));
      for (const record of pending.questions) {
        for (const question of record.questions) {
          const data = { questionId: record.id, runId: record.runId };
          const logSkip = (reason: string): void => debug.log('hitl.card-bridge', 'skipped', { ...data, reason });
          // Path is not provenance: operational goals can live under the OS temporary directory too.
          if (record.testOrigin === true) {
            state.testOriginQuestions ??= {};
            if (!state.testOriginQuestions[record.id]) {
              state.testOriginQuestions[record.id] = true;
              dirty = true;
              debug.log('hitl.card-bridge', 'skipped', { ...data, reason: 'test-origin' });
            }
            continue;
          }
          if (record.expiresAt && record.expiresAt <= this.now().toISOString()) {
            logSkip('expired');
            continue;
          }
          if (question.impact !== 'high' && question.impact !== 'critical') {
            logSkip('impact');
            continue;
          }
          if (record.questions.length !== 1 || question.options.length < 2 || question.options.length > 4) {
            logSkip('options');
            continue;
          }
          if (seen.has(record.id)) {
            debug.log('hitl.card-bridge', 'dedup', { ...data, decisionId: all.find(entry => entry.resume?.questionId === record.id)?.id, reason: 'already-raised' });
            continue;
          }
          try {
            const keys = ['a', 'b', 'c', 'd'];
            const recommended = question.recommendedIndex;
            const entry = this.ledger.raise({
              title: question.question.split(/\r?\n/, 1)[0]!.slice(0, 120),
              category: question.impact === 'critical' ? 'irreversible' : 'scope',
              scqa: { s: Array.from(question.question.split(/\r?\n/, 1)[0]!).slice(0, 200).join(''), c: 'The requesting run is waiting for this choice.' },
              pendingQuestion: question.question,
              options: question.options.map((option, index) => ({ key: keys[index]!, label: option.label, consequence: option.description })),
              recommendation: recommended !== undefined && Number.isInteger(recommended) && recommended >= 0 && recommended < question.options.length
                ? { option: keys[recommended]!, why: '런이 추천' } : { skipped: true, reason: '추천 없음' },
              raisedBy: { agent: 'harness' },
              resume: { questionId: record.id, ...(record.runId === undefined ? {} : { runId: record.runId }) },
              ...(record.expiresAt ? { dueAt: record.expiresAt } : {}),
            });
            seen.add(record.id);
            all.unshift(entry);
            debug.log('hitl.card-bridge', 'raised', { ...data, decisionId: entry.id });
          } catch (error) {
            logSkip(error instanceof Error ? error.name : 'unknown');
          }
        }
      }
    } else debug.log('hitl.card-bridge', 'skipped', { reason: 'pending-unreadable' });
    // IMMUNE-DECISION-CARD-STALE-SWEEP: the bridge copies the question's expiry
    // into dueAt. Ordinary decision deadlines are reminders, not withdrawal authority.
    // A plain question (the desktop browser's «open this site?») ends with its time too: its asker may have quit before taking it back.
    for (const [i, entry] of all.entries()) {
      if (entry.status !== 'open' || !(entry.resume || isPlain(entry)) || !entry.dueAt
        || !(Date.parse(entry.dueAt) <= this.now().getTime())) continue;
      try {
        all[i] = this.ledger.withdraw(entry.id, entry.raisedBy.agent === OWNER_QUESTION_CARD_AGENT ? OWNER_QUESTION_EXPIRED : 'Expired pending question — stale decision card withdrawn.');
        debug.log('hitl.card-bridge', 'stale-card-withdrawn', { platform, decisionId: entry.id, questionId: entry.resume?.questionId ?? null, dueAt: entry.dueAt });
      } catch (error) {
        debug.log('hitl.card-bridge', 'stale-card-sweep-failed', { platform, decisionId: entry.id,
          reason: error instanceof Error ? error.message.slice(0, 80) : 'unknown' }, { level: 'warn' });
        // Another writer may have closed the card after our snapshot. Never repaint
        // that stale snapshot as open; unreadable state retries on the next tick.
        try { all[i] = this.ledger.show(entry.id); } catch { return { sent, closed, reminded }; }
      }
    }
    // CROWN-DECISION-CLI-OOB-CONFIRM — a CLI confirm card past its deadline is withdrawn (its card closes below · a late YES records nothing).
    for (const [i, e] of all.entries()) {
      if (e.status !== 'open' || !isCliConfirmCard(e) || !cliConfirmExpired(e, this.now())) continue;
      try { all[i] = this.ledger.withdraw(e.id, '만료 — CLI 확인 시간이 지났다'); debug.log('decisions.cli-confirm', 'expired', { platform, id: e.id }); }
      catch (error) { debug.log('decisions.cli-confirm', 'expire-failed', { platform, id: e.id, reason: error instanceof Error ? error.message.slice(0, 80) : 'unknown' }, { level: 'warn' }); }
    }
    if (this.resumeCliConfirms(all)) all = this.ledger.list({ status: 'all' });
    const chats = await this.opts.transport.ownerChats().catch(() => [] as string[]);
    if (await this.resendRequested(all, state, chats)) dirty = true;
    for (const e of all) {
      const card = state.cards[e.id];
      if (e.status === 'open' && (!card || (platform === 'webpush' && !card.refs.length && (card.attempts ?? 0) < WEBPUSH_MAX_SEND_ATTEMPTS))
        && e.options.length >= 2 && e.raisedAt !== undefined && e.raisedAt >= state.since) {
        if (this.opts.sendFilter) {
          const now = this.now();
          if (!this.opts.sendFilter(e, now)) {
            if (!state.deferred?.[e.id]) {
              (state.deferred ??= {})[e.id] = true;
              dirty = true;
              debug.log(platform === 'webpush' ? 'decisions.webpush' : 'decisions.telegram', 'push-deferred',
                { ...(platform === 'webpush' ? {} : { platform }), id: e.id, urgency: this.opts.deferredReason?.(e, now) ?? 'filtered' });
            }
            continue;
          }
        }
        if (platform === 'webpush' && !chats.length) {
          if (!card?.noSubscribers) {
            state.cards[e.id] = { ...(card ?? { refs: [] }), noSubscribers: true };
            dirty = true;
            debug.log('decisions.webpush', 'no-subscribers', { id: e.id });
          }
          continue;
        }
        const refs: CardRef[] = [];
        const nonce = isCardV2(e) || e.refs?.includes(CROWN_SIGN_PRIVATE_REF) ? this.newNonce() : undefined;
        for (const chat of chats) {
          const ref = await this.opts.transport.send(chat, renderCard(e, nonce ? { nonce } : {})).catch(() => null);
          if (ref) refs.push(ref);
        }
        if (platform === 'webpush') {
          state.cards[e.id] = { ...(card ?? { refs: [] }), refs, attempts: (card?.attempts ?? 0) + 1, ...(nonce ? { nonce } : {}) };
          dirty = true;
        } else if (refs.length) state.cards[e.id] = { refs, ...(nonce ? { nonce, sentAt: this.now().toISOString() } : {}) };
        if (refs.length) sent++;
        debug.log('decisions.telegram', 'card-sent', { platform, id: e.id, category: e.category, chats: chats.length, delivered: refs.length });
        continue;
      }
      if (card && !card.closed && e.status !== 'open') {
        const view = this.viewOf(e, card);
        const failed: CardRef[] = [];
        for (const ref of card.closePendingRefs ?? card.refs) await this.opts.transport.edit(ref, view).catch(() => { failed.push(ref); });
        card.closePendingRefs = failed; dirty = true;
        if (failed.length) continue;
        card.closed = true; closed++;
        card.statusSeen = this.statusOf(e.id).length;
        debug.log('decisions.telegram', 'card-closed', { platform, id: e.id, status: e.status });
        continue;
      }
      if (e.status === 'open' && card && e.dueAt && !isPlain(e) && !card.remindedAt && this.now().getTime() >= Date.parse(e.dueAt) - REMIND_BEFORE_MS) {
        for (const chat of chats) await this.opts.transport.notify(chat, `⏰ 기한 2시간 전 — ${e.id} «${e.title}» (기한 ${kst(e.dueAt)}) · 카드에서 정하거나 /decisions`).catch(() => undefined);
        card.remindedAt = this.now().toISOString(); reminded++;
        debug.log('decisions.telegram', 'reminded', { platform, id: e.id });
      }
    }
    if (await this.tickV2(all, state, chats)) dirty = true;
    if (dirty || sent || closed || reminded) this.save(state);
    return { sent, closed, reminded };
  }

  private newNonce(): string {
    if (this.opts.nonce) return this.opts.nonce();
    return randomBytes(8).toString('hex').slice(0, this.opts.ui?.nonceHex ?? 8);
  }
  private statusOf(id: string): string[] { return readCardStatus(dirname(dirname(this.ledger.path))).get(id) ?? []; }
  private viewOf(e: DecisionEntry, card: CardSlot | undefined, extra: RenderExtra = {}): CardView {
    return renderCard(e, { ...(card?.note ? { note: card.note } : {}), ...(card?.nonce ? { nonce: card.nonce } : {}), ...(card?.snoozeUntil ? { snoozedUntil: card.snoozeUntil } : {}), status: this.statusOf(e.id), ...extra });
  }
  /** v2: rotate the nonce of a card and re-render every message of it (old buttons stop working). */
  private async rotate(e: DecisionEntry, card: CardSlot, extra: RenderExtra = {}): Promise<CardView> {
    // The accepted nonce is consumed whatever the edits do (a replay is refused even when Telegram failed) · a card no message
    // took the new buttons for is re-rendered on the next tick (`resync`).
    card.nonce = this.newNonce();
    const view = this.viewOf(e, card, extra);
    let edited = 0;
    for (const ref of card.refs) { try { await this.opts.transport.edit(ref, view); edited++; } catch { /* counted below */ } }
    if (card.refs.length && !edited) card.resync = true; else delete card.resync;
    return view;
  }

  /** A button tap. Never throws. `ctx.chatId` = the chat the tap came from (a crown-sign card needs the owner's private chat). */
  tap(userId: string, data: string, ctx: { chatId?: string } = {}): Promise<TapOutcome> { return this.serial(() => this.tapNow(userId, data, ctx)); }
  private async tapNow(userId: string, data: string, ctx: { chatId?: string }): Promise<TapOutcome> {
    const platform = this.opts.transport.platform;
    const parsed = parseTap(data);
    if (!parsed) return { kind: 'ignored' };
    if (!this.isOwner(userId)) {
      debug.log('decisions.telegram', 'tap-refused', { platform, id: parsed.id }, { level: 'warn' });
      return { kind: 'refused' };
    }
    let entry: DecisionEntry;
    try { entry = this.ledger.show(parsed.id); } catch { return { kind: 'unknown' }; }
    if (entry.refs?.includes(CROWN_SIGN_PRIVATE_REF) && ctx.chatId !== userId) {
      debug.log('decisions.telegram', 'tap-refused', { platform, id: parsed.id, reason: 'crown-sign-not-private-chat' }, { level: 'warn' });
      return { kind: 'refused', reason: 'private-chat-only' };
    }
    const state = this.load();
    const card = state.cards[entry.id];
    if (entry.status !== 'open') return { kind: 'closed', view: this.viewOf(entry, card), toast: '이미 정해진 결정입니다' };
    // v2 replay guard: a card that carries a nonce takes only taps with that exact nonce (every accepted tap rotates it). A crown-sign
    // card must have been sent with a nonce by this service at all.
    // `show` only sends the card again (no decision) — the digest's buttons keep working after the card's nonce rotated.
    if (parsed.action !== 'show' && (card?.nonce || entry.refs?.includes(CROWN_SIGN_PRIVATE_REF))) {
      if (!card?.nonce || parsed.nonce !== card.nonce) {
        debug.log('decisions.telegram', 'tap-refused', { platform, id: entry.id, reason: 'stale-nonce' }, { level: 'warn' });
        return { kind: 'refused', reason: 'stale' };
      }
    }
    // Every accepted tap of a nonce'd card consumes its nonce (read-only buttons too) — the same callback twice is a replay.
    const consume = async (): Promise<CardView> => { if (card?.nonce) { const v = await this.rotate(entry, card); this.save(state); return v; } return this.viewOf(entry, card); };
    if (parsed.action === 'memo') {
      debug.log('decisions.telegram', 'memo-requested', { platform, id: entry.id });
      await consume();
      return { kind: 'memo-requested', toast: '메모를 보내 주세요 — 다음 메시지가 메모가 됩니다' };
    }
    if (parsed.action === 'info') return { kind: 'info', view: await consume(), toast: '자세한 내용을 보냅니다', text: cardDetail(entry) };
    if (parsed.action === 'cancel') {
      if (card) { delete card.stage; delete card.pendingReason; }
      const view = card?.nonce ? await this.rotate(entry, card) : this.viewOf(entry, card);
      if (card) this.save(state);
      return { kind: 'cancelled', view, toast: '취소했습니다' };
    }
    if (parsed.action === 'snooze') {
      if (!card || !this.opts.ui) return { kind: 'cancelled', view: this.viewOf(entry, card), toast: '나중에 설정이 없습니다' };
      card.snoozeUntil = new Date(this.now().getTime() + this.opts.ui.snoozeMin * 60_000).toISOString();
      const view = await this.rotate(entry, card);
      this.save(state);
      debug.log('decisions.telegram', 'snoozed', { platform, id: entry.id, until: card.snoozeUntil });
      return { kind: 'snoozed', view, toast: `⏸ ${kst(card.snoozeUntil)} 에 다시 보냅니다` };
    }
    if (parsed.action === 'show') {
      // A digest button: valid once, with the digest's own nonce, while the digest lists this decision (a replay is refused).
      const digest = Object.values(state.batches ?? {}).find(b => !!parsed.nonce && b.nonce === parsed.nonce && b.ids.includes(entry.id));
      if (!digest || digest.shown?.includes(entry.id)) return { kind: 'refused', reason: 'stale' };
      (digest.shown ??= []).push(entry.id);
      const chats = await this.opts.transport.ownerChats().catch(() => [] as string[]);
      const slot: CardSlot = card ?? { refs: [] };
      if (!slot.nonce && (isCardV2(entry) || entry.refs?.includes(CROWN_SIGN_PRIVATE_REF))) slot.nonce = this.newNonce();
      for (const chat of chats) { const ref = await this.opts.transport.send(chat, this.viewOf(entry, slot)).catch(() => null); if (ref) slot.refs.push(ref); }
      state.cards[entry.id] = slot;
      this.save(state);
      return { kind: 'shown', view: this.viewOf(entry, slot), toast: '카드를 다시 보냈습니다' };
    }
    if (!('key' in parsed)) return { kind: 'ignored' };
    if (!entry.options.some((o) => o.key === parsed.key)) return { kind: 'unknown' };
    const option = entry.options.find(o => o.key === parsed.key)!;
    if (parsed.action === 'reason-default') {
      // One tap: the option's pre-written reason (the AI draft) is the note · never for an irreversible decision.
      if (!option.defaultReason || !isCardV2(entry) || isIrreversible(entry)) return { kind: 'refused', reason: 'stale' };
      return this.record(entry, parsed.key, userId, option.defaultReason, true, state);
    }
    if (parsed.action === 'reason' || parsed.action === 'reason-reply') {
      // A chip counts only right after its option's chip view (card.stage) — never as a first tap.
      // An irreversible decision never takes the chip shortcut (its own two-step confirm stays the only path to a proof).
      if (!card || card.stage !== parsed.key || !option.reasons?.length || isIrreversible(entry)) return { kind: 'refused', reason: 'stale' };
      if (parsed.action === 'reason-reply') {
        if (ctx.chatId === undefined || ctx.chatId !== userId) return { kind: 'refused', reason: 'private-chat-only' };
        card.pendingReason = parsed.key;
        const view = await this.rotate(entry, card, { reasonsFor: parsed.key });
        this.save(state);
        return { kind: 'reason-requested', view, toast: '사유를 한 줄로 보내 주세요', id: entry.id, key: parsed.key };
      }
      const chip = option.reasons[parsed.reason];
      if (!chip) return { kind: 'unknown' };
      return this.record(entry, parsed.key, userId, chip, true, state);
    }
    if (option.reasons?.length && isCardV2(entry) && card && !isIrreversible(entry)) {
      card.stage = parsed.key;
      delete card.pendingReason; // a typed reason pending for another option never carries over
      const view = await this.rotate(entry, card, { reasonsFor: parsed.key });
      this.save(state);
      debug.log('decisions.telegram', 'reasons-asked', { platform, id: entry.id, key: parsed.key });
      return { kind: 'reasons', view, toast: '사유를 고르세요' };
    }
    if (isIrreversible(entry) && !parsed.confirmed) {
      debug.log('decisions.telegram', 'confirm-asked', { platform, id: entry.id, key: parsed.key });
      return { kind: 'confirm', view: this.viewOf(entry, card, { confirm: parsed.key }), toast: '되돌릴 수 없는 결정 — 한 번 더 확인해 주세요' };
    }
    return this.record(entry, parsed.key, userId, card?.note, parsed.confirmed, state);
  }

  /** v2: the typed reason after «기타 (답장으로 입력)» — decides the option the owner chose with that text as the note. */
  reasonReply(userId: string, id: string, text: string): Promise<TapOutcome> { return this.serial(() => this.reasonReplyNow(userId, id, text)); }
  private async reasonReplyNow(userId: string, id: string, text: string): Promise<TapOutcome> {
    if (!this.isOwner(userId)) return { kind: 'refused' };
    let entry: DecisionEntry;
    try { entry = this.ledger.show(id); } catch { return { kind: 'unknown' }; }
    const state = this.load();
    const card = state.cards[id];
    if (entry.status !== 'open') return { kind: 'closed', view: this.viewOf(entry, card), toast: '이미 정해진 결정입니다' };
    const key = card?.pendingReason;
    const clean = text.replace(/\s+/g, ' ').trim().slice(0, 300);
    // The pending reason must still be for the option on screen (card.stage).
    if (!key || key !== card?.stage || !clean || isIrreversible(entry)) return { kind: 'refused', reason: 'no-pending-reason' };
    return this.record(entry, key, userId, clean, true, state);
  }

  /** v2 «모두 YES»: every listed decision of the digest still open and tagged `batch-yes:<group>` → its recommended option with that
   *  option's first reason chip. A decision without the tag (a security item, an unclassified finding) is never touched. */
  batchTap(userId: string, data: string, ctx: { chatId?: string } = {}): Promise<TapOutcome> { return this.serial(() => this.batchTapNow(userId, data, ctx)); }
  private async batchTapNow(userId: string, data: string, ctx: { chatId?: string }): Promise<TapOutcome> {
    const m = /^decb:([a-z0-9-]{1,32}):n([0-9a-f]{4,16})$/.exec(data);
    if (!m) return { kind: 'ignored' };
    if (!this.isOwner(userId)) return { kind: 'refused' };
    const state = this.load();
    const batch = state.batches?.[m[1]!];
    if (!batch || batch.done || batch.nonce !== m[2]) return { kind: 'refused', reason: 'stale' };
    const shown = batch.chip;
    // Authorize every target before recording any: a refusal never leaves earlier items decided.
    for (const id of batch.ids) {
      try { const e = this.ledger.show(id); if (e.status === 'open' && e.refs?.includes(CROWN_SIGN_PRIVATE_REF) && ctx.chatId !== userId) return { kind: 'refused', reason: 'private-chat-only' }; } catch { /* gone */ }
    }
    let n = 0;
    for (const id of batch.ids) {
      let e: DecisionEntry;
      try { e = this.ledger.show(id); } catch { continue; }
      // An irreversible decision is never batch-decided (its two-step confirm stays the only path to a proof).
      if (e.status !== 'open' || isIrreversible(e) || !e.refs?.includes(`${CARD_BATCH_YES_REF_PREFIX}${m[1]}`) || !('option' in e.recommendation)) continue;
      if (e.refs.includes(CROWN_SIGN_PRIVATE_REF) && ctx.chatId !== userId) return { kind: 'refused', reason: 'private-chat-only' };
      const key = e.recommendation.option;
      const chip = e.options.find(o => o.key === key)?.reasons?.[0];
      if (!chip || chip !== shown) continue; // never a reason the digest did not show
      const out = await this.record(e, key, userId, chip ?? state.cards[id]?.note, true, this.load());
      if (out.kind === 'decided') n++;
    }
    const fresh = this.load();
    const b = fresh.batches![m[1]!]!;
    b.done = true;
    const view: CardView = { text: `✅ 모두 YES — ${n}건 결정 · ${kst(this.now().toISOString())} KST`, buttons: [] };
    for (const ref of b.refs) await this.opts.transport.edit(ref, view).catch(() => undefined);
    this.save(fresh);
    debug.log('decisions.telegram', 'batch-decided', { platform: this.opts.transport.platform, group: m[1], decided: n, listed: batch.ids.length });
    return { kind: 'decided', view, toast: `${n}건 결정했습니다` };
  }

  /** One record path for every surface (tap · chip · typed reason · batch). */
  private async record(entry: DecisionEntry, key: string, userId: string, note: string | undefined, confirmed: boolean, state: CardState): Promise<TapOutcome> {
    const platform = this.opts.transport.platform;
    const card = state.cards[entry.id];
    // A CLI confirm card is signed only on Telegram (the owner's private chat · via cli+telegram) — never another platform.
    if (isCliConfirmCard(entry) && platform !== 'telegram') {
      debug.log('decisions.cli-confirm', 'tap-refused', { platform, id: entry.id, reason: 'telegram-only' }, { level: 'warn' });
      return { kind: 'refused', reason: 'private-chat-only' };
    }
    let decided: DecisionEntry;
    let answerDelivery: ReturnType<DecisionLedger['decideWithDelivery']>['delivery'] = null;
    // RELEASE-HUMAN-PROOF-TRUST-ROOT ③-3: owner ✓ (above) · open ✓ · irreversible two-step confirmed · critpath ref ⊕ approve.
    let proof: HumanProof | undefined;
    const ref = proofWanted(entry, key);
    if (ref && this.signer) {
      if (!isIrreversible(entry) || !confirmed || !entry.raisedAt) {
        debug.log('release.proof', 'sign-skipped', { platform, card: entry.id, reason: !entry.raisedAt ? 'no-raised-at' : 'not-confirmed' }, { level: 'warn' });
      } else {
        const signed = this.signer({ ref, cardId: entry.id, raisedAt: entry.raisedAt, choice: key, via: platform, platformUserId: userId });
        if (signed.ok) proof = signed.proof;
      }
    }
    const memo = card?.note && note !== card.note ? `${note ?? ''}${note ? ' · ' : ''}메모: ${card.note}` : note;
    if (isCliConfirmCard(entry) && cliConfirmExpired(entry, this.now())) {
      // A YES after the deadline never records (the tick withdraws the card; done here too so the owner sees it closed now).
      debug.log('decisions.cli-confirm', 'tap-expired', { platform, id: entry.id }, { level: 'warn' });
      let closedEntry = entry;
      try { closedEntry = this.ledger.withdraw(entry.id, '만료 — CLI 확인 시간이 지났다'); } catch { /* the tick retries */ }
      const view = this.viewOf(closedEntry, card);
      if (card && closedEntry.status !== 'open') {
        const failed: CardRef[] = [];
        for (const r of card.closePendingRefs ?? card.refs) await this.opts.transport.edit(r, view).catch(() => { failed.push(r); });
        card.closePendingRefs = failed;
        card.closed = failed.length === 0;
        this.save(state);
      }
      return { kind: 'closed', view, toast: '만료된 확인 카드입니다 — 터미널에서 다시 시작해 주세요' };
    }
    try {
      // Same ledger method the CLI `decide` uses — one record path.
      const recorded = this.ledger.decideWithDelivery(entry.id, key, { kind: 'human', via: platform, platformUserId: userId }, memo, undefined, proof);
      decided = recorded.entry;
      answerDelivery = recorded.delivery;
    } catch (error) {
      debug.log('decisions.telegram', 'decide-failed', { platform, id: entry.id, reason: error instanceof Error ? error.message.slice(0, 80) : 'unknown' }, { level: 'warn' });
      try {
        let now = this.ledger.show(entry.id);
        if (now.status === 'open' && now.raisedBy.agent === OWNER_QUESTION_CARD_AGENT && (!now.dueAt || !Number.isFinite(Date.parse(now.dueAt)) || Date.parse(now.dueAt) <= this.now().getTime())) {
          try { now = this.ledger.withdraw(now.id, OWNER_QUESTION_EXPIRED); } catch { now = this.ledger.show(now.id); }
        }
        if (now.status !== 'open') {
          const view = this.viewOf(now, card);
          if (card) {
            const failed: CardRef[] = [];
            for (const r of card.closePendingRefs ?? card.refs) await this.opts.transport.edit(r, view).catch(() => { failed.push(r); });
            card.closePendingRefs = failed; card.closed = failed.length === 0; this.save(state);
          }
          return { kind: 'closed', view, toast: now.withdrawReason === OWNER_QUESTION_EXPIRED ? OWNER_QUESTION_EXPIRED : '이미 정해진 결정입니다' };
        }
      } catch { /* fall through */ }
      return { kind: 'unknown' };
    }
    // Only a persisted, cryptographically verified exact crown draft may reach the bus.
    // A failure is surfaced to the owner; never fall back to an unsigned publication.
    let crownPublishFailed = false;
    if (ref?.startsWith('crown-digest-v1:') && decided.choice === 'a') {
      try {
        const { publishCrownDigest } = await import('../op-context-bus/crown-digest-approval.js');
        const payload = JSON.parse(decided.pendingQuestion!) as { space: string; items: import('../op-context-bus/crown-digest-card.js').CrownDigestItem[] };
        publishCrownDigest(dirname(dirname(this.ledger.path)), decided.id, payload.items, payload.space);
      } catch (error) {
        crownPublishFailed = true;
        debug.log('decisions.telegram', 'crown-publish-failed', { id: decided.id, reason: error instanceof Error ? error.message.slice(0, 80) : 'unknown' }, { level: 'warn' });
      }
    }
    // CROWN-DECISION-CLI-OOB-CONFIRM — the owner's YES on a CLI confirm card records the listed decisions (via cli+telegram).
    let cliApplied: CliConfirmApply | null = null;
    if (isCliConfirmCard(decided)) cliApplied = this.applyCli(decided, userId);
    const view = this.viewOf(decided, card);
    if (card) {
      for (const r of card.refs) await this.opts.transport.edit(r, view).catch(() => undefined);
      card.closed = true;
      delete card.stage; delete card.pendingReason;
      this.save(state);
    }
    debug.log('decisions.telegram', 'decided', { platform, id: decided.id, choice: decided.choice, category: decided.category, noted: Boolean(decided.note) });
    await this.opts.replyToRaiser?.(decided, platform).catch((error: unknown) => {
      debug.log('decisions.telegram', 'reply-failed', { platform, id: decided.id, reason: error instanceof Error ? error.message.slice(0, 80) : 'unknown' }, { level: 'warn' });
    });
    if (cliApplied) {
      const ok = cliApplied.results.filter(r => r.ok).length;
      return { kind: 'decided', view, toast: cliApplied.reason ? `기록하지 않았습니다 — ${cliApplied.reason}` : `CLI 결정 ${ok}/${cliApplied.results.length}건 기록했습니다` };
    }
    return { kind: 'decided', view, toast: crownPublishFailed
      ? `결정은 기록됐지만 CEO 소화 게시 실패 — ${decided.id} 확인 필요`
      : answerDelivery && !answerDelivery.ok
      ? `결정은 기록됐지만 런 답 전달 실패 — decisions retry-answer ${decided.id}`
      : `결정했습니다: ${decided.choice?.toUpperCase()}${note && entry.options.find(o => o.key === key)?.reasons ? ` · 사유: ${note}` : ''}${ref && this.signer ? (proof ? ` · 발행 승인 서명 ✓ ${proof.keyId}` : ' · 서명 증명 없음 — 발행은 OP 위임') : ''}` };
  }

  /** v2 tick extras: status lines → edit · snooze expiry → send again · capped reminders · one batch digest per group. */
  private async tickV2(all: DecisionEntry[], state: CardState, chats: string[]): Promise<boolean> {
    const platform = this.opts.transport.platform;
    const status = readCardStatus(dirname(dirname(this.ledger.path)));
    const now = this.now();
    let dirty = false;
    for (const e of all) {
      const card = state.cards[e.id];
      if (!card || !card.refs.length) continue;
      const lines = status.get(e.id) ?? [];
      if (lines.length > (card.statusSeen ?? 0) || card.resync) {
        const view = this.viewOf(e, card);
        let edited = 0;
        for (const ref of card.refs) { try { await this.opts.transport.edit(ref, view); edited++; } catch { /* retried next tick */ } }
        if (edited) { card.statusSeen = lines.length; delete card.resync; dirty = true; }
        debug.log('decisions.telegram', 'card-status', { platform, id: e.id, lines: lines.length });
      }
      if (e.status !== 'open' || !isCardV2(e)) continue;
      if (card.snoozeUntil && now.getTime() >= Date.parse(card.snoozeUntil)) {
        // The new nonce and the end of the snooze are committed only when a message went out (else the old card stays valid · retried next tick).
        const fresh = this.newNonce();
        const view = this.viewOf(e, { ...card, nonce: fresh, snoozeUntil: undefined });
        const refs: CardRef[] = [];
        for (const chat of chats) { const ref = await this.opts.transport.send(chat, view).catch(() => null); if (ref) refs.push(ref); }
        if (!refs.length) { debug.log('decisions.telegram', 'snooze-resend-failed', { platform, id: e.id }, { level: 'warn' }); continue; }
        for (const ref of card.refs) await this.opts.transport.edit(ref, view).catch(() => undefined);
        delete card.snoozeUntil; card.nonce = fresh; card.refs.push(...refs);
        card.lastPingAt = now.toISOString(); dirty = true;
        debug.log('decisions.telegram', 'snooze-resent', { platform, id: e.id });
        continue;
      }
      const ui = this.opts.ui;
      const last = Date.parse(card.lastPingAt ?? card.sentAt ?? '');
      if (ui && !card.snoozeUntil && (card.reminders ?? 0) < ui.reminderMax && Number.isFinite(last) && now.getTime() - last >= ui.reminderEveryMin * 60_000) {
        for (const chat of chats) await this.opts.transport.notify(chat, `⏰ 미답 결정 — ${e.id} «${e.title}» · 카드에서 정하거나 /decisions (${(card.reminders ?? 0) + 1}/${ui.reminderMax})`).catch(() => undefined);
        card.reminders = (card.reminders ?? 0) + 1; card.lastPingAt = now.toISOString(); dirty = true;
        debug.log('decisions.telegram', 'reminded', { platform, id: e.id, n: card.reminders });
      }
    }
    const ui = this.opts.ui;
    if (!ui) return dirty;
    const groups = new Map<string, DecisionEntry[]>();
    for (const e of all) {
      const card = state.cards[e.id];
      if (e.status !== 'open' || !isCardV2(e) || !card?.refs.length || card.snoozeUntil) continue;
      for (const r of e.refs ?? []) if (r.startsWith(CARD_BATCH_REF_PREFIX)) { const g = r.slice(CARD_BATCH_REF_PREFIX.length); groups.set(g, [...(groups.get(g) ?? []), e]); }
    }
    for (const [g, list] of groups) {
      if (list.length < ui.batchMin || !/^[a-z0-9-]{1,32}$/.test(g)) continue;
      const ids = list.map(e => e.id).sort();
      const prev = state.batches?.[g];
      // One digest per set of waiting decisions — done or not, the same set is never sent again (a new set = a new digest).
      if (prev && prev.ids.join(',') === ids.join(',')) continue;
      const nonce = this.newNonce();
      const firstChip = (e: DecisionEntry) => e.options.find(o => 'option' in e.recommendation && o.key === e.recommendation.option)?.reasons?.[0];
      const tagged = list.filter(e => e.refs?.includes(`${CARD_BATCH_YES_REF_PREFIX}${g}`) && 'option' in e.recommendation && !isIrreversible(e));
      const chip = tagged.map(firstChip).find(Boolean);
      // «모두 YES (chip)» signs only the items whose own reason is that very chip (the owner sees every reason it records).
      const eligible = chip ? tagged.filter(e => firstChip(e) === chip) : [];
      const rows: CardButton[][] = list.map(e => [{ label: Array.from(e.title).slice(0, 56).join(''), data: `${DECISION_DATA_PREFIX}${e.id}:show:n${nonce}` }]);
      if (eligible.length) rows.push([{ label: `✅ 모두 YES${chip ? ` (${chip})` : ''} · ${eligible.length}건`, data: `${DECISION_BATCH_DATA_PREFIX}${g}:n${nonce}` }]);
      const text = [`🗂 대기 결정 ${list.length}건 (${g})`, ...list.map(e => `- ${e.title}${eligible.includes(e) ? '' : ' · 개별 결정'}`),
        ...(eligible.length ? ['', `«모두 YES» 는 ${eligible.length}건(보안 아님 · 과한 지적으로 분류된 것)만 정합니다`] : [])].join('\n');
      const refs: CardRef[] = [];
      for (const chat of chats) { const ref = await this.opts.transport.send(chat, { text, buttons: rows }).catch(() => null); if (ref) refs.push(ref); }
      // Nothing went out → nothing recorded (the next tick tries again).
      if (!refs.length) { debug.log('decisions.telegram', 'batch-digest-failed', { platform, group: g }, { level: 'warn' }); continue; }
      (state.batches ??= {})[g] = { ids, nonce, refs, ...(chip ? { chip } : {}) };
      dirty = true;
      debug.log('decisions.telegram', 'batch-digest', { platform, group: g, listed: ids.length, eligible: eligible.length });
    }
    return dirty;
  }

  /** Store a memo typed after «메모 달기»; the card shows it and the eventual decision carries it. */
  setNote(userId: string, id: string, note: string): Promise<CardView | null> { return this.serial(() => this.setNoteNow(userId, id, note)); }
  private async setNoteNow(userId: string, id: string, note: string): Promise<CardView | null> {
    if (!this.isOwner(userId)) return null;
    let entry: DecisionEntry;
    try { entry = this.ledger.show(id); } catch { return null; }
    const clean = note.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!clean || entry.status !== 'open') return null;
    const state = this.load();
    const card = state.cards[id] ?? { refs: [] };
    card.note = clean;
    state.cards[id] = card;
    this.save(state);
    const view = this.viewOf(entry, card);
    for (const ref of card.refs) await this.opts.transport.edit(ref, view).catch(() => undefined);
    debug.log('decisions.telegram', 'memo-set', { platform: this.opts.transport.platform, id, chars: clean.length });
    return view;
  }

  /** Apply a decided confirm card once and leave the completion marker (the waiting CLI reads it). NO = marker only. */
  private applyCli(confirm: DecisionEntry, userId: string): CliConfirmApply {
    const result: CliConfirmApply = confirm.choice === 'a' ? applyCliConfirm(this.ledger, confirm, userId) : { ok: false, reason: 'NO', results: [] };
    // Detail lines FIRST, the completion marker LAST — a CLI that sees the marker has already seen every failure line.
    try {
      const root = dirname(dirname(this.ledger.path));
      for (const r of result.results) if (!r.ok || r.warn) appendCardStatus(root, confirm.id, `✗ ${r.id} ${r.choice.toUpperCase()} · ${r.ok ? `기록됨 · ${r.warn}` : r.reason}`, this.now());
      appendCardStatus(root, confirm.id, cliConfirmAppliedLine(result), this.now());
    } catch (error) { debug.log('decisions.cli-confirm', 'marker-failed', { id: confirm.id, reason: error instanceof Error ? error.message.slice(0, 80) : 'unknown' }, { level: 'warn' }); }
    return result;
  }
  /** A confirm card decided (owner YES/NO on Telegram) but never marked applied — the bot stopped mid-apply: finish it now. */
  private resumeCliConfirms(all: DecisionEntry[]): boolean {
    if (this.opts.transport.platform !== 'telegram') return false;
    const status = readCardStatus(dirname(dirname(this.ledger.path)));
    let any = false;
    for (const e of all) {
      if (e.status !== 'decided' || !isCliConfirmCard(e) || e.decidedBy?.kind !== 'human' || e.decidedBy.via !== 'telegram' || !e.decidedBy.platformUserId) continue;
      if ((status.get(e.id) ?? []).some(l => l.startsWith(CLI_CONFIRM_APPLIED_PREFIX))) continue;
      debug.log('decisions.cli-confirm', 'resumed', { id: e.id });
      this.applyCli(e, e.decidedBy.platformUserId);
      any = true;
    }
    return any;
  }

  /** CROWN-DECISION-CLI-OOB-CONFIRM — `decisions resend <id…>` asks (a request file next to the card state) for open cards to be sent
   *  again: a fresh nonce (the old buttons stop working), the new message added to the card's refs. Consumed once by this platform. */
  private async resendRequested(all: DecisionEntry[], state: CardState, chats: string[]): Promise<boolean> {
    const platform = this.opts.transport.platform;
    const path = resendRequestPath(dirname(this.statePath), platform);
    const ids = takeResendRequests(path);
    if (!ids.length) return false;
    let dirty = false;
    for (const id of ids) {
      const e = all.find(x => x.id === id);
      if (!e || e.status !== 'open' || e.options.length < 2) { debug.log('decisions.telegram', 'resend-skipped', { platform, id, reason: e ? e.status : 'unknown' }); continue; }
      const card: CardSlot = state.cards[id] ?? { refs: [] };
      // Always a fresh nonce — also for a plain card (its old buttons carried none and must stop working too).
      const fresh = this.newNonce();
      const view = this.viewOf(e, { ...card, nonce: fresh, snoozeUntil: undefined });
      const refs: CardRef[] = [];
      for (const chat of chats) { const ref = await this.opts.transport.send(chat, view).catch(() => null); if (ref) refs.push(ref); }
      if (!refs.length) {
        // Not lost: back in the request for the next tick (observed each time).
        requestResend(dirname(this.statePath), platform, [id]);
        debug.log('decisions.telegram', 'resend-failed', { platform, id, requeued: true }, { level: 'warn' });
        continue;
      }
      // Older messages of this card get the new buttons too (or lose them when the edit fails — their nonce is stale either way).
      for (const ref of card.refs) await this.opts.transport.edit(ref, view).catch(() => undefined);
      card.refs.push(...refs);
      card.nonce = fresh; card.sentAt ??= this.now().toISOString();
      delete card.snoozeUntil; delete card.closed;
      card.lastPingAt = this.now().toISOString();
      state.cards[id] = card; dirty = true;
      debug.log('decisions.telegram', 'resent', { platform, id, messages: refs.map(r => r.message) });
    }
    return dirty;
  }

  /** `/decisions` — open decisions as one list; each card is sent again so the buttons are at hand. */
  listOpen(chat: string): Promise<string> { return this.serial(() => this.listOpenNow(chat)); }
  private async listOpenNow(chat: string): Promise<string> {
    let open: DecisionEntry[];
    try { open = this.ledger.list({ status: 'open' }).filter((e) => e.options.length >= 2); } catch { return '결정 원장을 읽지 못했습니다.'; }
    if (!open.length) return '열린 결정이 없습니다.';
    const state = this.load();
    for (const e of open) {
      const card: CardSlot = state.cards[e.id] ?? { refs: [] };
      // A card that needs a nonce (v2 · crown-sign) gets one here too (a decision raised before the service started, a failed first send).
      const needs = (isCardV2(e) || e.refs?.includes(CROWN_SIGN_PRIVATE_REF)) && !card.nonce;
      const fresh = needs ? this.newNonce() : card.nonce;
      const ref = await this.opts.transport.send(chat, this.viewOf(e, { ...card, ...(fresh ? { nonce: fresh } : {}) })).catch(() => null);
      if (ref) { card.refs.push(ref); if (fresh) card.nonce = fresh; if (needs && !card.sentAt) card.sentAt = this.now().toISOString(); state.cards[e.id] = card; }
    }
    this.save(state);
    debug.log('decisions.telegram', 'listed', { platform: this.opts.transport.platform, open: open.length });
    return `열린 결정 ${open.length}건 — ${open.map((e) => `${e.id}${e.dueAt ? `(기한 ${kst(e.dueAt)})` : ''}`).join(' · ')}`;
  }
}

/** Reply line for the seat that raised it. Posted to the coordination PR when `decisions.replyGhPr` = "owner/repo#N". */
export function raiserReplyText(e: DecisionEntry, via: CardPlatform): string {
  const option = e.options.find((o) => o.key === e.choice);
  const at = e.decidedAt ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Seoul', dateStyle: 'short', timeStyle: 'short' }).format(new Date(e.decidedAt)) : '';
  return `**[대표]** ${at} KST → ${e.raisedBy.agent} · 결정 ${e.id} «${e.title}» = ${e.choice?.toUpperCase()}) ${option?.label ?? ''}${e.note ? ` · 메모: ${e.note}` : ''} (${via === 'telegram' ? '텔레그램' : via === 'slack' ? '슬랙' : '디스코드'})`;
}

export function ghPrReplier(target: string, run: (args: string[], stdin: string) => Promise<number> = runGh): (e: DecisionEntry, via: CardPlatform) => Promise<void> {
  const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(target.trim());
  return async (e, via) => {
    if (!m) throw new Error('decisions.replyGhPr must be owner/repo#N');
    const code = await run(['pr', 'comment', m[2]!, '--repo', m[1]!, '--body-file', '-'], raiserReplyText(e, via));
    debug.log('decisions.telegram', 'replied', { id: e.id, via, target: 'gh-pr', ok: code === 0 });
    if (code !== 0) throw new Error(`gh exit ${code}`);
  };
}

/** Post as the automation App (not the machine's personal gh login — that would make 대표 a participant and mail them),
 *  with proxy variables removed (they break gh on the ops host). TC review #22660. */
export async function runGh(args: string[], stdin: string): Promise<number> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(https?|all|no)_proxy$/i.test(k)) env[k] = v;
  try {
    const { githubAutomationToken } = await import('../auth/github-app-token.js');
    const token = githubAutomationToken();
    if (token) env.GH_TOKEN = token;
    debug.log('decisions.telegram', 'reply-identity', { app: Boolean(token) });
  } catch { /* falls back to the machine login */ }
  const proc = Bun.spawn(['gh', ...args], { stdin: new Blob([stdin]), stdout: 'ignore', stderr: 'ignore', env });
  return proc.exited;
}

/** CROWN-DECISION-CLI-OOB-CONFIRM — the resend request file of one platform (next to its card state). */
export function resendRequestPath(decisionsDir: string, platform: CardPlatform): string { return join(decisionsDir, `resend-${platform}.json`); }
/** Add ids to the request (the running bot sends them on its next tick). Only ids — a request can send a card again, never decide. */
export function requestResend(decisionsDir: string, platform: CardPlatform, ids: readonly string[]): string[] {
  const path = resendRequestPath(decisionsDir, platform);
  let prev: string[] = [];
  try { const raw = JSON.parse(readFileSync(path, 'utf8')) as { ids?: unknown }; if (Array.isArray(raw.ids)) prev = raw.ids.filter((x): x is string => typeof x === 'string'); } catch { /* none yet */ }
  const next = [...new Set([...prev, ...ids.filter(id => /^D-\d{8}-\d{2,}$/.test(id))])];
  mkdirSync(decisionsDir, { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ids: next }), { mode: 0o600 });
  renameSync(tmp, path);
  return next;
}
function takeResendRequests(path: string): string[] {
  const claimed = `${path}.${process.pid}.claim`;
  try { renameSync(path, claimed); } catch { return []; }
  try {
    const raw = JSON.parse(readFileSync(claimed, 'utf8')) as { ids?: unknown };
    return Array.isArray(raw.ids) ? raw.ids.filter((x): x is string => typeof x === 'string' && /^D-\d{8}-\d{2,}$/.test(x)) : [];
  } catch { return []; }
  finally { try { unlinkSync(claimed); } catch { /* gone */ } }
}
