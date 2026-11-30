// kit/mail-door · COS 문 — OP 앞 우편 3단 (대표 11-30 08:1x «메일 주도도 COS 로 바뀌어야 하지 않나» · LOOP-TAB-PARITY 다음 걸음).
//
// S: 11-30 08:03 OP's last 40 mails: 18 from the steward, the rest mostly news (info · status · report · coord) that OP must ack
//    one by one — every one of them a wake or a queue row on the seat that should only decide.
// C: the arrival router already gives each OP mail a structured verdict (steward-mail.yaml: wake-now crown · p0 · hand · decision
//    · hq-reason / digest / record-only) — but every verdict still landed in OP's box, and the steward only folded it later.
// A: at the msg store's one write path, a post to the door seat (OP) whose router verdict is NOT wake-now goes to the steward's
//    box (COS) instead — `forwarded-from:OP` ⊕ `door-tier:routine` on the row. Wake-now mail (① 긴급 · ② 중요) goes to OP as
//    before (COS reads OP's queue and follows with its decision card). fail-open: the steward's last tick older than
//    stale_after_min → OP as before.
// 세 얼굴: 관측 = the row refs ⊕ debug.log msg.cos-door {tier, into, stale} / 판단 근거 = graphs/policies/cos-door.yaml ⊕ the router
//   verdict (structured fields only) / 수복과 인계 = fail-open to OP · the steward folds / briefs the forwarded rows into OP's cards.
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

export const COS_DOOR_FILE = resolve(import.meta.dir, '../../../graphs/policies/cos-door.yaml');
export const DOOR_TIER_REF = 'door-tier:';
/** kit/mail-route/upward-mail.ts (b): parked for the HQ's 30-min digest card by op-machine-digest.ts — the COS door passes it. */
export const UPWARD_CARD_REF = 'upward:fold';

export interface CosDoorPolicy {
  readonly seat: string; readonly steward: string; readonly stewardAgent: string; readonly staleAfterMs: number; readonly passSenders: ReadonlySet<string>; readonly urgentReasons: ReadonlySet<string>; readonly importantReasons: ReadonlySet<string>;
  /** AUD-SUP-REPRESENTATIVE: a space representative's non-urgent mail = the door seat's 체계 회의 agenda — never the steward's box
   *  (empty = no agenda lane). `keepRefPrefixes`: its mail carrying one of these refs takes the normal tiers (the SUP card → ② ). */
  readonly agenda: { readonly senders: ReadonlySet<string>; readonly keepRefPrefixes: readonly string[] };
}

const up = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;

/** Parse the table · null = refused (the door stays open: every post as addressed). Pure. */
export function cosDoorPolicyFrom(raw: unknown): CosDoorPolicy | null {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const seat = up(o.seat); const steward = up(o.steward);
  const agent = typeof o.steward_agent === 'string' && /^[a-z][a-z0-9-]{0,62}$/u.test(o.steward_agent) ? o.steward_agent : '';
  const stale = typeof o.stale_after_min === 'number' && o.stale_after_min > 0 && o.stale_after_min <= 24 * 60 ? o.stale_after_min : 0;
  if (o.version !== 1 || !SEAT.test(seat) || !SEAT.test(steward) || seat === steward || !agent || !stale) return null;
  const pass = Array.isArray(o.pass_senders) ? o.pass_senders.map(up).filter((s) => SEAT.test(s)) : [];
  const words = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim().toLowerCase()) : []);
  const urgent = words(o.urgent_reasons); const important = words(o.important_reasons);
  if (!urgent.length || important.some((r) => urgent.includes(r))) return null;
  const ag = o.agenda && typeof o.agenda === 'object' && !Array.isArray(o.agenda) ? o.agenda as Record<string, unknown> : {};
  const agendaSenders = Array.isArray(ag.senders) ? ag.senders.map(up).filter((s) => SEAT.test(s) && s !== seat && s !== steward) : [];
  const keep = Array.isArray(ag.keep_ref_prefixes) ? ag.keep_ref_prefixes.filter((x): x is string => typeof x === 'string' && /^[a-z][a-z0-9-]{0,62}$/u.test(x)) : [];
  return { seat, steward, stewardAgent: agent, staleAfterMs: stale * 60_000, passSenders: new Set([seat, steward, ...pass]), urgentReasons: new Set(urgent), importantReasons: new Set(important),
    agenda: { senders: new Set(agendaSenders), keepRefPrefixes: keep } };
}

let cache: { key: string; policy: CosDoorPolicy | null } | null = null;
/** The shipped table (cached by mtime) · null = none / refused. Never throws. */
export function readCosDoorPolicy(file = COS_DOOR_FILE): CosDoorPolicy | null {
  try {
    const key = `${file}@${statSync(file).mtimeMs}`;
    if (cache?.key === key) return cache.policy;
    const policy = cosDoorPolicyFrom(parseYaml(readFileSync(file, 'utf8')));
    cache = { key, policy };
    return policy;
  } catch { return null; }
}

/** The steward's last tick age (state.json lastTickAt ⊕ last-tick.json at) · null = none / unreadable. */
export function stewardTickAgeMs(stateRoot: string, agentId: string, nowMs: number): number | null {
  const at = (file: string, field: string): number => {
    try { const v = (JSON.parse(readFileSync(join(stateRoot, 'loop-agents', agentId, file), 'utf8')) as Record<string, unknown>)[field]; return typeof v === 'string' ? Date.parse(v) : Number.NaN; }
    catch { return Number.NaN; }
  };
  const last = Math.max(...[at('state.json', 'lastTickAt'), at('last-tick.json', 'at')].filter(Number.isFinite), Number.NEGATIVE_INFINITY);
  return Number.isFinite(last) ? Math.max(0, nowMs - last) : null;
}

export interface CosDoorPost { readonly from: string; readonly to: string; readonly refs?: readonly string[] | null }
export type CosDoorVerdict =
  | { readonly action: 'pass'; readonly why: string }
  | { readonly action: 'steward'; readonly to: string; readonly tier: 'important' | 'routine' }
  /** AUD-SUP-REPRESENTATIVE: stays at the door seat, folded into its 30-min card (ref `upward:fold` ⊕ `door-tier:agenda`). */
  | { readonly action: 'agenda'; readonly why: string }
  | { readonly action: 'open'; readonly why: string };

/**
 * Pure: where one post goes. `routerVerdict` = the arrival router's structured verdict for the mail (null = no verdict → pass).
 * `stewardAgeMs` = the steward's last tick age (null = unknown → fail-open).
 */
export function cosDoorVerdict(p: CosDoorPolicy, post: CosDoorPost, router: { readonly verdict: 'wake-now' | 'digest' | 'record-only'; readonly reason: string } | null, stewardAgeMs: number | null): CosDoorVerdict {
  if (up(post.to) !== p.seat) return { action: 'pass', why: 'not the door seat' };
  if (p.passSenders.has(up(post.from))) return { action: 'pass', why: 'pass sender' };
  if ((post.refs ?? []).some((r) => r.startsWith(DOOR_TIER_REF))) return { action: 'pass', why: 'already through the door' };
  // UPWARD-MAIL (b) — a sub-coordinator's non-decision mail already belongs to the HQ's 30-min card (upward-mail.yaml)
  if ((post.refs ?? []).includes(UPWARD_CARD_REF)) return { action: 'pass', why: "the HQ's 30-min card" };
  if (router === null) return { action: 'pass', why: 'no router verdict' };
  const reason = router.reason.toLowerCase();
  // ① urgent → OP at once · a wake-now reason the table does not name → OP (conservative)
  if (router.verdict === 'wake-now' && (p.urgentReasons.has(reason) || !p.importantReasons.has(reason))) return { action: 'pass', why: `urgent (${reason})` };
  // AUD-SUP-REPRESENTATIVE (대표 11-30 10:3x): a space representative's decision requests are the HQ's 체계 회의 agenda — not a person's
  // question in the steward's box (11 SUPERVISOR-AUDITOR → COS requests sat unanswered) · its own slot card keeps the tiers
  const keep = (post.refs ?? []).some((r) => p.agenda.keepRefPrefixes.some((k) => r === k || r.startsWith(`${k}:`)));
  if (p.agenda.senders.has(up(post.from)) && !keep) return { action: 'agenda', why: `agenda (${up(post.from)} · ${reason || router.verdict})` };
  const tier = router.verdict === 'wake-now' ? 'important' : 'routine';
  if (stewardAgeMs === null || stewardAgeMs > p.staleAfterMs) return { action: 'open', why: stewardAgeMs === null ? 'steward never ticked' : `steward stale ${Math.round(stewardAgeMs / 60_000)}m` };
  return { action: 'steward', to: p.steward, tier };
}
