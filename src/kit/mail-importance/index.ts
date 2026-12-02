// MAIL-CAPS-IMPORTANCE (0.4.2 · 대표 11-30 23:1x «상한이라는 개념이 이상하다» · 12-01 07:0x «다음 우선순위 바로 구현») — one rule
// for every door that used to fold the Nth post of the hour by a count.
//
// S: #41032 moved the CLAUDE-OP proxy lane from «6/h» to importance; the loop voices (DSP · guardian · judge butler · DSP)
//    still folded «목소리 접힘: 예산 초과(6/h · 12/h)» and a ✋ climb past the 3rd notice in 10 min was merged into an old row.
// C: each door carried its own constant; the same importance question was answered N ways.
// Q: is this post immediate, batched for the receiver's next turn, or a duplicate?
// A: graphs/policies/mail-importance.yaml ⊕ these pure functions — immediate (P0·P1 · request/decision/alert/question/consult · ✋ ·
//    incident · an answer) · batched (info/status at normal priority · body kept) · duplicate (same dedupe key in the window) — the
//    only refusal. No count anywhere.
//
// 세 얼굴: 관측 = each door logs its verdict (msg.proxy-lane · loop voice case extra.lane) / 판단 근거 = mail-importance.yaml /
//          수복과 인계 = batched bodies ride the receiver's next turn (nothing dropped) · an unreadable policy = code defaults.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

export const MAIL_IMPORTANCE_PATH = join(import.meta.dir, '../../../graphs/policies/mail-importance.yaml');

export interface MailImportancePolicy {
  readonly immediatePriorityMin: number;
  readonly immediateKinds: readonly string[];
  readonly batchKinds: readonly string[];
  readonly dedupeWindowMs: number;
}

/** The values the YAML ships with — used when the file is missing or unreadable. */
export const MAIL_IMPORTANCE_DEFAULTS: MailImportancePolicy = {
  immediatePriorityMin: 1, // not-policy: fallback copy of mail-importance.yaml
  immediateKinds: ['request', 'decision', 'alert', 'question', 'consult', 'coord'],
  batchKinds: ['info', 'status', 'report', 'progress'],
  dedupeWindowMs: 60 * 60_000, // not-policy: fallback copy of mail-importance.yaml
};

const strs = (v: unknown, d: readonly string[]): readonly string[] =>
  Array.isArray(v) && v.every(x => typeof x === 'string') ? v.map(x => x.trim().toLowerCase()) : d;

export function parseMailImportance(text: string): MailImportancePolicy {
  const y = (parse(text) ?? {}) as Record<string, unknown>;
  const d = MAIL_IMPORTANCE_DEFAULTS;
  const n = (v: unknown, dv: number): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : dv);
  return {
    immediatePriorityMin: n(y.immediate_priority_min, d.immediatePriorityMin),
    immediateKinds: strs(y.immediate_kinds, d.immediateKinds),
    batchKinds: strs(y.batch_kinds, d.batchKinds),
    dedupeWindowMs: n(y.dedupe_window_minutes, d.dedupeWindowMs / 60_000) * 60_000,
  };
}

let cache: { at: number; policy: MailImportancePolicy } | null = null;
/** The policy (cached 60 s · fail-open to the defaults). */
export function loadMailImportance(path: string = MAIL_IMPORTANCE_PATH, nowMs = Date.now()): MailImportancePolicy {
  if (path === MAIL_IMPORTANCE_PATH && cache && nowMs - cache.at < 60_000) return cache.policy;
  let policy = MAIL_IMPORTANCE_DEFAULTS;
  try { policy = parseMailImportance(readFileSync(path, 'utf8')); } catch { policy = MAIL_IMPORTANCE_DEFAULTS; }
  if (path === MAIL_IMPORTANCE_PATH) cache = { at: nowMs, policy };
  return policy;
}
export function resetMailImportanceCacheForTest(): void { cache = null; }

export interface ImportancePost {
  readonly kind?: string | null;
  /** Ledger scale: urgent 2 · p0 1 · normal 0/absent. */
  readonly priority?: number | null;
  /** An answer to something the receiver did or asked (the action conversation). */
  readonly answer?: boolean;
  /** A ✋ (hand raise / its climb). */
  readonly hand?: boolean;
  /** About an incident the receiver owns or subscribes to. */
  readonly incident?: boolean;
  /** OP-FIRST-CLASS-DECISION-LANE — a first-class decision (kit/first-class-lane): never waits for the next-turn digest. */
  readonly firstClass?: boolean;
}

/** Pure: does this post wait for the receiver's next turn (batched, body kept)? Everything else is immediate. */
export function importanceBatches(post: ImportancePost, policy: MailImportancePolicy = loadMailImportance()): boolean {
  if (post.answer === true || post.hand === true || post.incident === true || post.firstClass === true) return false;
  if (typeof post.priority === 'number' && post.priority >= policy.immediatePriorityMin) return false;
  const kind = (post.kind ?? '').trim().toLowerCase();
  if (policy.immediateKinds.includes(kind)) return false;
  return policy.batchKinds.includes(kind);
}

export interface ImportanceEntry { readonly at: number; readonly hash: string }
export type ImportanceVerdict =
  | { readonly verdict: 'immediate' }
  | { readonly verdict: 'batched' }
  | { readonly verdict: 'duplicate'; readonly firstAt: number };

export function importanceBodyHash(body: string): string {
  return createHash('sha256').update(body.replace(/\s+/gu, ' ').trim()).digest('hex').slice(0, 16);
}

/** The dedupe key: an explicit `dedupKey:` / `causeRef:` ref (the same incident in other words is one) — else the normalised body. */
export function importanceDedupeKey(body: string, refs?: readonly string[] | null): string {
  const key = (refs ?? []).find((r) => /^(?:dedupKey|causeRef):\S/i.test(r));
  return key ? `ref:${createHash('sha256').update(key.trim().toLowerCase()).digest('hex').slice(0, 16)}` : importanceBodyHash(body);
}

/** Pure: the verdict from the receiver's history — only a duplicate inside the window is refused; no count ever folds a post. */
export function importanceVerdict(history: readonly ImportanceEntry[], post: { readonly hash: string; readonly batch: boolean }, nowMs: number,
  windowMs: number = loadMailImportance().dedupeWindowMs): ImportanceVerdict {
  const dup = history.find((e) => e.hash === post.hash && nowMs - e.at < windowMs);
  if (dup) return { verdict: 'duplicate', firstAt: dup.at };
  return post.batch ? { verdict: 'batched' } : { verdict: 'immediate' };
}

/** A voice's dedupe key: an explicit `dedupKey:`/`causeRef:` ref binds across senders (one incident) — else the sender ⊕ body
 *  (OP's «상태?» never refuses TC's «상태?» — each sender gets its own answer). */
export function voiceDedupeKey(from: string, body: string, refs?: readonly string[] | null): string {
  const k = importanceDedupeKey(body, refs);
  return k.startsWith('ref:') ? k : `${from.trim().toUpperCase()}:${k}`;
}

/**
 * A voice's per-receiver dedupe check (judge butler · guardian · loop voice): the live window and the verdict. Pure — the caller
 * records `entry` only once the post was actually answered (a folded / failed turn is not «already answered»).
 */
export function noteVoiceSeen(seen: readonly ImportanceEntry[] | undefined, from: string, body: string, refs: readonly string[] | null | undefined, nowMs: number,
  policy: MailImportancePolicy = loadMailImportance()): { seen: ImportanceEntry[]; entry: ImportanceEntry; duplicate: { firstAt: number } | null } {
  const live = (seen ?? []).filter(e => nowMs - e.at < policy.dedupeWindowMs);
  const hash = voiceDedupeKey(from, body, refs);
  const v = importanceVerdict(live, { hash, batch: false }, nowMs, policy.dedupeWindowMs);
  return { seen: live, entry: { at: nowMs, hash }, duplicate: v.verdict === 'duplicate' ? { firstAt: v.firstAt } : null };
}
