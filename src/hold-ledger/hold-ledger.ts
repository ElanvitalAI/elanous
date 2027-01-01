// HOLD-AS-LEDGER-OBJECT (D1 · fed-ontology-bottleneck §4 · 0.3.38 P0 · 대표 rollout 11-27)
//
// S: on 11-26 a HOLD was a sentence in a mail. «TC HOLD freezes 16 hands», «OP HOLD freezes 5 hands» (rail 73 · 00:44
//    `eln fed snapshot --anomalies`); 244 mails in one night quoted a HOLD, and #178978 (one MOB-1 answer) was read as a
//    federation-wide ban for 13 h. A hand that cannot see a HOLD's scope, expiry or unlock condition safely picks «keep it».
// C: a HOLD had no id, no scope, no expiry and no unlock condition, so nobody could narrow it, lift it or prove it lapsed.
//    eln OP 00:1x refused to declare unregistered HOLDs void — they must be registered, and the unregistered ones surface
//    to OP after 30 min instead.
// Q: what is the smallest object that lets a hand, the judge-butler and the snapshot answer «does a HOLD cover this cell,
//    until when, and what lifts it»?
// A: HOLD = {id · owner seat · scope cells[] · reason · expiry · unlock condition}, kept as append-only events
//    (`add | narrow | lift | expire`) under `<state>/hold-ledger/events.jsonl` and folded on read. Expiry is mandatory
//    (default 2 h = DIRECTIVE_TTL_MS · a wildcard scope `*` is capped at 2 h · any HOLD at 24 h). A read at time t never
//    counts a HOLD whose expiry passed, and the sweep (`eln hold expire` · judge-butler body) writes the audit row.
//    Narrowing only narrows (cells ⊆ old · expiry ≤ old); widening is a new HOLD.
//    COORD-RIGHTS (CEO 11-27): narrow/lift = the owner · L0 · or a coordinator in the owner's scope (HQ ⊕ the owner's space
//    coordinator, from the federation ladder) — every change is one ledger event with `by` (the audit row).
//
// 세 얼굴: 관측 = `eln hold ls` ⊕ fed-state `hold:*` facts ⊕ the snapshot's hold-freeze rule (reads this ledger) ·
// 판단 근거 = {@link covers} / {@link frozenBy} / {@link unlockMet} (structured fields only, never body words) ·
// 수복과 인계 = expiry auto-lifts with an audit row; an unregistered broadcast HOLD older than 30 min becomes one OP card.
import { appendFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { DIRECTIVE_TTL_MS, STANDING_TTL_MS } from '../msg/directive-expiry.js';
import { loadRestrictionSnapshot, restrictionsFor } from '../kit/restriction-policy/restrictions.js';
import { readJsonlTailCached, type TailCursor } from '../kit/incremental-tail/index.js';

/** Pack path is resolved relative to the source module, not the caller's working directory. */
export const JUDGING_POLICY_PATH = fileURLToPath(new URL('../../graphs/policies/judging.yaml', import.meta.url));
export function holdDefaultTtlMs(policyPath = JUDGING_POLICY_PATH): number {
  const policy: unknown = parse(readFileSync(policyPath, 'utf8'));
  const ttlMinutes = (policy as { hold?: { ttl_min?: unknown } } | null)?.hold?.ttl_min;
  if (typeof ttlMinutes !== 'number' || !Number.isFinite(ttlMinutes) || !(ttlMinutes > 0) || ttlMinutes * 60_000 > STANDING_TTL_MS) {
    throw new Error(`invalid hold.ttl_min in ${policyPath}`);
  }
  return ttlMinutes * 60_000;
}
/** Legacy compatibility constant; new holds read the policy dynamically. */
export const HOLD_DEFAULT_TTL_MS = DIRECTIVE_TTL_MS;
/** A wildcard scope froze 16 hands on 11-26 — it may live at most one directive window. */
export const HOLD_WILDCARD_MAX_MS = DIRECTIVE_TTL_MS;
export const HOLD_MAX_TTL_MS = STANDING_TTL_MS;
/** eln OP 00:1x — an unregistered broadcast HOLD is not void; after 30 min it becomes OP's card. */
export const HOLD_UNREGISTERED_CARD_AFTER_MS = 30 * 60_000;
export const WILDCARD = '*';

export type HoldState = 'active' | 'lifted' | 'expired';
export interface Hold {
  readonly id: string;
  readonly owner: string;
  readonly cells: readonly string[];
  readonly reason: string;
  readonly unlock: string;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly expiresAt: string;
  readonly state: HoldState;
  /** The mail that first said it (a registered broadcast). */
  readonly sourceMsg?: number;
  /** JUD-LOOP-STANDARDS: the policy row a loop agent added it under (graphs/policies/judge-standards.yaml veto) — only such a
   *  HOLD may be added and lifted by a propose-only loop agent, and only by the agent that added it. */
  readonly policy?: string;
  /** HOLD-SAYS-WHAT-IT-STOPS: only the green signature waits. Assignment, hand recovery and supply go on. Absent = it stops everything. */
  readonly stops?: 'signature';
  readonly narrowed: number;
  readonly closedAt?: string;
  readonly closedBy?: string;
  readonly closeReason?: string;
}

export type HoldEvent =
  | { readonly at: string; readonly by: string; readonly op: 'add'; readonly id: string; readonly owner: string; readonly cells: readonly string[]; readonly reason: string; readonly unlock: string; readonly expiresAt: string; readonly sourceMsg?: number; readonly policy?: string; readonly stops?: 'signature' }
  | { readonly at: string; readonly by: string; readonly op: 'narrow'; readonly id: string; readonly stops?: 'signature'; readonly cells?: readonly string[]; readonly expiresAt?: string; readonly reason?: string }
  | { readonly at: string; readonly by: string; readonly op: 'lift' | 'expire'; readonly id: string; readonly reason: string };

const up = (s: string): string => s.trim().toUpperCase();
const normCells = (cells: readonly string[]): string[] => {
  const out = [...new Set(cells.flatMap(c => c.split(',')).map(c => c.trim()).filter(Boolean).map(c => (c === WILDCARD ? c : c.toUpperCase())))];
  return out.includes(WILDCARD) ? [WILDCARD] : out.sort();
};

/** Pure: fold events into holds (insertion order). A HOLD whose expiry passed at `now` reads `expired` even before the sweep. */
export function foldHolds(events: readonly HoldEvent[], now?: Date): Hold[] {
  const byId = new Map<string, Hold>();
  for (const e of events) {
    if (e.op === 'add') {
      if (byId.has(e.id)) continue;
      byId.set(e.id, { id: e.id, owner: up(e.owner), cells: normCells(e.cells), reason: e.reason, unlock: e.unlock, createdAt: e.at, createdBy: up(e.by),
        expiresAt: e.expiresAt, state: 'active', narrowed: 0, ...(e.sourceMsg ? { sourceMsg: e.sourceMsg } : {}), ...(e.policy ? { policy: e.policy } : {}), ...(e.stops ? { stops: e.stops } : {}) });
      continue;
    }
    const h = byId.get(e.id);
    if (!h || h.state !== 'active') continue;
    if (e.op === 'narrow') byId.set(e.id, { ...h, ...(e.cells ? { cells: normCells(e.cells) } : {}), ...(e.expiresAt ? { expiresAt: e.expiresAt } : {}), ...(e.stops ? { stops: e.stops } : {}), narrowed: h.narrowed + 1 });
    else byId.set(e.id, { ...h, state: e.op === 'lift' ? 'lifted' : 'expired', closedAt: e.at, closedBy: up(e.by), closeReason: e.reason });
  }
  const t = now?.getTime();
  return [...byId.values()].map(h => (t !== undefined && h.state === 'active' && Date.parse(h.expiresAt) <= t
    ? { ...h, state: 'expired' as const, closedAt: h.expiresAt, closedBy: 'EXPIRY', closeReason: `expiry ${h.expiresAt} passed` } : h));
}

export const isActive = (h: Hold, now: Date): boolean => h.state === 'active' && Date.parse(h.expiresAt) > now.getTime();
export const activeHolds = (holds: readonly Hold[], now: Date): Hold[] => holds.filter(h => isActive(h, now));

/** Does `hold` cover `cell` at `now`? Wildcard covers every cell. */
export function covers(hold: Hold, cell: string, now: Date): boolean {
  if (!isActive(hold, now)) return false;
  return hold.cells.includes(WILDCARD) || hold.cells.includes(up(cell));
}

export function holdsCovering(holds: readonly Hold[], cell: string, now: Date): Hold[] {
  return holds.filter(h => covers(h, cell, now));
}

/** SUPERVISORS-EXECUTE-NOT-PROPOSE: the HOLD a loop agent's own act on `target` waits for — a wildcard HOLD, or one naming the
 *  target's cell («<CELL>» · «<CELL>@<SEAT>»; a lane / PR target names no cell, so only a wildcard holds it) · null = free.
 *  A HOLD that stops only the signature is not one of them: the judge reads it through {@link holdsCovering}. */
export function holdOverTarget(holds: readonly Hold[], target: string, now: Date): Hold | null {
  const cell = /^([A-Z0-9][A-Z0-9._-]*)(?:@[A-Za-z0-9._-]+)?$/u.exec(target.trim())?.[1] ?? null;
  return activeHolds(holds, now).find(h => h.stops !== 'signature' && (h.cells.includes(WILDCARD) || (cell !== null && h.cells.includes(cell)))) ?? null;
}

// ── unlock conditions (structured; anything else is free text and only the expiry lifts it) ─────────────────────────

export type Unlock = { kind: 'merged'; pr: number } | { kind: 'green'; cell: string } | { kind: 'stamped' } | { kind: 'text'; text: string };
/** Recognize merged, green and stamped conditions; other text waits for expiry. */
export function parseUnlock(raw: string): Unlock {
  const t = raw.trim();
  if (t === 'stamped') return { kind: 'stamped' };
  const m = /^merged:#?(\d{1,7})$/iu.exec(t);
  if (m) return { kind: 'merged', pr: Number(m[1]) };
  const g = /^green:([A-Za-z0-9][\w.-]*)$/u.exec(t);
  if (g) return { kind: 'green', cell: g[1]!.toUpperCase() };
  return { kind: 'text', text: t };
}
export function unlockMet(hold: Hold, facts: { merged: ReadonlySet<number>; green: ReadonlySet<string> }): string | null {
  const u = parseUnlock(hold.unlock);
  if (u.kind === 'merged' && facts.merged.has(u.pr)) return `unlock met: #${u.pr} merged`;
  if (u.kind === 'green' && facts.green.has(u.cell)) return `unlock met: ${u.cell} green`;
  return null;
}

// ── frozen hands (blocks × ledger) ──────────────────────────────────────────────────────────────────────────────────

export interface HoldBlock { readonly by: string; readonly on: string | null; readonly cell: string; readonly reason: string; readonly at: string }
export interface FrozenRow { readonly hold: Hold; readonly hands: readonly string[]; readonly cells: readonly string[] }
/**
 * Pure: which hands each active HOLD freezes — a recent block that waits on the HOLD's owner (or cites its id) on a cell the
 * HOLD covers. Blocks that wait on a seat with no covering registered HOLD are returned under `unregistered` (by seat).
 */
export function frozenBy(holds: readonly Hold[], blocks: readonly HoldBlock[], now: Date, windowMs = 60 * 60_000): { frozen: FrozenRow[]; unregistered: Map<string, string[]> } {
  const active = activeHolds(holds, now);
  const latest = new Map<string, HoldBlock>();
  for (const b of blocks) {
    const t = Date.parse(b.at);
    if (!Number.isFinite(t) || now.getTime() - t > windowMs) continue;
    const prev = latest.get(up(b.by));
    if (!prev || Date.parse(prev.at) <= t) latest.set(up(b.by), b);
  }
  const rows = new Map<string, { hands: Set<string>; cells: Set<string> }>();
  const unregistered = new Map<string, string[]>();
  for (const b of latest.values()) {
    const on = up(b.on ?? '');
    // every covering HOLD counts the hand (overlapping HOLDs each keep their frozen count and their narrowing decision)
    const hits = active.filter(h => (h.owner === on || b.reason.includes(h.id)) && covers(h, b.cell, now));
    for (const hit of hits) {
      const r = rows.get(hit.id) ?? { hands: new Set<string>(), cells: new Set<string>() };
      r.hands.add(up(b.by)); r.cells.add(up(b.cell)); rows.set(hit.id, r);
    }
    if (!hits.length && on) unregistered.set(on, [...(unregistered.get(on) ?? []), up(b.by)].sort());
  }
  const frozen = active.filter(h => rows.has(h.id)).map(h => ({ hold: h, hands: [...rows.get(h.id)!.hands].sort(), cells: [...rows.get(h.id)!.cells].sort() }))
    .sort((a, b) => b.hands.length - a.hands.length || a.hold.id.localeCompare(b.hold.id));
  return { frozen, unregistered };
}

// ── store ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const holdHome = (stateRoot: string): string => join(stateRoot, 'hold-ledger');
export const holdEventsPath = (stateRoot: string): string => join(holdHome(stateRoot), 'events.jsonl');

const holdTailCache = new Map<string, TailCursor<HoldEvent>>();
const decodeHoldEvent = (line: string): HoldEvent | null => {
  if (!line.trim()) return null;
  try { return JSON.parse(line) as HoldEvent; } catch { return null; }
};

export function readHoldEvents(stateRoot: string): HoldEvent[] {
  return readJsonlTailCached(holdTailCache, holdEventsPath(stateRoot), { decode: decodeHoldEvent, decodeTrailing: decodeHoldEvent }).rows.slice();
}
export function readHolds(stateRoot: string, now: Date = new Date()): Hold[] { return foldHolds(readHoldEvents(stateRoot), now); }

/** One writer at a time (mkdir is atomic); a lock older than 30 s is a crashed writer and is taken over. */
function withLock<T>(stateRoot: string, fn: () => T): T {
  mkdirSync(holdHome(stateRoot), { recursive: true });
  const lock = join(holdHome(stateRoot), '.lock');
  const deadline = Date.now() + 5_000;
  for (;;) {
    try { mkdirSync(lock); break; } catch {
      try { const { statSync } = require('node:fs') as typeof import('node:fs'); if (Date.now() - statSync(lock).mtimeMs > 30_000) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
      if (Date.now() > deadline) throw new Error('hold ledger busy (lock held > 5 s) — retry');
      Bun.sleepSync(25);
    }
  }
  try { return fn(); } finally { rmSync(lock, { recursive: true, force: true }); }
}

function append(stateRoot: string, e: HoldEvent, fact?: (e: HoldEvent) => void): void {
  appendFileSync(holdEventsPath(stateRoot), `${JSON.stringify(e)}\n`);
  try { fact?.(e); } catch { /* fail-open */ }
}

/** fed-state attribution (fail-open): every ledger change is a typed `hold` fact. */
function defaultFact(e: HoldEvent): void {
  const { recordFact } = require('../fed-state/ledger.js') as typeof import('../fed-state/ledger.js');
  recordFact({ type: 'hold', seat: up(e.by), state: e.op === 'add' ? 'add' : e.op, ref: e.id, ...(e.op === 'add' ? { to: up(e.owner), kind: e.cells.join(',') } : {}),
    decidedBy: up(e.by), source: 'hold-ledger' });
}

export interface HoldWriteOpts {
  now?: Date; fact?: ((e: HoldEvent) => void) | null;
  /** Override for an isolated policy pack, e.g. simulation. */
  judgingPolicyPath?: string;
  /** COORD-RIGHTS: the coordinators whose scope holds this owner seat (default: the live federation ladder). */
  coordinatorsOf?: (owner: string) => readonly string[];
}
/**
 * COORD-RIGHTS (CEO 11-27 08:0x «HOLD 는 범위 안 조율자 누구나 풀기»): the coordinators in scope of a HOLD owner — the HQ
 * coordinator and the space coordinator(s) whose space lists the owner seat. Any lookup failure = none (owner/L0 only).
 */
export function ladderCoordinatorsOf(owner: string): readonly string[] {
  try {
    const { loadFederationLadder } = require('../msg/hand-raise-ladder.js') as typeof import('../msg/hand-raise-ladder.js');
    const ladder = loadFederationLadder();
    const parent = up(ladder.parentOf(owner));
    return [...new Set([up(ladder.hq), ...(ladder.depthOf(parent) === 2 ? [parent] : [])])];
  } catch { return []; }
}
const factOf = (o: HoldWriteOpts) => (o.fact === null ? undefined : o.fact ?? defaultFact);

/** Seats that may change a HOLD they do not own (the L0 judge, HQ, the CEO copy). The judge-butler is NOT one — it only proposes and expires. */
export const HOLD_L0 = new Set(['JUD', 'OP', 'DIRECTOR', 'CLAUDE-OP', 'CEO']);
/** Loop agents that only propose and expire — never add, narrow or lift (checked BEFORE ownership: owning a HOLD grants nothing).
 *  JUD-LOOP-STANDARDS: the one exception is a HOLD it added under a named policy row (`policy`) — that one it may lift itself. */
export const HOLD_PROPOSE_ONLY = new Set(['JUDGE-BUTLER']);
/** JUDGE-BUTLER-RIGHTS (대표 12-01 10:3x · JUD 탭 0): the loop agent that took over a retired seat's work changes that seat's HOLDs —
 *  except a security HOLD (a veto policy row or a security reason · OP decides · judge-standards.yaml rights deny security-hold-lift). */
export const HOLD_SUCCESSOR_OF: Readonly<Record<string, string>> = { 'JUDGE-BUTLER': 'JUD' };
/** A security HOLD — the veto policy row (judge-standards.yaml#veto) or a reason that names security-4 / 보안. */
export const isSecurityHold = (hold: Pick<Hold, 'policy' | 'reason'>): boolean => (hold.policy ?? '').endsWith('#veto') || /보안|security/iu.test(hold.reason);
/** A HOLD on money, seats, keys, security or a person's word stops more than a signature, so it never takes the mark. */
export const maySignatureOnly = (hold: Pick<Hold, 'cells' | 'reason' | 'unlock' | 'policy'>): boolean =>
  !hold.cells.includes(WILDCARD) && !isSecurityHold(hold)
  && !/보안|security|돈|비용|결제|예산|좌석|열쇠|(?<![가-힣])키|비밀|사람|대표|👑|\bCEO\b|\bkeys?\b|money|budget|spend|payment|seat|secret|credential|password|person|human/iu.test(`${hold.reason} ${hold.unlock}`);
const mayEndWhenStamped = (hold: Hold): boolean => maySignatureOnly(hold)
  && !/삭제|고객|delete|delet|destroy|purge|wipe|customer|client/iu.test(`${hold.reason} ${hold.unlock}`);
export const mayChange = (hold: Hold, by: string, coordinatorsOf?: (owner: string) => readonly string[]): boolean => HOLD_PROPOSE_ONLY.has(up(by))
  ? (Boolean(hold.policy) && hold.createdBy === up(by)) || (HOLD_SUCCESSOR_OF[up(by)] === hold.owner && !isSecurityHold(hold))
  : (up(by) === hold.owner || HOLD_L0.has(up(by)) || inScope(hold, by, coordinatorsOf));
function inScope(hold: Hold, by: string, coordinatorsOf?: (owner: string) => readonly string[]): boolean {
  if (!coordinatorsOf) return false;
  try { return coordinatorsOf(hold.owner).map(up).includes(up(by)); } catch { return false; }
}

export function parseTtl(raw: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*(m|h|d)$/iu.exec(raw.trim());
  if (!m) throw new Error(`expiry must look like 30m · 2h · 1d (got ${raw})`);
  return Math.round(Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2]!.toLowerCase() as 'm' | 'h' | 'd']);
}

export interface AddInput { owner: string; cells: readonly string[]; reason: string; unlock: string; ttlMs?: number; sourceMsg?: number; by: string;
  /** JUD-LOOP-STANDARDS: the policy row (file#row) a propose-only loop agent adds it under — required for that agent, never a wildcard. */
  policy?: string;
  /** Only the signature waits. Kept off (the HOLD stops everything) where {@link maySignatureOnly} says no. */
  stops?: 'signature' }
export function addHold(stateRoot: string, input: AddInput, opts: HoldWriteOpts = {}): Hold {
  const now = opts.now ?? new Date();
  const cells = normCells(input.cells);
  if (!cells.length) throw new Error('a HOLD needs a scope — --cells A,B (or * for everything the owner leads, capped at 2h)');
  if (!input.reason.trim()) throw new Error('a HOLD needs --reason');
  if (!input.unlock.trim()) throw new Error('a HOLD needs --unlock (merged:#N · green:CELL · or one line saying what lifts it)');
  if (!up(input.owner)) throw new Error('a HOLD needs --owner');
  if (HOLD_PROPOSE_ONLY.has(up(input.owner))) throw new Error(`${up(input.owner)} only proposes and expires HOLDs — it never owns one`);
  if (HOLD_PROPOSE_ONLY.has(up(input.by)) && (!input.policy?.trim() || cells.includes(WILDCARD))) throw new Error(`${up(input.by)} only proposes and expires HOLDs — the owner or JUD adds them (a named policy row on named cells is the one exception)`);
  const want = input.ttlMs ?? holdDefaultTtlMs(opts.judgingPolicyPath);
  if (!(want > 0)) throw new Error('expiry must be positive');
  const ttl = Math.min(want, cells.includes(WILDCARD) ? HOLD_WILDCARD_MAX_MS : HOLD_MAX_TTL_MS);
  return withLock(stateRoot, () => {
    const events = readHoldEvents(stateRoot);
    const n = events.filter(e => e.op === 'add').length + 1;
    const id = `H-${n}`;
    const e: HoldEvent = { at: now.toISOString(), by: up(input.by), op: 'add', id, owner: up(input.owner), cells, reason: input.reason.trim(), unlock: input.unlock.trim(),
      expiresAt: new Date(now.getTime() + ttl).toISOString(), ...(input.sourceMsg ? { sourceMsg: input.sourceMsg } : {}), ...(input.policy?.trim() ? { policy: input.policy.trim() } : {}),
      ...(input.stops && maySignatureOnly({ cells, reason: input.reason, unlock: input.unlock, policy: input.policy }) ? { stops: input.stops } : {}) };
    append(stateRoot, e, factOf(opts));
    return foldHolds([...events, e], now).find(h => h.id === id)!;
  });
}

function current(stateRoot: string, id: string, now: Date): Hold {
  const h = readHolds(stateRoot, now).find(x => x.id === up(id) || x.id === id);
  if (!h) throw new Error(`no HOLD ${id} — eln hold ls --all`);
  if (h.state !== 'active') throw new Error(`HOLD ${h.id} is already ${h.state}${h.closeReason ? ` (${h.closeReason})` : ''}`);
  return h;
}

/** Narrow scope, expiry and/or what it stops. Only narrows: cells ⊆ old (a wildcard narrows to anything) · expiry ≤ old · everything → the signature. */
export function narrowHold(stateRoot: string, id: string, input: { cells?: readonly string[]; ttlMs?: number; stops?: 'signature'; by: string; reason?: string }, opts: HoldWriteOpts = {}): Hold {
  const now = opts.now ?? new Date();
  return withLock(stateRoot, () => {
    const h = current(stateRoot, id, now);
    if (!mayChange(h, input.by, opts.coordinatorsOf ?? ladderCoordinatorsOf)) throw new Error(`HOLD ${h.id} belongs to ${h.owner} — only the owner, a coordinator in its scope or ${[...HOLD_L0].join('/')} may narrow it (the judge-butler proposes)`);
    const cells = input.cells ? normCells(input.cells) : undefined;
    if (cells && !cells.length) throw new Error('narrow to at least one cell — or eln hold lift');
    if (cells && !h.cells.includes(WILDCARD) && (cells.includes(WILDCARD) || cells.some(c => !h.cells.includes(c)))) throw new Error(`narrow only narrows — ${cells.join(',')} is not inside ${h.cells.join(',')} (widening = a new HOLD)`);
    const expiresAt = input.ttlMs !== undefined ? new Date(now.getTime() + input.ttlMs).toISOString() : undefined;
    if (expiresAt && Date.parse(expiresAt) > Date.parse(h.expiresAt)) throw new Error(`narrow only shortens — ${expiresAt} is after ${h.expiresAt}`);
    if (input.stops && !maySignatureOnly(h)) throw new Error(`HOLD ${h.id} is about everything, money, keys, security or a person's word — it stops more than a signature`);
    if (!cells && !expiresAt && !input.stops) throw new Error('narrow needs --cells, --expires or --stops signature');
    const e: HoldEvent = { at: now.toISOString(), by: up(input.by), op: 'narrow', id: h.id, ...(cells ? { cells } : {}), ...(expiresAt ? { expiresAt } : {}), ...(input.stops ? { stops: input.stops } : {}), ...(input.reason ? { reason: input.reason } : {}) };
    append(stateRoot, e, factOf(opts));
    return foldHolds([...readHoldEvents(stateRoot)], now).find(x => x.id === h.id)!;
  });
}

export function liftHold(stateRoot: string, id: string, input: { by: string; reason: string }, opts: HoldWriteOpts = {}): Hold {
  const now = opts.now ?? new Date();
  if (!input.reason.trim()) throw new Error('lift needs --reason');
  return withLock(stateRoot, () => {
    const h = current(stateRoot, id, now);
    if (!mayChange(h, input.by, opts.coordinatorsOf ?? ladderCoordinatorsOf)) throw new Error(`HOLD ${h.id} belongs to ${h.owner} — only the owner, a coordinator in its scope or ${[...HOLD_L0].join('/')} may lift it`);
    append(stateRoot, { at: now.toISOString(), by: up(input.by), op: 'lift', id: h.id, reason: input.reason.trim() }, factOf(opts));
    return foldHolds(readHoldEvents(stateRoot), now).find(x => x.id === h.id)!;
  });
}

/** `revive` = triggers the HOLD paused (unlock `revive-triggers:a,b`) — the sweep's caller revives exactly these (DR-RAIL-FREEZE-TTL). */
export interface ExpireRow { readonly id: string; readonly owner: string; readonly reason: string; readonly audit: string; readonly revive?: readonly string[] }

/** DR-RAIL-FREEZE-TTL: a HOLD that paused triggers names them in its unlock — `revive-triggers:<id,id>` (anything after « · » is text). */
export function reviveTriggersOf(unlock: string): string[] {
  const head = unlock.trim().split(/\s+/u)[0] ?? '';                       // the list is the whole first token — no partial lists
  const m = /^revive-triggers:([A-Za-z0-9][\w.-]*(?:,[A-Za-z0-9][\w.-]*)*)$/u.exec(head);
  return m ? m[1]!.split(',') : [];
}
/**
 * Expire due holds and release individually stamped cells with ledger events.
 * Already-closed holds are skipped; `dryRun` reports without writing.
 */
export function expireDue(stateRoot: string, input: { by: string; unlockFacts?: { merged: ReadonlySet<number>; green: ReadonlySet<string>; stamped?: ReadonlyMap<string, number> }; dryRun?: boolean }, opts: HoldWriteOpts = {}): ExpireRow[] {
  const now = opts.now ?? new Date();
  const run = (): ExpireRow[] => {
    const raw = foldHolds(readHoldEvents(stateRoot)); // no `now`: still-open rows whose time passed are what we close
    const out: ExpireRow[] = [];
    for (const h of raw) {
      if (h.state !== 'active') continue;
      const why = Date.parse(h.expiresAt) <= now.getTime() ? `expiry ${h.expiresAt} passed` : input.unlockFacts ? unlockMet(h, input.unlockFacts) : null;
      if (!why && parseUnlock(h.unlock).kind === 'stamped' && mayEndWhenStamped(h)) {
        let cells = [...h.cells];
        for (const cell of h.cells) {
          const count = input.unlockFacts?.stamped?.get(cell);
          if (!count || !Number.isSafeInteger(count) || count < 1) continue;
          cells = cells.filter(c => c !== cell);
          const reason = `stamped: ${cell}, ${count} rows answered`;
          const op = cells.length ? 'narrow' : 'lift';
          if (!input.dryRun) append(stateRoot, { at: now.toISOString(), by: up(input.by), op, id: h.id, ...(op === 'narrow' ? { cells } : {}), reason } as HoldEvent, factOf(opts));
          out.push({ id: h.id, owner: h.owner, reason, audit: `${now.toISOString()} hold ${h.id} ${op}: ${reason}` });
        }
        continue;
      }
      if (!why) continue;
      const audit = `${now.toISOString()} hold ${h.id} (${h.owner} · ${h.cells.join(',')}) auto-lifted by ${up(input.by)} — ${why}`;
      if (!input.dryRun) append(stateRoot, { at: now.toISOString(), by: up(input.by), op: 'expire', id: h.id, reason: why }, factOf(opts));
      const revive = reviveTriggersOf(h.unlock);
      out.push({ id: h.id, owner: h.owner, reason: why, audit, ...(revive.length ? { revive } : {}) });
    }
    return out;
  };
  return input.dryRun ? run() : withLock(stateRoot, run);
}

// ── unregistered broadcast HOLDs → one OP card after 30 min (eln OP 00:1x: not void) ─────────────────────────────────

export interface BroadcastIn { readonly coordinator: string; readonly msgId: number; readonly at: string; readonly frozen: readonly string[]; readonly scoped: boolean; readonly body: string }
export interface UnregisteredCard { readonly msgId: number; readonly coordinator: string; readonly key: string; readonly body: string }
/** Pure: unscoped coordinator broadcasts with frozen hands, ≥ 30 min old, that no ledger HOLD registered (`sourceMsg`). */
export function unregisteredCards(broadcasts: readonly BroadcastIn[], holds: readonly Hold[], nowMs: number): UnregisteredCard[] {
  const registered = new Set(holds.map(h => h.sourceMsg).filter((m): m is number => typeof m === 'number'));
  return broadcasts
    .filter(b => !b.scoped && b.frozen.length > 0 && !registered.has(b.msgId) && nowMs - Date.parse(b.at) >= HOLD_UNREGISTERED_CARD_AFTER_MS)
    .map(b => ({ msgId: b.msgId, coordinator: up(b.coordinator), key: `hold-unregistered:${b.msgId}`,
      body: `[HOLD 미등록 · ${Math.floor((nowMs - Date.parse(b.at)) / 60_000)}분] ${up(b.coordinator)} #${b.msgId} freezes ${b.frozen.length} hands (${b.frozen.slice(0, 6).join(',')}${b.frozen.length > 6 ? ',…' : ''}) with no cells · no expiry — «${b.body.slice(0, 80)}». `
        + `Register it (not void): eln hold add --owner ${up(b.coordinator)} --cells <cells> --expires 2h --unlock '<what lifts it>' --from-msg ${b.msgId} — or the owner tells the hands it is lifted.` }));
}

export function renderHold(h: Hold, now: Date): string {
  const left = Math.round((Date.parse(h.expiresAt) - now.getTime()) / 60_000);
  const life = h.state === 'active' ? `expires ${h.expiresAt} (${left}m)` : `${h.state} ${h.closedAt ?? ''} by ${h.closedBy ?? '?'} — ${h.closeReason ?? ''}`;
  return `${h.id}\t${h.owner}\t${h.cells.join(',')}\t${life}${h.stops ? '\tstops: signature only' : ''}\tunlock: ${h.unlock}\treason: ${h.reason}${h.sourceMsg ? `\tfrom #${h.sourceMsg}` : ''}`;
}

export const namedByHold = (holds: readonly Hold[], cell: string, now: Date): boolean =>
  holds.some(h => h.state === 'active' && Date.parse(h.expiresAt) > now.getTime() && h.cells.includes(cell.toUpperCase()));

/** What keeps `hand` from signing this cell now, a HOLD or a reservation · null = nothing. A round of the judge reads both lists once, at its start:
 *  on 1 January 2027 two cells were signed by a round that had begun before their HOLD was placed, so they are read again at the moment of writing.
 *  A list that cannot be read throws: nothing is signed on it. */
export function signStopNow(stateRoot: string, policyPath: string, cell: string, hand: string, now = new Date()): string | null {
  const hold = readHolds(stateRoot, now).find(h => namedByHold([h], cell, now));
  if (hold) return `${hold.id} (${hold.reason})`;
  const reserved = restrictionsFor(loadRestrictionSnapshot(policyPath, { stateRoot }).restrictions, { cell, hand }, now)[0];
  return reserved ? `${reserved.id} (${reserved.reason})` : null;
}
