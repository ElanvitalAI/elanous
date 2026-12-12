// CROWN-DECISION-CLI-OOB-CONFIRM (대표 12-12 08:0x «CLI 로도 가능하게») — CLI 개시 ⊕ 대역 밖 확인.
// S: 대표 결정은 텔레그램 카드로만 기록된다 — CLI `decide` 는 사람 신원을 검증할 수 없어 거부한다(HUMAN_DECIDE_REFUSED).
// C: 터미널 앞에 있는 대표 도 카드를 찾아 하나씩 눌러야 한다 · 그렇다고 CLI 기록을 그냥 허용하면 에이전트가 대표 를 사칭한다.
// Q: 신원 검증을 잃지 않고 CLI 에서 사람 결정을 시작하려면?
// A: CLI 는 «확인 카드»만 올린다(이 파일). 기록은 텔레그램 봇이 대표 개인 대화의 YES 탭(owner id · 개인 대화 · 일회 nonce ·
//    만료 · 되돌릴 수 없음 두 번 확인)을 받은 뒤에만 한다 — via = cli+telegram. CLI 는 원장을 다시 읽어 결과만 본다.
//    ⛔ CLI 혼자서는 어떤 사람 결정도 기록하지 못한다(옛 거부 그대로 · `--human` 은 카드를 올릴 뿐).
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { debug } from '../debug/log.js';
import type { DecisionEntry, RaiseInput } from './decision-types.js';
import type { DecisionLedger } from './decision-ledger.js';
import { proofWanted } from './approval-signer.js';

export const CLI_CONFIRM_REF_PREFIX = 'cli-confirm-v1:';
export const CLI_CONFIRM_KIND_REF = 'kind:cli-confirm';
export const CLI_CONFIRM_VIA = 'cli+telegram' as const;
export const CLI_CONFIRM_POLICY_FILE = resolve(import.meta.dir, '../../graphs/policies/decision-cli-confirm.yaml');
const PAYLOAD_HEAD = 'cli-confirm-payload: ';
// Same strings as decision-cards.ts (kept literal here so this module does not load the card service).
const CARD_V2_REF = 'card:v2';
const CROWN_SIGN_PRIVATE_REF = 'crown-sign:private';
const CARD_DETAIL_MARKER = '\n—— 자세히 ——\n';

export interface CliConfirmPolicy {
  /** The confirm card expires this many minutes after it is raised (a later YES records nothing). */
  expireMin: number;
  /** At most this many decisions in one confirm card. */
  maxItems: number;
  /** The CLI re-reads the ledger every this many seconds while it waits. */
  pollSec: number;
  /** Local device-owner check (macOS Touch ID) as an alternative path — off unless the policy turns it on. */
  touchId: { enabled: boolean };
}

/** Every key required (a missing knob is an error, never a silent default). */
export function parseCliConfirmPolicy(text: string): CliConfirmPolicy {
  const raw = parseYaml(text) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') throw new Error('decision-cli-confirm: not a mapping');
  const int = (key: string, min: number, max: number): number => {
    const v = raw[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`decision-cli-confirm: ${key} must be an integer ${min}..${max}`);
    return v;
  };
  const touch = raw.touch_id as Record<string, unknown> | undefined;
  if (!touch || typeof touch.enabled !== 'boolean') throw new Error('decision-cli-confirm: touch_id.enabled must be a boolean');
  return { expireMin: int('expire_min', 1, 60), maxItems: int('max_items', 1, 50), pollSec: int('poll_sec', 1, 30), touchId: { enabled: touch.enabled } };
}
export function loadCliConfirmPolicy(path = CLI_CONFIRM_POLICY_FILE): CliConfirmPolicy { return parseCliConfirmPolicy(readFileSync(path, 'utf8')); }

export interface CliConfirmItem { id: string; choice: string }
export interface CliConfirmPayload { v: 1; req: string; items: CliConfirmItem[]; origin: { host: string; ssh: boolean; tty: boolean } }

/** `D-20261211-07=a` · `D-20261211-07 a` · blank lines and `#` comments skipped. */
export function parseCliConfirmItems(text: string): CliConfirmItem[] {
  const items: CliConfirmItem[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const m = /^(D-\d{8}-\d{2,})\s*(?:=|\s)\s*([a-z])$/.exec(line);
    if (!m) throw new Error(`invalid batch line: ${line} (expected D-YYYYMMDD-NN=a)`);
    items.push({ id: m[1]!, choice: m[2]! });
  }
  return items;
}

export function isCliConfirmCard(e: Pick<DecisionEntry, 'refs'>): boolean {
  return !!e.refs?.some(r => r.startsWith(CLI_CONFIRM_REF_PREFIX));
}

/** Every item must be an open decision, its choice one of its options, never a confirm card itself, never a signed release
 *  approval (that one needs the trust-root signature of its own card) — else the whole request is refused. */
export function checkCliConfirmItems(items: readonly CliConfirmItem[], show: (id: string) => DecisionEntry, policy: Pick<CliConfirmPolicy, 'maxItems'>): DecisionEntry[] {
  if (!items.length) throw new Error('no decision to confirm');
  if (items.length > policy.maxItems) throw new Error(`too many decisions in one confirm card: ${items.length} > ${policy.maxItems}`);
  if (new Set(items.map(i => i.id)).size !== items.length) throw new Error('the same decision listed twice');
  return items.map(item => {
    const e = show(item.id);
    if (e.status !== 'open') throw new Error(`decision not open: ${item.id} (${e.status})`);
    if (!e.options.some(o => o.key === item.choice)) throw new Error(`option not found: ${item.id} ${item.choice}`);
    if (isCliConfirmCard(e)) throw new Error(`a confirm card cannot be confirmed from the CLI: ${item.id}`);
    if (proofWanted(e, item.choice)) throw new Error(`signed approval — decide it on its own card: ${item.id}`);
    return e;
  });
}

const line = (e: DecisionEntry, choice: string): string => {
  const o = e.options.find(x => x.key === choice);
  return `• ${e.id} «${Array.from(e.title).slice(0, 60).join('')}» → ${choice.toUpperCase()}) ${o?.label ?? '?'}`;
};
/** The card body the owner reads = the exact list the bot will record (re-derived and compared before recording). */
export function cliConfirmBody(entries: readonly DecisionEntry[], items: readonly CliConfirmItem[]): string {
  return items.map((item, i) => line(entries[i]!, item.choice)).join('\n');
}

export interface CliConfirmContext { agent: string; host: string; ssh: boolean; tty: boolean; now: Date; req?: string }

export function buildCliConfirmRaise(items: readonly CliConfirmItem[], entries: readonly DecisionEntry[], ctx: CliConfirmContext, policy: CliConfirmPolicy): { input: RaiseInput; req: string } {
  const req = ctx.req ?? randomBytes(6).toString('hex');
  if (!/^[0-9a-f]{8,32}$/.test(req)) throw new Error('invalid request id');
  const payload: CliConfirmPayload = { v: 1, req, items: items.map(i => ({ id: i.id, choice: i.choice })), origin: { host: ctx.host.slice(0, 64), ssh: ctx.ssh, tty: ctx.tty } };
  const body = cliConfirmBody(entries, items);
  const n = items.length;
  const input: RaiseInput = {
    title: `CLI 결정 확인 · ${n}건 — 본인이 터미널에서 시작했나요?`,
    category: 'security',
    scqa: {
      s: `터미널(${payload.origin.host}${ctx.ssh ? ' · 원격 ssh' : ''})에서 대표 결정 ${n}건을 기록하려 한다.`,
      c: '대표 본인 확인(이 카드의 YES) 없이는 아무것도 기록하지 않는다.',
    },
    options: [
      { key: 'a', label: 'YES · 내가 시작했다', consequence: `아래 ${n}건을 대표 결정(cli+telegram)으로 기록한다` },
      { key: 'b', label: 'NO · 모르는 요청', consequence: '아무것도 기록하지 않는다 · 모르는 요청이면 OP 에 알린다' },
    ],
    recommendation: { skipped: true, reason: '본인 확인 카드 — 터미널에서 직접 시작했을 때만 YES' },
    raisedBy: { agent: ctx.agent },
    refs: [`${CLI_CONFIRM_REF_PREFIX}${req}`, CLI_CONFIRM_KIND_REF, CARD_V2_REF, CROWN_SIGN_PRIVATE_REF],
    dueAt: new Date(ctx.now.getTime() + policy.expireMin * 60_000).toISOString(),
    pendingQuestion: `${body}${CARD_DETAIL_MARKER}${PAYLOAD_HEAD}${JSON.stringify(payload)}`,
    crossCheckSkipped: '본인 확인 카드 — 교차 확인 대상 아님',
  };
  return { input, req };
}

/** The payload of a confirm card, or null when the card is not one / is malformed. */
export function cliConfirmPayload(e: Pick<DecisionEntry, 'refs' | 'pendingQuestion'>): CliConfirmPayload | null {
  const ref = e.refs?.find(r => r.startsWith(CLI_CONFIRM_REF_PREFIX));
  if (!ref) return null;
  const q = e.pendingQuestion ?? '';
  const at = q.lastIndexOf(PAYLOAD_HEAD);
  if (at < 0) return null;
  try {
    const p = JSON.parse(q.slice(at + PAYLOAD_HEAD.length)) as CliConfirmPayload;
    if (p?.v !== 1 || `${CLI_CONFIRM_REF_PREFIX}${p.req}` !== ref || !Array.isArray(p.items) || !p.items.length) return null;
    if (p.items.some(i => typeof i?.id !== 'string' || typeof i?.choice !== 'string')) return null;
    return p;
  } catch { return null; }
}

/** Expired = the decision moment is after the card's deadline (a late YES records nothing). */
export function cliConfirmExpired(e: Pick<DecisionEntry, 'dueAt'>, at: Date): boolean {
  return !e.dueAt || at.getTime() > Date.parse(e.dueAt);
}

export interface CliConfirmItemResult { id: string; choice: string; ok: boolean; reason?: string; /** recorded, but the answer/seat notice failed (retry command) */ warn?: string }
/** The status line the bot appends to a confirm card once its YES is applied — the waiting CLI's completion marker. */
export const CLI_CONFIRM_APPLIED_PREFIX = '🧾 CLI 적용';
export function cliConfirmAppliedLine(a: CliConfirmApply): string {
  const ok = a.results.filter(r => r.ok).length;
  const warn = a.results.filter(r => r.warn).length;
  return `${CLI_CONFIRM_APPLIED_PREFIX} ${a.reason ? `거부 — ${a.reason}` : `${ok}/${a.results.length}건`}${warn ? ` · 후속 재시도 ${warn}건` : ''}`;
}
export interface CliConfirmApply { ok: boolean; reason?: string; results: CliConfirmItemResult[] }

/** Called by the card service after the owner's YES on a confirm card (already recorded as a human decision via the platform).
 *  Records each listed decision as the owner's, via cli+telegram — after re-checking the deadline and that the card the owner
 *  read lists exactly these decisions. Never throws. */
export function applyCliConfirm(ledger: Pick<DecisionLedger, 'show' | 'decideWithDelivery'>, confirm: DecisionEntry, platformUserId: string): CliConfirmApply {
  const payload = cliConfirmPayload(confirm);
  if (!payload) return { ok: false, reason: 'malformed', results: [] };
  if (confirm.status !== 'decided' || confirm.choice !== 'a' || confirm.decidedBy?.kind !== 'human') return { ok: false, reason: 'not-confirmed', results: [] };
  if (cliConfirmExpired(confirm, new Date(confirm.decidedAt ?? 0))) return { ok: false, reason: 'expired', results: [] };
  const shown = (confirm.pendingQuestion ?? '').split(CARD_DETAIL_MARKER)[0]!.trim();
  let entries: DecisionEntry[];
  try { entries = payload.items.map(i => ledger.show(i.id)); } catch { return { ok: false, reason: 'unknown-decision', results: [] }; }
  // The body was rendered from the titles/options at raise time; they are append-only, so a mismatch = a forged payload.
  if (cliConfirmBody(entries, payload.items) !== shown) {
    debug.log('decisions.cli-confirm', 'payload-mismatch', { card: confirm.id, req: payload.req }, { level: 'warn' });
    return { ok: false, reason: 'payload-mismatch', results: [] };
  }
  const results: CliConfirmItemResult[] = [];
  for (const [i, item] of payload.items.entries()) {
    const e = entries[i]!;
    if (e.status !== 'open') {
      // Resumed after a crash mid-apply: an item this very card already recorded counts as done (no second write).
      const mine = e.status === 'decided' && e.choice === item.choice && e.decidedBy?.kind === 'human' && e.decidedBy.via === CLI_CONFIRM_VIA
        && (e.note ?? '').includes(`확인 카드 ${confirm.id}`);
      results.push(mine ? { ...item, ok: true } : { ...item, ok: false, reason: `already ${e.status}` });
      continue;
    }
    if (isCliConfirmCard(e) || proofWanted(e, item.choice)) { results.push({ ...item, ok: false, reason: 'not-cli-decidable' }); continue; }
    try {
      const { delivery, notice } = ledger.decideWithDelivery(item.id, item.choice, { kind: 'human', via: CLI_CONFIRM_VIA, platformUserId }, `CLI 개시 ${payload.req} · 확인 카드 ${confirm.id}`);
      const warn = [
        ...(delivery && !delivery.ok ? [`답 전달 실패 — elanous decisions retry-answer ${item.id}`] : []),
        ...(notice.status === 'failed' ? [`자리 우편 실패 — elanous decisions retry-notify ${item.id}`] : []),
      ].join(' · ');
      results.push({ ...item, ok: true, ...(warn ? { warn } : {}) });
    } catch (error) {
      results.push({ ...item, ok: false, reason: error instanceof Error ? error.message.slice(0, 80) : 'unknown' });
    }
  }
  debug.log('decisions.cli-confirm', 'applied', { card: confirm.id, req: payload.req, items: results.length, ok: results.filter(r => r.ok).length });
  return { ok: results.every(r => r.ok), results };
}

/** Short fingerprint of a request (observation only — never the payload itself). */
export function cliConfirmDigest(items: readonly CliConfirmItem[]): string {
  return createHash('sha256').update(items.map(i => `${i.id}=${i.choice}`).join(',')).digest('hex').slice(0, 12);
}
