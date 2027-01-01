// CONDUCTOR-LENDS-A-CHUNK. S: the grid runs (one captain works off a chunk of independent pieces on lent seats), and HQ saves its commits, its book and the
// way to the next captain. C: a person typed the command for each chunk, so between two of them the grid did nothing; and nothing kept an ordinary body
// off a goal of a chunk. Q: how does the conductor start chunks by itself, never two at once and never the same work twice? A: one row `chunks` in the
// conductor's ledger. It is written in the ledger's turn, before anything starts, and names every goal of the chunk; placement passes these goals by.
// Making the chunk, starting its captain and carrying it are outside the turn. A run that dies leaves the row, and the next minute goes on with the book
// of the grid (../grid/carry.ts): the first captain comes by the same handover as every later one, so a restart cannot start it twice.
// Observe = events `chunk-start` · `chunk-round` · `chunk-over` · `chunk-stop` (a fault) · `chunk-waits` (no fault: full day, no work, no place) ·
// judge = the row, the book and the numbers under grid.lend · recover = a stop goes away with its cause; only «one goal in two places» needs a person.
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CarryBook } from '../grid/carry.js';
import type { CarryAsk } from '../grid/carry-live.js';
import type { Chunk } from '../grid/captain-live.js';
import type { GreenPlan } from '../grid/green-command.js';
import { envelopeId, type WorkEnvelope } from '../grid/envelope.js';
import { writeJobReceiptIfComplete } from '../grid/job-receipt.js';
import { brainKey } from './account-pin.js';
import { withTurn } from './turn.js';
import { chunkRows, type ChunkEnd, type ChunkRow, type LendPolicy } from './lend-policy.js';
import { laneWidth } from './lend-goals.js';
import { residenceOf } from './seat-lease.js';
import { measuredNow } from './measures.js';
import { claimedElsewhere } from './moved-goals.js';
import { checkpointRow } from './spot-checkpoint-hq.js';
import { atTurn, event, readCheckpointState, readLedger, saveLedger, writeCheckpointState, type ConductorDeps, type GoalRow, type Ledger } from './graph-nodes.js';

export interface LendWork { readonly chunk: Chunk; /** envelope → the goals it is for */ readonly goals: Readonly<Record<string, readonly string[]>> }
export interface ChunkShipment {
  readonly batch: string;
  readonly branch: string;
  readonly head: string;
  readonly goals: readonly string[];
  readonly captain: string;
  readonly host: string;
}
export type ChunkShipmentResult =
  | { readonly outcome: 'landed'; readonly pr: number; readonly head: string; readonly detail: string }
  | { readonly outcome: 'retry'; readonly pr?: number; readonly head?: string; readonly detail: string };
export interface LendPorts {
  /** load of HQ over the last five minutes */ readonly load: () => number;
  /** the next chunk, without the goals of `taken` · text = why there is none */ readonly work: (taken: ReadonlySet<string>, o: { readonly batch: string; readonly captain: string; readonly places: number; readonly pieces: number; readonly plan?: GreenPlan['chunks'][number] }) => Promise<LendWork | string>;
  /** what the green command planned · text = why nothing new may start · null = no plan was ever written: the list of cells and one chunk at a time, as before the command */ readonly plan?: () => { readonly plan: GreenPlan; readonly atOnce: number; readonly shares?: { readonly captainShare: number; readonly allShare: number } | null } | string | null;
  /** a goal of the fleet as the next chunk · text = why there is none (./lend-goals.ts) */ readonly goals?: (taken: ReadonlySet<string>, o: { readonly batch: string; readonly captain: string }) => Promise<LendWork | string>;
  readonly carry: (ask: CarryAsk, say: (row: unknown) => void, wait: (ms: number) => Promise<void>) => Promise<CarryBook>;
  readonly wait: (ms: number) => Promise<void>;
  /** the commit stays readable for an ordinary body of this goal · false = not this time */ readonly keepFor: (goal: string, head: string) => boolean;
  /** Ship the retained gathered branch through the system's guarded check/review/landing path. */ readonly shipChunk?: (shipment: ChunkShipment) => Promise<ChunkShipmentResult>;
  /** Notify the captain after the guarded landing path reaches an outcome. */ readonly notifyCaptain?: (shipment: ChunkShipment, result: ChunkShipmentResult) => void;
  /** Persist a retryable book after a failed landing, leaving the row and branch live. */ readonly saveBook?: (batch: string, book: CarryBook) => void;
  /** which goals the grid has and had, for those who measure cells beside it */ readonly tell?: (rows: readonly ChunkRow[]) => void;
  /** JSONL ledger where HQ records one receipt when all chunks of a shared job finish */ readonly receiptLedger?: string;
}

const DAY = 86_400_000, MINUTE = 60_000, ROWS = 40;   // not-policy: chunks the ledger remembers; the events keep all
const koreaDay = (at: number): string => new Date(at + 9 * 3_600_000).toISOString().slice(0, 10);
/** An ordinary body has the goal, or its result is on its way. */
const hasBody = (g: GoalRow | undefined): boolean => !!g && ['placed', 'ship', 'autopsy'].includes(g.status);

interface Seen { /** since when HQ is above its load */ loadSince?: number; /** since when the chunk has no captain that works */ awaySince?: number; awayMs?: number; batch?: string; said?: string; /** what was last said about the goals of the fleet */ goalsSaid?: string }
const seenPath = (d: ConductorDeps, batch?: string): string => join(d.dir, batch ? `lend-${batch}.json` : 'lend-chunk.json');
const readSeen = (d: ConductorDeps, batch?: string): Seen => { try { return JSON.parse(readFileSync(seenPath(d, batch), 'utf8')) as Seen; } catch { return {}; } };   // these are only times that begin again
const writeWhole = (path: string, text: string): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(`${path}.${process.pid}.tmp`, text); renameSync(`${path}.${process.pid}.tmp`, path); };
export const bookPath = (d: Pick<ConductorDeps, 'dir'>, batch: string): string => { if (!/^[\w-]{1,120}$/u.test(batch)) throw new Error('a chunk needs a plain name'); return join(dirname(d.dir), 'grid', `${batch}.json`); };
const readBook = (d: ConductorDeps, batch: string): CarryBook | null => { const p = bookPath(d, batch); return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) as CarryBook : null; };
/** The name of a server that is none: the first captain is «the next one» after it. */
export const NO_SERVER = 'no-server-yet';

/** One process carries. The system frees this when the process ends, however it ends. null = another one carries now. */
export function carrierLock(dir: string): (() => void) | null {
  mkdirSync(dir, { recursive: true });
  const db = new Database(join(dir, 'lend-chunk.lock'));
  try { db.exec('PRAGMA busy_timeout = 0'); db.exec('BEGIN IMMEDIATE'); } catch (e) { db.close(); if (/locked|busy/iu.test(String(e))) return null; throw e; }
  return () => { try { db.exec('ROLLBACK'); } finally { db.close(); } };
}

/** Why no new chunk may start now · `fault` = something is wrong, else it only waits. null = go. */
export function whyNot(rows: readonly ChunkRow[], p: LendPolicy, now: number, seen: Pick<Seen, 'loadSince'>): { readonly why: string; readonly fault: boolean } | null {
  const stop = (why: string) => ({ why, fault: true }), waits = (why: string) => ({ why, fault: false });
  if (p.atOnce < 1) return waits('grid.lend.at_once is 0');
  const twice = rows.find(r => r.twice && r.twice.restart >= p.restart);
  if (twice) return stop(`one goal in two places: ${twice.twice!.goals.join(', ')} (chunk ${twice.batch}). It starts again when a person raises grid.lend.restart to ${twice.twice!.restart + 1}`);
  if (seen.loadSince !== undefined && now - seen.loadSince >= p.loadMin * MINUTE) return stop(`HQ has more than ${p.loadMax} load for ${Math.floor((now - seen.loadSince) / MINUTE)} minutes`);
  const last = rows.filter(r => r.end && !r.end.noPlace).at(-1), ago = last ? now - Date.parse(last.end!.at) : Infinity, left = Math.ceil(p.againMin - ago / MINUTE);
  if (last && left > 0 && last.end!.awayMin >= p.awayMin) return stop(`chunk ${last.batch} had no captain for ${last.end!.awayMin} minutes; the next one tries in ${left} minutes`);
  if (last && left > 0 && last.end!.results < p.resultShare * last.end!.pieces) return stop(`chunk ${last.batch} gave ${last.end!.results} results for ${last.end!.pieces} pieces; the next one tries in ${left} minutes`);
  const none = rows.filter(r => r.end?.noPlace).at(-1);
  if (none && now - Date.parse(none.end!.at) < p.placeMin * MINUTE) return waits(`no server had a place for a captain ${Math.floor((now - Date.parse(none.end!.at)) / MINUTE)} minutes ago`);
  const today = rows.filter(r => !r.end?.noPlace && koreaDay(Date.parse(r.at)) === koreaDay(now)).length;
  return today >= p.perDay ? waits(`the day is full: ${today} of ${p.perDay} chunks`) : null;
}

const NO_RESULT = new Set(['unread', 'refused', 'lost', 'measured']), RESULT = new Set(['taken', 'agreed', 'already', 'answered', 'objected', 'said']);
/** What a chunk brought. A piece is green only when the captain saw it and HQ has that commit. */
export function chunkEnd(book: CarryBook, awayMs: number, now: number, why: string): { readonly end: ChunkEnd; readonly pieces: Map<string, { readonly result: string; readonly head?: string }> } {
  const last = new Map<string, { result: string; head?: string }>(), saved = new Map<string, string>();
  for (const row of book.rows ?? []) {
    const r = row as { envelope?: string; settled?: string; head?: string }; if (!r.envelope || !r.settled) continue;
    if (r.head && book.kept?.[r.envelope]?.includes(r.head)) saved.set(r.envelope, r.head);
    if (!NO_RESULT.has(r.settled)) last.set(r.envelope, { result: r.settled });
  }
  for (const e of book.chunk.envelopes) {
    const id = envelopeId(e), checked = book.checks?.[id];
    if (checked?.yes && checked.saved && book.kept?.[id]?.includes(checked.head)) { last.set(id, { result: 'taken', head: checked.head }); continue; }
    const cut = book.saved?.[`${book.batch}-${id.slice(0, 10)}`]?.head, had = last.get(id), head = had && RESULT.has(had.result) ? saved.get(id) : cut ?? saved.get(id);
    last.set(id, { result: had?.result ?? 'open', ...(head ? { head } : {}) });
  }
  const all = [...last.values()];
  return { pieces: last, end: { at: new Date(now).toISOString(), why, pieces: book.chunk.envelopes.length, results: all.filter(x => RESULT.has(x.result) && (x.result !== 'taken' || !!x.head)).length, green: all.filter(x => x.result === 'taken' && x.head).length, read: all.filter(x => x.result === 'agreed').length, awayMin: Math.floor(awayMs / MINUTE), captains: book.captains ?? 0 } };
}

/** The step in the ledger's turn. It reads the ledger again, so what changed since the look before stands. */
async function inTurn<T>(d: ConductorDeps, change: (l: Ledger, now: ConductorDeps) => T): Promise<T> {
  const asked = Date.now(); let took = 0;
  const r = await withTurn(d, d.policy.lock.turnWaitSec * 1000, () => { const from = Date.now(), now = atTurn(d), l = readLedger(now), out = change(l, now); saveLedger(now, l); took = Date.now() - from; return out; });
  if (!r.ok) throw new Error(`the ledger stayed with ${r.late}`);
  event(d, { kind: 'chunk-turn', waitedMs: Date.now() - asked - took, heldMs: took });
  return r.value;
}

/** Says once what holds the next chunk, and again when that changes. The minutes in the text are no change. */
function tellWhy(d: ConductorDeps, seen: Seen, no: { readonly why: string; readonly fault: boolean }): Record<string, unknown> & { outcome: string } {
  const key = `${no.fault}:${no.why.replace(/\d+ minutes/gu, 'minutes')}`;
  if (seen.said !== key) { event(d, { kind: no.fault ? 'chunk-stop' : 'chunk-waits', why: no.why }); if (no.fault) d.ports.mail(`chunk-stop:${key}`, d.policy.cards.from, 'OP', `[FLEET-CONDUCTOR] No new chunk for the grid: ${no.why}`); }
  seen.said = key; writeWhole(seenPath(d), JSON.stringify(seen));
  return { outcome: 'ok', [no.fault ? 'stopped' : 'waits']: no.why };
}

function chunkServersAndSubscriptions(d: ConductorDeps, book: CarryBook): { servers: string[]; subscriptions: string[] } {
  const hosts = [...new Set([...(book.past ?? []), book.at].filter((h): h is string => !!h && h !== NO_SERVER))];
  const servers = hosts.map(residenceOf);
  const subs = new Set<string>();
  for (const day of Object.values(book.readerDaily ?? {})) {
    for (const maker of Object.keys(day)) if (maker && maker !== 'unknown') subs.add(maker);
  }
  for (const host of hosts) {
    try {
      const pin = d.ports.accountPin(host);
      if (pin.brain) subs.add(brainKey(pin.brain.payer, pin.brain.account));
      else if (pin.account) subs.add(pin.account);
    } catch { /* not known */ }
  }
  return { servers, subscriptions: [...subs] };
}

/** Ends the row, and its goals are free again. One that has a commit goes on from it in its next ordinary body, also a finished one: the grid opens no
 *  pull request, so that body does. */
async function settle(d: ConductorDeps, p: LendPorts, row: ChunkRow, book: CarryBook, awayMs: number, why: string, noPlace = false, turn: typeof inTurn = inTurn, jobContext?: { readonly job: string; readonly goals: readonly string[] }): Promise<ChunkEnd> {
  const now = d.ports.clock?.() ?? Date.now(), { end: counted, pieces } = chunkEnd(book, awayMs, now, why), end: ChunkEnd = noPlace ? { ...counted, noPlace: true } : counted, before = readLedger(d);
  // Outside the turn: each commit gets a name an ordinary body can start from. The goals are named, so the turn only writes.
  const base = book.chunk.base, open = Object.entries(row.goals).filter(([g]) => before.goals[g]?.status === 'verified').flatMap(([g, piece]) => { const head = pieces.get(piece)?.head; return head ? [{ goal: g, head }] : []; });
  const kept = open.filter(x => p.keepFor(x.goal, x.head)), lost = open.filter(x => !kept.includes(x));
  // The commits stand at HQ under the chunk's own names too, so nothing is thrown away: the row waits for the next minute, but not past a day.
  if (lost.length && now - row.until < DAY) throw new Error(`the commit of ${lost.map(x => x.goal).join(', ')} has no name for the next body yet`);
  const { servers, subscriptions } = chunkServersAndSubscriptions(d, book);
  // A gathered chunk is one change, not a set of ordinary piece bodies. Once HQ has
  // retained that exact branch, hand it to the guarded landing path before releasing
  // the row. A failed check or core review is deliberately left live for the same
  // captain/branch to retry; it is never silently converted into a piece head.
  let shipment: ChunkShipment | undefined;
  let shipmentResult: ChunkShipmentResult | undefined;
  if (!noPlace && !row.lane && book.gathered && p.shipChunk) {
    const goals = Object.keys(row.goals).filter(goal => before.goals[goal]?.status === 'verified');
    if (goals.length) {
      shipment = { batch: row.batch, branch: book.gathered.branch, head: book.gathered.head, goals, captain: row.captain, host: book.at };
      shipmentResult = await p.shipChunk(shipment);
      p.notifyCaptain?.(shipment, shipmentResult);
      if (shipmentResult.outcome !== 'landed') {
        // The captain has to be able to start the repair piece on the next pass.  Do not
        // persist the old terminal marker: carryOnce treats `over` as a hard stop.
        p.saveBook?.(row.batch, { ...book, over: undefined, gathered: shipment ? { branch: shipment.branch, head: shipment.head } : book.gathered });
        event(d, { kind: 'chunk-ship-retry', batch: row.batch, branch: shipment.branch, head: shipment.head, pr: shipmentResult.pr ?? null, why: shipmentResult.detail });
        throw new Error(`chunk ${row.batch} was not landed: ${shipmentResult.detail}`);
      }
      event(d, { kind: 'chunk-landed', batch: row.batch, branch: shipment.branch, head: shipmentResult.head, pr: shipmentResult.pr, goals });
    }
  }
  await turn(d, (l, turn) => {
    const r = l.chunks?.[row.batch]; if (!r || r.end) return;
    r.end = end; r.ended = Object.fromEntries(Object.entries(r.goals).flatMap(([g, piece]) => { const x = pieces.get(piece); return x && RESULT.has(x.result) ? [[g, x.head ?? null]] : []; }));
    if (servers.length) r.servers = servers;
    if (subscriptions.length) r.subscriptions = subscriptions;
    if (d.checkpoint && kept.length) {
      const s = readCheckpointState(turn);
      for (const { goal, head } of kept) { const g = l.goals[goal]; if (g?.status !== 'verified') continue;
        // A captain saw it whole: HQ opens the pull request by the door of every finished body, with its checks. The commit stays for the next body all the same.
        const whole = row.lane === 'goals' && book.gathered && ['taken', 'agreed'].includes(pieces.get(row.goals[goal]!)?.result ?? ''); s.goals[goal] = checkpointRow(d.checkpoint.hq, 'grid', { goal, head, base, reason: 'its chunk ended' }, turn.now); 
        if (whole) { g.status = 'ship'; g.ship = { host: book.at, branch: book.gathered!.branch, expectedHead: book.gathered!.head, tries: 0, captain: row.batch }; g.summary = `The captain of ${row.batch} saw every condition; branch ${book.gathered!.branch}`; g.progressAt = turn.now.toISOString(); g.why = `chunk ${row.batch} ended: HQ opens its pull request`; continue; }
        g.goesOn = true; g.why = `chunk ${row.batch} ended: the next body goes on from ${head.slice(0, 12)}`; }
      writeCheckpointState(turn, s);
    }
    for (const old of chunkRows(l).filter(x => x.end).slice(0, -ROWS)) delete l.chunks![old.batch];
  });
  const after = readLedger(d);
  if (row.job && jobContext && jobContext.job === row.job) {
    writeJobReceiptIfComplete({
      ledgerPath: p.receiptLedger ?? join(dirname(d.dir), 'grid', 'job-receipts.jsonl'),
      job: row.job,
      expectedGoals: jobContext.goals,
      rows: chunkRows(after),
      now,
    });
  }
  event(d, { kind: 'chunk-over', batch: row.batch, ...end, at: undefined, goOn: kept.map(x => x.goal) });
  p.tell?.(chunkRows(after));
  return end;
}

class WindowOver extends Error {}
class NoPlace extends Error {}

const readPlan = (p: LendPorts): ReturnType<NonNullable<LendPorts['plan']>> => { try { return p.plan!(); } catch (e) { return `plan unreadable: ${String(e).slice(0, 200)}`; } };
/** Carries every reserved chunk in one process, and re-reads the plan each minute. */
export async function lendLoop(fresh: () => ConductorDeps, p: LendPorts): Promise<Record<string, unknown> & { outcome: string }> {
  const first = fresh(), free = carrierLock(first.dir); if (!free) return { outcome: 'ok', waits: 'another process carries the chunk' };
  try {
    const clock = (): number => first.ports.clock?.() ?? Date.now(), d: ConductorDeps = { ...first, get now() { return new Date(clock()); }, get policy() { return fresh().policy; } };
    const end = clock() + d.policy.grid.lend.loopSec * 1000, seen = readSeen(d), failures = new Set<string>();
    const load = (): void => { if (p.load() > d.policy.grid.lend.loadMax) seen.loadSince ??= clock(); else delete seen.loadSince; };
    // By the plan once there is one. Several chunks that run were lent by a plan, so they go on that way.
    const byPlan = !!p.plan && (readPlan(p) !== null || chunkRows(readLedger(d)).filter(r => !r.end).length > 1);
    const currentPlan = (): NonNullable<ReturnType<NonNullable<LendPorts['plan']>>> => readPlan(p) ?? 'the plan is gone';
    let queue: Promise<void> = Promise.resolve();
    const turn: typeof inTurn = (deps, change) => { const result = queue.then(() => inTurn(deps, change)); queue = result.then(() => {}, () => {}); return result; };

    const reserve = async (planned?: GreenPlan['chunks'][number], atOnce = d.policy.grid.lend.atOnce, plan?: GreenPlan, lane?: 'goals'): Promise<ChunkRow | { why: string; fault: boolean }> => {
      const lend = d.policy.grid.lend, l = readLedger(d), rows = chunkRows(l), policy = planned || lane ? { ...lend, atOnce, perDay: Infinity } : lend;
      // The goals are judged by their own results (laneWidth). What stops both lanes is the load of HQ and one goal in two places.
      const no = whyNot(lane ? rows.filter(r => r.twice || r.lane === lane && r.end?.noPlace) : rows.filter(r => r.twice || !r.lane), policy, clock(), seen); if (no) return no;
      const stem = `chunk-${new Date(clock()).toISOString().replace(/\D/gu, '').slice(2, 12)}`;
      let batch = stem, n = 0; while (rows.some(r => r.batch === batch)) batch = `${stem}-${++n}`;
      const captain = `${batch}-captain`, busy = Object.values(l.goals).filter(hasBody).map(g => g.id);
      const taken = new Set([...busy, ...measuredNow(l).keys(), ...rows.flatMap(r => !r.end ? Object.keys(r.goals) : (plan && r.planAt === plan.at && r.planStep === plan.step) || !planned ? Object.keys(r.ended ?? {}) : [])]);
      const work = await (lane ? p.goals!(taken, { batch, captain }) : p.work(taken, { batch, captain, places: lend.places, pieces: lend.pieces, ...(planned ? { plan: planned } : {}) })).catch((e: unknown) => ({ broke: String(e).slice(0, 300) }));
      if (typeof work === 'object' && 'broke' in work) return { why: `the next chunk could not be made: ${work.broke}`, fault: true };
      if (typeof work === 'string') return { why: `no work for a chunk: ${work}`, fault: false };
      const chunk = work.chunk, entries = chunk.envelopes.flatMap((e: WorkEnvelope) => { const id = envelopeId(e); return (work.goals[id] ?? []).map(g => [g, id] as const); }), goals = Object.fromEntries(entries);
      if (!entries.length || entries.length !== Object.keys(goals).length || planned && Object.keys(goals).some(g => !planned.cells.includes(g) || taken.has(g))) return { why: 'the work does not match the plan', fault: true };
      const at = clock(), made: ChunkRow = { batch, captain, at: new Date(at).toISOString(), until: at + (lane ? lend.goals!.minutes : lend.minutes) * MINUTE, goals, ...(lane ? { lane } : {}), ...(plan ? { planAt: plan.at, planStep: plan.step, job: plan.job ?? `plan-${plan.at}-${plan.step}` } : {}) };
      writeWhole(bookPath(d, batch), JSON.stringify({ batch, captain, at: NO_SERVER, dir: `~/${NO_SERVER}`, until: made.until, want: lane ? 0 : lend.want, chunk, seats: [], running: {}, done: [], turn: 0, captains: 0, leaseUntil: 1 } satisfies CarryBook));
      const refused = await turn(d, (now, turn) => {
        const active = chunkRows(now).filter(r => !r.end), beside = active.filter(r => r.lane === lane), asked = measuredNow(now), measured = Object.keys(goals).filter(g => asked.has(g));
        const got = Object.keys(goals).filter(g => hasBody(now.goals[g]) || !!now.goals[g] && claimedElsewhere(turn, g, now.goals[g]!.batch) || active.some(r => g in r.goals) || lane && now.goals[g]?.status !== 'verified');
        if (planned && byPlan) { const freshPlan = currentPlan(); if (!plan || typeof freshPlan === 'string' || freshPlan.atOnce <= beside.length || freshPlan.plan.at !== plan.at || freshPlan.plan.step !== plan.step || !freshPlan.plan.chunks.some(c => c.branch === planned.branch && c.organ === planned.organ && Object.keys(goals).every(g => c.cells.includes(g)))) return 'the plan changed while the chunk was made'; }
        if (beside.length >= atOnce) return 'another chunk runs';
        if (got.length) return `${got.join(', ')} got an ordinary body meanwhile`;
        if (measured.length) return `${measured.map(c => `${c} is measured by ${asked.get(c)}`).join(', ')} meanwhile`;
        (now.chunks ??= {})[batch] = made; return null;
      });
      if (refused) { rmSync(bookPath(d, batch), { force: true }); return { why: refused, fault: false }; }
      event(d, { kind: 'chunk-start', batch, pieces: chunk.envelopes.length, goals: Object.keys(goals).length, until: new Date(made.until).toISOString() });
      delete seen.said; writeWhole(seenPath(d), JSON.stringify(seen)); p.tell?.(chunkRows(readLedger(d))); return made;
    };

    const carry = async (mine: ChunkRow): Promise<Record<string, unknown> & { outcome: string }> => {
      const lend = d.policy.grid.lend, book = readBook(d, mine.batch); if (!book) throw new Error(`chunk ${mine.batch} is in the ledger and has no book`);
      const local: Seen = byPlan ? readSeen(d, mine.batch) : seen;
      if (local.batch !== mine.batch) { local.batch = mine.batch; local.awayMs = 0; delete local.awaySince; }
      const current = byPlan ? currentPlan() : null, shares = current && typeof current !== 'string' ? current.shares : null;
      const ask: CarryAsk = { at: NO_SERVER, dir: `~/${NO_SERVER}`, batch: mine.batch, captain: mine.captain, want: mine.lane ? 0 : lend.want, until: mine.until, chunk: book.chunk, ...(shares ? { shares } : {}) };
      const look = async (said: unknown): Promise<void> => {
        const b = readBook(d, mine.batch), now = clock(), note = String((said as { note?: string } | null)?.note ?? ''); load();
        const away = !!b && (b.captains ?? 0) > 0 && !b.over && (b.unheard !== undefined || !!b.placeWaiting || /^(?:waits|person)/u.test(note));
        if (away) { local.awaySince ??= now; local.awayMs = Math.max(local.awayMs ?? 0, now - local.awaySince); } else delete local.awaySince;
        writeWhole(seenPath(d, byPlan ? mine.batch : undefined), JSON.stringify(local));
        event(d, { kind: 'chunk-round', ...(said as object), at: undefined, ...(away ? { awayMin: Math.floor((now - local.awaySince!) / MINUTE) } : {}) });
        const l = readLedger(d), two = Object.keys(mine.goals).filter(g => l.goals[g]?.status === 'placed');
        if (two.length && !l.chunks?.[mine.batch]?.twice) {
          await turn(d, now2 => { const r = now2.chunks?.[mine.batch]; if (r) r.twice = { goals: two, restart: lend.restart }; });
          event(d, { kind: 'chunk-stop', batch: mine.batch, why: `one goal in two places: ${two.join(', ')}` });
          d.ports.mail(`chunk-twice:${mine.batch}`, d.policy.cards.from, 'OP', `[FLEET-CONDUCTOR] One goal in two places: ${two.join(', ')} is in chunk ${mine.batch} and has an ordinary body. No new chunk starts until a person raises grid.lend.restart.`);
        }
        if (b && !(b.turn ?? 0) && now - Date.parse(mine.at) >= lend.placeMin * MINUTE) throw new NoPlace();
      };
      let line: unknown = null;
      const jobContext = (): { job: string; goals: string[] } | undefined => {
        if (!mine.job || !current || typeof current === 'string') return undefined;
        return { job: mine.job, goals: current.plan.chunks.flatMap(c => c.cells) };
      };
      try {
        const got = await p.carry(ask, r => { line = r; }, async ms => { await look(line); if (clock() + ms > end) throw new WindowOver(); await p.wait(ms); });
        await look(line); return { outcome: 'ok', batch: mine.batch, over: await settle(d, p, mine, got, local.awayMs ?? 0, got.over ?? 'its time was over', false, turn, jobContext()) };
      } catch (e) {
        if (e instanceof WindowOver) return { outcome: 'ok', batch: mine.batch, goesOn: true };
        if (e instanceof NoPlace) return { outcome: 'ok', batch: mine.batch, over: await settle(d, p, mine, readBook(d, mine.batch)!, 0, 'no server had a place for its captain', true, turn, jobContext()) };
        throw e;
      }
    };

    load();
    if (!byPlan) {
      let row = chunkRows(readLedger(d)).find(r => !r.end);
      if (!row) { const made = await reserve(); if ('why' in made) return tellWhy(d, seen, made); row = made; }
      return await carry(row);
    }
    const tasks = new Map<string, Promise<void>>(); let lastWhy = 'no planned work', lastFault = false, goalsWhy = '';
    const launch = (row: ChunkRow): void => {
      if (tasks.has(row.batch) || failures.has(row.batch)) return;
      const task = carry(row).then(() => {}, e => { failures.add(row.batch); event(d, { kind: 'chunk-stop', batch: row.batch, why: String(e).slice(0, 300) }); }).finally(() => { tasks.delete(row.batch); });
      tasks.set(row.batch, task);
    };
    while (clock() < end) {
      load(); let rows = chunkRows(readLedger(d)); for (const row of rows.filter(r => !r.end)) launch(row);
      const value = currentPlan();
      if (typeof value === 'string') { lastWhy = value; lastFault = false; }
      else if (!Number.isInteger(value.atOnce) || value.atOnce < 0 || value.plan.step <= 0) { lastWhy = 'the plan stops new chunks'; lastFault = false; }
      else {
        for (const chunk of value.plan.chunks) {
          rows = chunkRows(readLedger(d)); const active = rows.filter(r => !r.end && !r.lane), taken = new Set(rows.flatMap(r => !r.end ? Object.keys(r.goals) : r.planAt === value.plan.at && r.planStep === value.plan.step ? Object.keys(r.ended ?? {}) : []));
          if (active.length >= value.atOnce) break;
          if (chunk.cells.every(c => taken.has(c))) continue;
          const made = await reserve(chunk, value.atOnce, value.plan); if ('why' in made) { lastWhy = made.why; lastFault = made.fault; continue; } launch(made); // the one behind it may still be made
        }
      }
      if (p.goals && d.policy.grid.lend.goals) {
        // One goal is one chunk, so each ends, ships and is counted by itself.
        const l = readLedger(d), room = laneWidth(l, d.policy.grid.lend.goals, clock());
        for (let n = chunkRows(l).filter(r => !r.end && r.lane === 'goals').length; n < room.width; n++) { const made = await reserve(undefined, room.width, undefined, 'goals'); if ('why' in made) { goalsWhy = made.why; break; } goalsWhy = room.why; launch(made); }
        if (!room.width) goalsWhy = room.why;
        const key = goalsWhy.replace(/\d+/gu, '#'); if (goalsWhy && seen.goalsSaid !== key) { seen.goalsSaid = key; event(d, { kind: 'chunk-goals', width: room.width, why: goalsWhy }); }
      }
      writeWhole(seenPath(d), JSON.stringify(seen));
      if (!tasks.size) return tellWhy(d, seen, { why: lastWhy, fault: lastFault });
      await p.wait(Math.min(MINUTE, Math.max(0, end - clock())));
    }
    await Promise.all(tasks.values()); return { outcome: 'ok', goesOn: true };
  } finally { free(); }
}
