// kit/elan-organ/act-doors — TC-ACT-DOORS (내부 문서 `TC-SUPER-ELAN` §4.4 · §6 T3 · crown 12-17 03:0x «TC 는 행동 몸이 없어 처방이
// 증발한다»): the doors a coordinator organ runs ITSELF (coordinator-authority.yaml `mode: act` = ELAN-ACTION-LADDER L2 · reversible).
//
// S: every TC decision was `mode: prescribe` — TC wrote rows for others and moved nothing; 631 TC-MAIL cells sat yellow because the
//    only «close» door was a row addressed to TC itself.
// C: an act door needs a contract the organ cannot skip: an undo written BEFORE the act, an hourly cap, a machine verify.
// A: one shared runner. A door = coordinator-authority.yaml decisions.<id> with mode act ⊕ door ⊕ per_hour_max ⊕ undo ⊕ verify (a
//    machine probe / KPI predicate). runActDoor: refuse a non-act door · cap by the organ's own act ledger (last hour) · write the
//    undo file (the exact reopen list) · run the port per item · one act row per item (actor = the organ · act receipt) · the
//    door's verify on the row. Doors: `mail-drain` (A1 — a TC-MAIL cell filed from a machine sender's mail closes to its incident
//    lane · the rest stay) · `close` (A6 — named dead/duplicate cells close with a reason) · `decompose` (A5 — a needs-decompose
//    goal goes through the captain decompose port).
//
// 세 얼굴: 관측 = <state>/elan/organs/<organ>/acts.jsonl ⊕ undo/<door>-<at>.json / 판단 근거 = coordinator-authority.yaml decisions ⊕
//   mail_route.machine_senders / 수복과 인계 = undo file → `eln release checklist set <id> --status yellow` per line · a port failure
//   is a row with ok false and its reason (the child's own stderr line) · REFUSAL-MEMORY (12-17 13:1x · OP P0 «같은 거절 무한 재시도»):
//   an item the door refused in the last hour is not tried again that hour, and a door that refused per_hour_max items in the last
//   hour stops for the hour (breaker) — 12-17 02:10–04:10Z TC ran 2,798 mail-drain acts, every one refused, the same 4 cells 48 times.
import { organId } from '../../loop-agent/organ-id.js';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';

import { judgeGuards } from './judge-caps.js';
const AUTHORITY = join(import.meta.dir, '../../../graphs/policies/coordinator-authority.yaml');
const HOUR_MS = 3_600_000; // not-policy: «per hour» = 60 min

export interface ActDoor { readonly ceiling?: number; readonly id: string; readonly door: string; readonly perHourMax: number; readonly undo: string; readonly verify: string;
  /** REFUSED-THREE-TIMES-STOPS: the same refusal this many times inside hold_h ends the door's tries, and `to` is the owner it is handed to */
  readonly refusalStop?: { readonly after: number; readonly holdH: number; readonly to: string } }
/** Why a door stopped: the door's own refusal, how often, since when, how many items wait, and who can act on them. */
export interface DoorStop { readonly door: string; readonly reason: string; readonly count: number; readonly since: string; readonly waiting: number; readonly to: string; readonly sample: readonly string[] }
/** The cards about stopped doors: `at` = when the stop was seen, `card` = its text while it has not gone out. Written by the organ's tick. */
type StopCards = Record<string, { at: string; card?: string }>;
const stopCardsPath = (stateRoot: string, organ: string): string => join(dirname(actsPath(stateRoot, organ)), 'stop-cards.json');
const readStopCards = (p: string): StopCards => { try { return JSON.parse(readFileSync(p, 'utf8')) as StopCards; } catch { return {}; } };
const writeStopCards = (p: string, cards: StopCards): void => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(cards)); };
/** One card for one stop: a stop already seen since the first of the refusals that hold the door is not written again. */
export function keepStopCard(stateRoot: string, organ: string, stop: DoorStop, card: string, now: Date): void {
  const p = stopCardsPath(stateRoot, organ), cards = readStopCards(p);
  if (!((cards[stop.door]?.at ?? '') >= stop.since)) writeStopCards(p, { ...cards, [stop.door]: { at: now.toISOString(), card } });
}
/** Sends what has not gone out, also on a tick with nothing to do. A post that fails leaves its card for the next tick. */
export function sendStopCards(stateRoot: string, organ: string, post: (card: string, door: string) => boolean): void {
  const p = stopCardsPath(stateRoot, organ), cards = readStopCards(p);
  for (const [door, c] of Object.entries(cards)) if (c.card) { let sent = false; try { sent = post(c.card, door); } catch { /* the next tick */ } if (sent) { cards[door] = { at: c.at }; writeStopCards(p, cards); } }
}
export interface ActItem { readonly id: string; readonly why: string; /** the board coordinate the undo needs (r1 m3) */ readonly version?: string }
export interface ActPort {
  /** run the door on one item · true = done · throws / false = not done (the row keeps the reason) · { ok, detail } = the door's own
   *  refusal line (REFUSAL-MEMORY: the row names why, not only «door refused») */
  run(door: string, item: ActItem): boolean | { readonly ok: boolean; readonly detail?: string; readonly transient?: boolean };
}
export interface ActRow { readonly kind: 'act'; readonly organ: string; readonly door: string; readonly item: string; readonly ok: boolean; readonly why: string; readonly verify: string; readonly undo: string; readonly at: string; readonly version?: string;
  /** REFUSAL-MEMORY: a thrown port / a timeout or signal (no exit code) — not remembered (the next tick retries) · still counts for the breaker */
  readonly transient?: true }

/** The organ's act doors (mode: act) from coordinator-authority.yaml · a door without undo or a machine verify is left out (never act). */
export function loadActDoors(organ: string, path = AUTHORITY, scope = organ, demand?: number): ActDoor[] {
  return readActDoors(organ, path, scope, demand).doors;
}

const toldLeftOut = new Set<string>();
/** One row that cannot be read never takes the other doors with it (12-23: BRD's row stopped every TC door). It is left out, its reason is
 *  in `leftOut`, and it is said once per process. An unreadable file still throws: then no door is known. */
export function readActDoors(organ: string, path = AUTHORITY, scope = organ, demand?: number): { doors: ActDoor[]; leftOut: { id: string; why: string }[] } {
  const { parse } = require('yaml') as typeof import('yaml');
  const doc = parse(readFileSync(path, 'utf8')) as { organs?: Record<string, { decisions?: Record<string, Record<string, unknown>> }> };
  const out: ActDoor[] = [], leftOut: { id: string; why: string }[] = [];
  for (const [id, d] of Object.entries(doc.organs?.[scope]?.decisions ?? {})) {
    try {
      if (d.mode !== 'act') continue;
      if (scope !== organ && d.owner !== organ) continue;
      const guard = (n: unknown) => typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
      const ceiling = d.owner === 'RUN-DOCTOR' ? guard(d.per_hour_ceiling) : undefined;
      const per = ceiling === undefined ? judgeGuards(d)?.floor ?? d.per_hour_max : Math.min(ceiling, guard(d.per_hour_floor)); const undo = d.undo; const verify = d.verify; const door = d.door;
      if (typeof per !== 'number' || !(per >= 0) || typeof undo !== 'string' || !undo || typeof verify !== 'string' || !/^(?:probe:[a-z][a-z0-9-]*:\S|kpi:[A-Za-z_][\w.:-]*\s*(?:<=|>=|==|<|>)\s*-?\d|[A-Za-z_][\w.]*\s*(?:<=|>=|==|<|>|\smeasured))/u.test(verify) || typeof door !== 'string' || !door.trim())
        throw new Error(`coordinator-authority.yaml organs.${organ}.decisions.${id}: an act door needs door · per_hour_max · undo · a machine verify`);
      // TRAIN-MANAGER-ACT-BODY: organs.<organ>.decisions also holds the act doors its sub-coordinators own (self-breach levers ·
      // owner TRAIN-MANAGER / JUDGE-BUTLER) — validated here alike, but the organ runs only the doors it owns itself
      if (typeof d.owner === 'string' && organId(d.owner) !== organId(organ)) continue;
      let cap = per;
      if (demand !== undefined) {
        if (!Number.isSafeInteger(d.floor) || !Number.isFinite(d.per_fail) || !Number.isSafeInteger(per)) throw new Error(`Invalid demand cap for ${id}`);
        cap = Math.min(per, Math.max(0, Number(d.floor), Math.ceil(demand * Number(d.per_fail))));
      }
      const rs = d.refusal_stop as { after?: unknown; hold_h?: unknown; to?: unknown } | undefined;
      if (rs && !(Number.isSafeInteger(rs.after) && Number(rs.after) > 0 && Number.isFinite(rs.hold_h) && Number(rs.hold_h) > 0 && typeof rs.to === 'string' && rs.to)) throw new Error(`coordinator-authority.yaml organs.${organ}.decisions.${id}.refusal_stop: after, hold_h and to are required`);
      out.push({ id, door, perHourMax: cap, undo, verify, ...(ceiling === undefined ? {} : { ceiling }), ...(rs ? { refusalStop: { after: Number(rs.after), holdH: Number(rs.hold_h), to: String(rs.to) } } : {}) });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      leftOut.push({ id, why });
      if (!toldLeftOut.has(why)) { toldLeftOut.add(why); console.error(`act door left out: ${why}`); }
    }
  }
  return { doors: out, leftOut };
}

export const actsPath = (stateRoot: string, organ: string): string => join(stateRoot, 'elan', 'organs', organ, 'acts.jsonl');
/** The act ledger · absent = none · a torn / corrupt line = throw (r1 should: an unreadable ledger never frees the hourly room). */
export const readActs = (p: string): ActRow[] => (existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as ActRow) : []);
// r1c m2: an OS advisory lock (flock · the kernel drops it when the holder dies) — no owner file, no reclaim, nothing to race. The lock
// file is never unlinked (a replacement inode would let two holders lock different files). Same helper shape as auth/setup-link-tokens.
type Flock = (fd: number, op: number) => number;
let flockFn: Flock | null | undefined;
function osFlock(): Flock | null {
  if (flockFn !== undefined) return flockFn;
  if (process.platform === 'win32') return (flockFn = null);
  const { dlopen, FFIType } = require('bun:ffi') as typeof import('bun:ffi');
  const lib = dlopen(process.platform === 'darwin' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6', { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } });
  return (flockFn = lib.symbols.flock as Flock);
}
const LOCK_EX = 2; const LOCK_NB = 4; const LOCK_UN = 8; // not-policy: flock(2) constants
/** One holder per organ door at a time (count → act → record is one critical section) · busy (or no OS lock on this platform) = null. */
function withActLock<T>(dir: string, door: string, f: () => T): T | null {
  mkdirSync(dir, { recursive: true });
  const flock = osFlock();
  if (!flock) return null;   // no OS lock here (Windows) — an act door never runs unlocked
  const fd = openSync(join(dir, `.${door}.lock`), 'a');
  try {
    if (flock(fd, LOCK_EX | LOCK_NB) !== 0) return null;
    try { return f(); } finally { flock(fd, LOCK_UN); }
  } finally { closeSync(fd); }
}

/** Run one act door on items (capped by the organ's own act rows in the last hour) · the undo file is written before any act. */
export function runActDoor(o: { readonly stateRoot: string; readonly organ: string; readonly door: ActDoor; readonly items: readonly ActItem[]; readonly port: ActPort; readonly now: Date }):
  { readonly acted: readonly ActRow[]; readonly capped: number; readonly undoFile: string | null; readonly busy?: true; readonly remembered?: number; readonly breaker?: true; readonly stopped?: DoorStop } {
  const p = actsPath(o.stateRoot, o.organ);
  const held = withActLock(dirname(p), o.door.id, () => runLocked(o, p));
  return held ?? { acted: [], capped: o.items.length, undoFile: null, busy: true };
}
/** The door's own refusal without what differs from item to item: its own name and the numbers. Codes stay, so two different ones never add up. */
const refusalOf = (r: ActRow): string | null => / · door refused: (.+)$/u.exec(r.why)?.[1]?.replaceAll(r.item, '<cell>').replace(/\d+/gu, '#') ?? null;
const itemKey = (id: string, version: string | undefined): string => `${id}@${version ?? ''}`;
/** Rows after the last `ok` entry (ES2022-compatible replacement for `Array#findLastIndex`). */
const afterLastOk = (rows: readonly ActRow[]): ActRow[] => {
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.ok) return rows.slice(i + 1);
  return [...rows];
};
function runLocked(o: Parameters<typeof runActDoor>[0], p: string): { acted: ActRow[]; capped: number; undoFile: string | null; remembered?: number; breaker?: true; stopped?: DoorStop } {
  const since = o.now.getTime() - HOUR_MS;
  const ledger = readActs(p);
  const hour = ledger.filter(r => r.door === o.door.id && Date.parse(r.at) >= since);
  const used = hour.filter(r => r.ok).length;
  // REFUSAL-MEMORY: the hour's refusals — an item refused this hour waits for the next (a row without its version names the id on
  // every board) · a door that refused per_hour_max items this hour is broken for the hour (breaker · the rows carry the reason)
  // boundary: a refusal is remembered while it is younger than one hour (at > now − 60 min) — at exactly 60 min it is tried again
  // REFUSED-THREE-TIMES-STOPS: the hourly memory below forgets, so the same refusal came back every hour (12-20 → 12-23: 197 cells, 1,190
  // tries, all with one reason). Here the reason is counted over hold_h, and one success since then clears it.
  // The ledger's order says what came after the success: the rows of one tick share one time.
  const rs = o.door.refusalStop, own = ledger.filter(r => r.door === o.door.id), sinceOk = afterLastOk(own);
  const recent = rs ? sinceOk.filter(r => !r.transient && Date.parse(r.at) > o.now.getTime() - rs.holdH * HOUR_MS) : [];
  const stopOf = (rows: readonly ActRow[], waiting: number): DoorStop | undefined => {
    if (!rs) return undefined;
    const by = new Map<string, ActRow[]>();
    for (const r of rows) { const k = r.transient ? null : refusalOf(r); if (k) by.set(k, [...(by.get(k) ?? []), r]); }
    const hit = [...by].find(([, v]) => v.length >= rs.after);
    return hit && { door: o.door.id, reason: hit[0], count: hit[1].length, since: hit[1][0]!.at, waiting, to: rs.to, sample: hit[1].slice(-rs.after).map(r => r.item) };
  };
  const before = stopOf(recent, o.items.length);
  if (before) return { acted: [], capped: o.items.length, undoFile: null, stopped: before };
  const refused = hour.filter(r => !r.ok);
  if (refused.length >= o.door.perHourMax) return { acted: [], capped: o.items.length, undoFile: null, breaker: true };
  const sticky = refused.filter(r => !r.transient && Date.parse(r.at) > since);
  const refusedKeys = new Set(sticky.map(r => itemKey(r.item, r.version)));
  const refusedIds = new Set(sticky.filter(r => r.version === undefined).map(r => r.item));
  // one (id, version) once per call — a duplicate in the batch is never a second attempt after a refusal (r1 must)
  const seen = new Set(o.door.ceiling === undefined ? [] : ledger.filter(r => r.ok && r.door === o.door.id).map(r => itemKey(r.item, r.version)));
  const fresh = o.items.filter(i => { const k = itemKey(i.id, i.version); if (seen.has(k) || refusedKeys.has(k) || refusedIds.has(i.id)) return false; seen.add(k); return true; });
  const remembered = o.items.length - fresh.length;
  const room = Math.max(0, Math.min(o.door.perHourMax - used, o.door.perHourMax - refused.length));
  const take = fresh.slice(0, room);
  if (!take.length) return { acted: [], capped: fresh.length, undoFile: null, ...(remembered ? { remembered } : {}) };
  const at = o.now.toISOString();
  // the undo is the exact list this call may change — written first, so a crash mid-run leaves a complete reopen list
  // r1 m3: a collision-free name (time ⊕ pid ⊕ random) · each line carries its board coordinate · written with 'wx' (never overwrites)
  const undoFile = join(dirname(p), 'undo', `${o.door.id}-${at.replace(/[:.]/gu, '')}-${process.pid}-${randomBytes(4).toString('hex')}.json`);
  mkdirSync(dirname(undoFile), { recursive: true });
  writeFileSync(undoFile, JSON.stringify({ at, organ: o.organ, door: o.door.id, undo: o.door.undo, items: take.map(i => ({ id: i.id, version: i.version ?? null })) }), { flag: 'wx' });
  const acted: ActRow[] = [];
  mkdirSync(dirname(p), { recursive: true });
  for (const item of take) {
    let ok = false; let why = item.why; let transient = false;
    // r1b m3: an act without its board coordinate is refused (the undo could not name what to reopen)
    if (!item.version) { const row: ActRow = { kind: 'act', organ: o.organ, door: o.door.id, item: item.id, ok: false, why: `${item.why} · no board coordinate — refused`, verify: o.door.verify, undo: undoFile, at }; appendFileSync(p, `${JSON.stringify(row)}\n`); acted.push(row); continue; }
    try {
      const r = o.port.run(o.door.id, item);
      ok = typeof r === 'boolean' ? r : r.ok;
      transient = typeof r !== 'boolean' && r.transient === true;
      const detail = typeof r === 'boolean' ? '' : (r.detail ?? '').trim();
      if (!ok) why = `${item.why} · door ${transient ? 'failed' : 'refused'}${detail ? `: ${detail.slice(0, 200)}` : ''}`;
    } catch (e) { transient = true; why = `${item.why} · door failed: ${(e instanceof Error ? e.message : String(e)).slice(0, 200)}`; }
    const row: ActRow = { kind: 'act', organ: o.organ, door: o.door.id, item: item.id, ok, why, verify: o.door.verify, undo: undoFile, at, version: item.version, ...(!ok && transient ? { transient: true as const } : {}) };
    appendFileSync(p, `${JSON.stringify(row)}\n`);
    acted.push(row);
    const stopped = ok ? undefined : stopOf(acted.some(a => a.ok) ? afterLastOk(acted) : [...recent, ...acted], fresh.length - acted.length);
    if (stopped) return { acted, capped: fresh.length - acted.length, undoFile, stopped, ...(remembered ? { remembered } : {}) };
  }
  return { acted, capped: fresh.length - take.length, undoFile, ...(remembered ? { remembered } : {}) };
}

/** A1 mail-drain: the TC-MAIL cells filed from a machine sender's mail (title prefix `[<SENDER> mail#<n>]`) — the incident lane owns
 *  them now (MACHINE-MAIL-NOT-CELL) · a person's mail (any other sender) stays a cell. Pure. */
export function mailDrainItems(cells: readonly { readonly id: string; readonly title: string; readonly version?: string }[], machineSenders: Readonly<Record<string, { readonly lane: string }>>,
  /** r1 m1: the original mail behind the cell · null = not found (the cell is kept — never close on the title alone) */
  originalOf: (mailId: number) => { readonly personBehind: boolean } | null): ActItem[] {
  const out: ActItem[] = [];
  for (const c of cells) {
    const m = /^\[([A-Z][A-Z0-9_-]*) mail#(\d+)\]/u.exec(c.title.trim());
    const lane = m ? machineSenders[m[1]!]?.lane : undefined;
    if (!lane) continue;
    const orig = originalOf(Number(m![2]));
    if (!orig || orig.personBehind) continue;
    out.push({ id: c.id, ...(c.version ? { version: c.version } : {}), why: `machine mail from ${m![1]} (mail#${m![2]}) — the ${lane} lane owns the event (MACHINE-MAIL-NOT-CELL)` });
  }
  return out;
}

/** The live port: TC rail requests and the cell door (`eln release checklist set`) — close = status done with the reason as evidence (undo = yellow). */
export function liveCellActPort(o: { readonly stateRoot?: string; readonly seat: string; readonly timeoutSec: number }): ActPort {
  return {
    run(door, item) {
      if (door !== 'mail-drain' && door !== 'close' && !(door === 'rail-now' && o.seat === 'TC' && o.stateRoot)) throw new Error(`no live port for door ${door}`);
      const version = item.version;
      if (!version) return false;
      // the one door for a child elanous (spawnElanous · universe stamp ratchet) — never a bare `eln` spawn
      const { spawnElanousSync } = require('../../instance/spawn-elanous.js') as typeof import('../../instance/spawn-elanous.js');
      const r = spawnElanousSync(door === 'rail-now'
        ? ['loop', 'trigger', 'emit', 'rail.now', '--state-root', o.stateRoot!, '--data', 'actor=' + o.seat, 'why=' + item.why, '--json']
        : ['release', 'checklist', 'set', item.id, '--version', version, '--status', 'done', '--evidence', `[${o.seat} act ${door}] ${item.why}`.slice(0, 900)],
        { stateDir: o.stateRoot, env: { ...process.env, ELANOUS_TRACK: o.seat }, timeout: o.timeoutSec * 1000, encoding: 'utf8' }); // not-policy: unit conversion
      // REFUSAL-MEMORY: the door's own last stderr line rides on the act row (was «door refused» with no reason · 12-17 2,798 rows)
      if (r.status === 0) return true;
      const err = `${r.stderr ?? ''}`.split('\n').map(l => l.trim()).filter(Boolean);
      // a timeout / signal / spawn error (no exit code) is transient — not remembered · an exit code is the door's own refusal
      return { ok: false, transient: r.status === null || !!r.error, detail: `rc=${r.status ?? r.signal ?? 'error'}${err.length ? ` ${err[err.length - 1]}` : ''}` };
    },
  };
}

/** r1 m4: the yellow `prefix` cells whose title names one of the machine senders (`[<SENDER> mail#…`) — selected in the query, so
 *  person cells at the head never starve the machine backlog (read-only · features.sqlite). A cell with a contract is left out: only the judge
 *  closes it (12-22 and 12-23: 519 tries on 197 such cells, all refused, one process each, 200 seconds of the tick). */
export function yellowMachineMailCells(stateRoot: string, prefix: string, senders: readonly string[], max: number, offset = 0): { id: string; title: string; version: string }[] {
  const p = join(stateRoot, 'release', 'features.sqlite');
  if (!existsSync(p) || !senders.length) return [];
  const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
  const db = new Database(p, { readonly: true });
  try {
    const like = senders.map(() => 'f.title LIKE ?').join(' OR ');
    const open = db.query("SELECT 1 FROM pragma_table_info('assignments') WHERE name = 'goal_contract'").get() ? 'AND a.goal_contract IS NULL' : ''; // a ledger from before contracts has none
    return db.query(`SELECT f.id AS id, f.title AS title, a.version AS version FROM assignments a JOIN features f ON f.id = a.feature_id
      WHERE a.status = 'yellow' ${open} AND f.id LIKE ? AND (${like}) ORDER BY a.updated_at ASC, f.id ASC, a.version ASC LIMIT ? OFFSET ?`).all(`${prefix}%`, ...senders.map(x => `[${x} mail#%`), max, offset) as { id: string; title: string; version: string }[];
  } finally { db.close(); }
}

/** The yellow cells whose id starts with `prefix` on every board (read-only · features.sqlite). */
export function yellowCellsWithPrefix(stateRoot: string, prefix: string, max: number): { id: string; title: string; version: string }[] {
  const p = join(stateRoot, 'release', 'features.sqlite');
  if (!existsSync(p)) return [];
  const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
  const db = new Database(p, { readonly: true });
  try {
    return db.query(`SELECT f.id AS id, f.title AS title, a.version AS version FROM assignments a JOIN features f ON f.id = a.feature_id
      WHERE a.status = 'yellow' AND f.id LIKE ? ORDER BY a.updated_at ASC LIMIT ?`).all(`${prefix}%`, max) as { id: string; title: string; version: string }[];
  } finally { db.close(); }
}
