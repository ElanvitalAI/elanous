// KIT mail-route · upward mail — what a hand or a sub-coordinator may send UP to the HQ (UPWARD-MAIL-SUBCOORD-FIRST).
//
// S: 11-30 08:0x the HQ (OP) received 151 mails in 30 min: hands wrote to it directly (HAND-04 7 · HAND-13 5 · HAND-05/12 4 …)
//    and sub-coordinators sent progress (TC 5 · BRD 3). Each one is a wake on the seat that should only decide.
// C: urgent mail (CEO directive · P0 · incident · security · money) is never touched · an answer to the HQ's own ask passes ·
//    nothing is dropped (rerouted rows keep `upward-routed-from:`, folded rows sit in the HQ digest table, status lines on
//    the bus) · the receiving door (COS door · OP's routine mail → COS) is separate — this is the SENDER rule.
// A: the policy is DATA — graphs/policies/upward-mail.yaml. At the sender entrance (entrance.ts), before the store:
//    ① hand → HQ, not urgent → its coordinator (ladder parent · shared-pool hand: its cell's owner, else DSP)
//    ② sub-coordinator → HQ, not urgent → sorted by WHAT it is, never counted (CEO 08:5x «애매한 수치는 빼라»):
//       (a) decision-shaped → addressed to the HQ, intent decision ⊕ `upward:decision` → the COS door's ② important lane
//       (b) the rest → the HQ's next 30-min digest card only (ref `upward:fold` · op-machine-digest.ts)
//       (c) status / progress → one bus status line in its own space
//    ③ the ✋ ladder: a sub-coordinator's held ✋ climbs to `after_sub_coordinator` (COS) — {@link upwardHandLadder}
//
// 세 얼굴: 관측 = the row refs (`upward-routed-from:` · `upward:decision` · `upward:fold`) ⊕ debug.log msg.upward ⊕
// `eln msg upward-kpi` (upward-kpi.ts) / 판단 근거 = {@link upwardRoute} over the policy file and the federation ladder /
// 수복과 인계 = the coordinator answers or its ✋ ladder climbs (COS → the HQ's decision card) · delete the policy file = door off.
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { isMachineSender, opDigestUrgent, UPWARD_FOLD, type DigestCandidate } from '../../msg/op-machine-digest.js';
import { redactSecretText } from '../../debug/log.js';
import { readHandRoutes } from './hand-routes.js';

export const UPWARD_MAIL_FILE = resolve(import.meta.dir, '../../../graphs/policies/upward-mail.yaml');
export const UPWARD_ROUTED_FROM_REF = 'upward-routed-from:';
export const UPWARD_DECISION_REF = 'upward:decision';
export const UPWARD_FOLD_REF = UPWARD_FOLD;
/** Refs of ladder mechanics and earlier doors — a row carrying one is never routed again. */
const LADDER_REF_PREFIXES = ['hand-escalated-from:', 'hand-told:', 'hand-outcome:', 'forwarded-from:', 'door-tier:', 'upward'] as const;

export interface UpwardMailPolicy {
  readonly hq: string;
  readonly passSenders: ReadonlySet<string>;
  readonly subCoordinators: ReadonlySet<string>;
  readonly handSeats: readonly RegExp[];
  readonly handFallback: string;
  readonly statusKinds: ReadonlySet<string>;
  /** (a) decision-shaped: structured fields only. */
  readonly decision: { readonly kinds: ReadonlySet<string>; readonly handRaise: boolean; readonly reasons: ReadonlySet<string>; readonly refPrefixes: readonly string[] };
  readonly urgentKinds: ReadonlySet<string>;
  readonly urgentIntents: ReadonlySet<string>;
  readonly urgentRefPrefixes: readonly string[];
  readonly afterSubCoordinator: string | null;
  readonly kpiLedger: string;
}

const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/u;
const up = (v: unknown): string => (typeof v === 'string' ? v.trim().toUpperCase() : '');
const low = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const seats = (v: unknown): string[] => list(v).map(up).filter((s) => SEAT.test(s));
const words = (v: unknown): string[] => list(v).map(low).filter(Boolean);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const glob = (g: string): RegExp => new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '.*')}$`, 'u');

/** Parse the table · null = refused (the door is off: every post as addressed). Pure. */
export function upwardMailPolicyFrom(raw: unknown): UpwardMailPolicy | null {
  const o = obj(raw);
  const hq = up(o.hq);
  const hands = obj(o.hands); const sub = obj(o.sub_coordinator); const urgent = obj(o.urgent); const ladder = obj(o.hand_ladder);
  const fallback = up(hands.fallback);
  const dec = obj(sub.decision);
  if (o.version !== 1 || !SEAT.test(hq) || !SEAT.test(fallback) || !Object.keys(dec).length) return null;
  const after = up(ladder.after_sub_coordinator);
  const handGlobs = list(hands.seats).map(up).filter((g) => /^[A-Z*][A-Z0-9_*-]{0,63}$/u.test(g));
  const ledger = typeof obj(o.kpi).ledger === 'string' && /^[a-z0-9][a-z0-9._-]{0,80}$/u.test(obj(o.kpi).ledger as string) ? obj(o.kpi).ledger as string : 'upward-kpi.jsonl';
  return {
    hq, passSenders: new Set([hq, ...seats(o.pass_senders)]), subCoordinators: new Set(seats(o.sub_coordinators).filter((s) => s !== hq)),
    handSeats: handGlobs.map(glob), handFallback: fallback,
    statusKinds: new Set(words(sub.status_kinds)),
    decision: { kinds: new Set(words(dec.kinds)), handRaise: dec.hand_raise === true, reasons: new Set(seats(dec.reasons)), refPrefixes: words(dec.ref_prefixes) }, urgentKinds: new Set(words(urgent.kinds)), urgentIntents: new Set(words(urgent.intents)),
    urgentRefPrefixes: words(urgent.ref_prefixes), afterSubCoordinator: SEAT.test(after) && after !== hq ? after : null, kpiLedger: ledger,
  };
}

let cache: { key: string; policy: UpwardMailPolicy | null } | null = null;
/** The shipped table (cached by mtime) · null = none / refused. Never throws. */
export function readUpwardMailPolicy(file = UPWARD_MAIL_FILE): UpwardMailPolicy | null {
  try {
    const key = `${file}@${statSync(file).mtimeMs}`;
    if (cache?.key === key) return cache.policy;
    const policy = upwardMailPolicyFrom(parseYaml(readFileSync(file, 'utf8')));
    cache = { key, policy };
    return policy;
  } catch { return null; }
}

/** The mail fields this door reads (an envelope at the entrance, or a stored row for the KPI). */
export interface UpwardMail extends DigestCandidate {
  readonly from: string;
  readonly to: string;
}

/** Urgent = the shared P0 rule ⊕ the machine-digest siren kinds ⊕ this table's incident / security / money kinds and refs. Pure. */
export function upwardUrgent(p: UpwardMailPolicy, m: UpwardMail): boolean {
  if (opDigestUrgent(m)) return true;
  if (p.urgentKinds.has(low(m.kind)) || p.urgentIntents.has(low(m.intent))) return true;
  return (m.refs ?? []).some((r) => { const v = low(r); return p.urgentRefPrefixes.some((x) => v === x || v.startsWith(`${x}:`)); });
}

/** The federation ladder as this door reads it (null parent = unknown). */
export interface UpwardLadder {
  parentOf(seat: string): string | null;
  /** 2 = a space coordinator (sub-coordinator) · 3 = a hand · undefined = unknown. */
  depthOf?(seat: string): number;
}

export interface UpwardLookups {
  readonly ladder: UpwardLadder;
  /** The yellow cell a seat holds (null = none). */
  readonly claimedCellOf?: ((seat: string) => string | null) | null;
  /** The checklist owner of a cell (`SEAT` or `SEAT/note` · null = unknown). */
  readonly cellOwnerOf?: ((cell: string) => string | null) | null;
}

export type UpwardRole = 'hand' | 'sub-coordinator' | 'other';

export type UpwardRoute =
  | { readonly action: 'pass'; readonly why: string }
  | { readonly action: 'coordinator'; readonly to: string; readonly role: 'hand'; readonly why: string }
  | { readonly action: 'bus'; readonly space: string; readonly role: 'sub-coordinator' }
  | { readonly action: 'decision'; readonly role: 'sub-coordinator'; readonly why: string }
  | { readonly action: 'fold'; readonly role: 'sub-coordinator' };

const safe = <T>(f: () => T, d: T): T => { try { return f(); } catch { return d; } };

/** Is `seat` a hand, a sub-coordinator or neither, for this door? Pure over the ladder. */
export function upwardRoleOf(p: UpwardMailPolicy, seat: string, ladder: UpwardLadder): UpwardRole {
  const s = up(seat);
  if (!s || s === p.hq) return 'other';
  if (p.subCoordinators.has(s) || safe(() => ladder.depthOf?.(s), undefined) === 2) return 'sub-coordinator';
  if (p.handSeats.some((g) => g.test(s))) return 'hand';
  const parent = up(safe(() => ladder.parentOf(s), null));
  return parent && parent !== p.hq && parent !== s && parent !== 'CEO' ? 'hand' : 'other';
}

/** The first responder for a hand's upward mail: its coordinator · else its cell's owner · else the hand fallback. Pure. */
export function handCoordinatorOf(p: UpwardMailPolicy, seat: string, look: UpwardLookups): { readonly to: string; readonly why: string } {
  const s = up(seat);
  const parent = up(safe(() => look.ladder.parentOf(s), null));
  if (SEAT.test(parent) && parent !== p.hq && parent !== s && parent !== 'CEO') return { to: parent, why: 'ladder coordinator' };
  const cell = safe(() => look.claimedCellOf?.(s) ?? null, null);
  const owner = cell ? up((safe(() => look.cellOwnerOf?.(cell) ?? null, null) ?? '').split('/')[0]) : '';
  if (SEAT.test(owner) && owner !== s && owner !== p.hq) return { to: owner, why: `owner of ${cell}` };
  return { to: p.handFallback, why: 'hand fallback' };
}

/**
 * Where one upward post goes. Pure over the policy and the lookups: `pass` = as addressed · `coordinator` = rerouted to the
 * hand's first responder · `bus` = (c) a status line in the sub-coordinator's own bus space (no mail) · `decision` = (a) to the
 * HQ, stamped so the COS door takes it to its ② important lane · `fold` = (b) into the HQ's next 30-min card. Nothing is counted.
 */
export function upwardRoute(p: UpwardMailPolicy, m: UpwardMail, look: UpwardLookups): UpwardRoute {
  const from = up(m.from);
  if (up(m.to) !== p.hq) return { action: 'pass', why: 'not to the HQ' };
  if (p.passSenders.has(from) || isMachineSender(from)) return { action: 'pass', why: 'pass sender' };
  if ((m.refs ?? []).some((r) => LADDER_REF_PREFIXES.some((x) => r.startsWith(x)))) return { action: 'pass', why: 'ladder or door row' };
  if (typeof m.replyTo === 'number') return { action: 'pass', why: "an answer to the HQ's ask" };
  if (upwardUrgent(p, m)) return { action: 'pass', why: 'urgent' };
  const role = upwardRoleOf(p, from, look.ladder);
  if (role === 'hand') { const c = handCoordinatorOf(p, from, look); return { action: 'coordinator', to: c.to, role, why: c.why }; }
  if (role !== 'sub-coordinator') return { action: 'pass', why: 'neither a hand nor a sub-coordinator' };
  const why = upwardDecisionShape(p, m);
  if (why) return { action: 'decision', role, why };
  if (p.statusKinds.has(low(m.kind))) return { action: 'bus', space: from, role };
  return { action: 'fold', role };
}

/** (a) Which structured field makes this a decision only the HQ can take (null = not decision-shaped). Pure. */
export function upwardDecisionShape(p: UpwardMailPolicy, m: UpwardMail): string | null {
  const d = p.decision;
  const refs = m.refs ?? [];
  if (d.kinds.has(low(m.kind))) return `kind ${low(m.kind)}`;
  // a ✋ is a ladder item (outcome · 10-min escalation · beacon card) — never parked in a digest
  if (d.handRaise && refs.some((r) => r.startsWith('block:')) && refs.some((r) => r.startsWith('reason:'))) return 'a ✋';
  const reason = refs.map((r) => (r.startsWith('reason:') ? up(r.slice('reason:'.length)) : '')).find((r) => r && d.reasons.has(r));
  if (reason) return `reason ${reason}`;
  const ref = refs.find((r) => { const v = low(r); return d.refPrefixes.some((x) => v === x || v.startsWith(`${x}:`)); });
  return ref ? `ref ${ref}` : null;
}

/** The envelope after a route (to · refs). `bus` returns the envelope unchanged — the caller posts the bus line instead. Pure. */
export function applyUpwardRoute<T extends { to: string; refs?: string[] | undefined }>(p: UpwardMailPolicy, envelope: T, route: UpwardRoute): T {
  const refs = [...(envelope.refs ?? [])];
  if (route.action === 'coordinator') return { ...envelope, to: route.to, refs: [...refs, `${UPWARD_ROUTED_FROM_REF}${p.hq}`] };
  // intent decision = the steward router's wake-now «decision» → the COS door's ② important lane (cos-door.yaml important_reasons)
  if (route.action === 'decision') return { ...envelope, intent: 'decision', refs: [...refs, UPWARD_DECISION_REF] } as T;
  if (route.action === 'fold') return { ...envelope, refs: [...refs, UPWARD_FOLD_REF] };
  return envelope;
}

/** The one line the sender reads for a moved post (empty = nothing to say). Pure. */
export function upwardNote(p: UpwardMailPolicy, route: UpwardRoute): string {
  if (route.action === 'coordinator') return `upward: → ${route.to} (${route.why}) instead of ${p.hq} — non-urgent hand mail goes to its coordinator first (OPS-RULES 위로 올리는 우편)`;
  if (route.action === 'bus') return `upward: status to ${p.hq} → bus status in space ${route.space} (no mail) — progress goes on the bus, not to ${p.hq}`;
  if (route.action === 'decision') return `upward: a decision for ${p.hq} (${route.why}) — through the COS door's important lane (one card per brief window)`;
  if (route.action === 'fold') return `upward: not a decision, not status — into the «서브 조율자 묶음» section of ${p.hq}'s next 30-min card (no direct mail)`;
  return '';
}

/**
 * ③ the ✋ ladder for the timer sweep: a sub-coordinator whose parent is the HQ climbs to `after_sub_coordinator` (COS) first;
 * that rung's own parent stays the HQ (its decision card). Every other seat climbs exactly as the given ladder. Pure wrapper.
 */
export function upwardHandLadder<L extends { readonly hq: string; parentOf(seat: string): string; depthOf(seat: string): number }>(ladder: L, p: UpwardMailPolicy | null = readUpwardMailPolicy()): L {
  const next = p?.afterSubCoordinator ?? null;
  if (!p || !next) return ladder;
  const hq = up(ladder.hq);
  const parentOf = (seat: string): string => {
    const parent = ladder.parentOf(seat);
    const s = up(seat);
    if (up(parent) !== hq || s === hq || s === next || s === 'CEO') return parent;
    return p.subCoordinators.has(s) || ladder.depthOf(s) === 2 ? next : parent;
  };
  return { ...ladder, parentOf };
}

/**
 * ② the bus line a sub-coordinator's status post becomes: `status` in its own bus space (`eln bus tail --space <seat>`), with
 * `upward-from-mail:<HQ>` so the HQ can still find it. The ledger root is the msg store's (`<root>/msg/messages.db`). Throws
 * when the bus refuses (the caller then posts the mail as addressed — never lost).
 */
export function postUpwardStatus(stateRoot: string, p: UpwardMailPolicy, m: { readonly from: string; readonly body: string; readonly refs?: readonly string[] | null }, space: string, nowMs?: number): string {
  /* eslint-disable-next-line @typescript-eslint/no-require-imports */
  const { busPost } = require('../../op-context-bus/bus.js') as typeof import('../../op-context-bus/bus.js');
  const refs = [...(m.refs ?? []), `upward-from-mail:${p.hq}`];
  const r = busPost(stateRoot, { type: 'status', from: up(m.from), body: redactSecretText(m.body).slice(0, 8_000), refs }, { space, ...(nowMs === undefined ? {} : { now: nowMs }) });
  return r.kind === 'posted' ? r.entry.id : r.id;
}

let ladderCached: { at: number; ladder: UpwardLadder } | null = null;

/** The live ladder (federation ladder ⊕ seat-roles) re-read every hand-routes.yaml `ladderCacheMinutes` · null under bun test (a test never reads it). */
export function liveUpwardLadder(): UpwardLadder | null {
  if (process.env.BUN_TEST !== undefined || process.env.NODE_ENV === 'test') return null;
  try {
    if (!ladderCached || Date.now() - ladderCached.at > readHandRoutes().ladderCacheMs) {
      /* eslint-disable-next-line @typescript-eslint/no-require-imports */
      const { loadFederationLadder } = require('../../msg/hand-raise-ladder.js') as typeof import('../../msg/hand-raise-ladder.js');
      const l = loadFederationLadder();
      ladderCached = { at: Date.now(), ladder: { parentOf: (s) => l.parentOf(s), depthOf: (s) => l.depthOf(s) } };
    }
    return ladderCached.ladder;
  } catch { return null; }
}
