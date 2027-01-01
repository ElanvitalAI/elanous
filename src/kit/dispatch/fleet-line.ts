// kit/dispatch/fleet-line — FLEET-PLACES-BY-THE-DSP-LINE (내부 문서 `DISPATCH-LINE` §4).
// S: dispatch.yaml names DSP the one assigner, yet the fleet conductor ordered its own queue, and an urgent goal got a front place only when
//    somebody asked for it by hand. C: 1,700 goals wait; DSP must not sort them a second time at headquarters, and the fleet must never wait for DSP.
// Q: how does DSP decide who goes first while the conductor keeps placing? A: two small files. DSP writes `fleet-line@1`: goals it names for the
//    front, and rules the conductor resolves from the goals it already holds. The conductor answers each round with `fleet-answer@1`.
// 세 얼굴: 관측 = <dsp>/fleet-line.json ⊕ <fleet-conductor>/line-answer.json ⊕ events dsp-line-read / dsp-line-stale / line-servers-asked ·
//          판단 근거 = graphs/policies/dispatch.yaml fleet_line (numbers through the ops-value ledger) ·
//          수복과 인계 = a line that is late, broken or gone: the last good line and the conductor's own order, one record for DSP.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { withOpsValuesText } from '../ops-values/reader.js';

export const FLEET_LINE = 'fleet-line@1';
export const FLEET_ANSWER = 'fleet-answer@1';
export const LINE_FILE = 'fleet-line.json';
export const LAST_LINE_FILE = 'fleet-line.last.json';
export const ANSWER_FILE = 'line-answer.json';
export const LINE_STATE_FILE = 'line-state.json';
export const BOARD_P0 = 'board-p0';
export const URGENT = 'urgent';
export const URGENT_DIR = 'urgent';

export interface LineFront { readonly id: string; readonly rule: string; readonly why?: string; readonly until?: string }
export interface LineRule { readonly rule: string; readonly max: number; readonly share: number; readonly perKind: Readonly<Record<string, number>>; readonly unblocks: readonly string[] }
export interface FleetLine { readonly contract: typeof FLEET_LINE; readonly at: string; readonly until: string; readonly by: string; readonly front: readonly LineFront[]; readonly rules: readonly LineRule[] }
export interface FleetLinePolicy {
  readonly ttlMin: number;
  readonly frontMax: number;
  readonly frontTtlMin: number;
  readonly frontRules: readonly string[];
  readonly hostRoomRounds: number;
  readonly noFrontCodes: readonly string[];
  readonly noFrontMin: number;
  readonly boardP0: Omit<LineRule, 'rule'>;
  /** URGENT-IS-A-RULE-NOT-AN-ASK: who may mark a goal urgent, how many stand in front at once, and for how long a mark counts */
  readonly urgent: { readonly from: readonly string[]; readonly max: number; readonly ttlMin: number };
}
export type LineState = 'fresh' | 'stale' | 'absent';
export interface LineRead { readonly state: LineState; readonly line: FleetLine | null; readonly why?: string }

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const time = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
const count = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const names = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : [];

function ruleOf(raw: unknown): Omit<LineRule, 'rule'> | null {
  if (!isObj(raw) || !count(raw.max) || !count(raw.share) || raw.share > 1) return null;
  const per = isObj(raw.perKind) ? raw.perKind : isObj(raw.per_kind) ? raw.per_kind : {};
  return { max: Math.floor(raw.max), share: raw.share, perKind: Object.fromEntries(Object.entries(per).filter((e): e is [string, number] => count(e[1]))), unblocks: names(raw.unblocks) };
}

/** A line as it was written, or the reason it cannot be used. Fields this build does not know are left out; another contract is refused whole. */
export function parseFleetLine(raw: unknown): FleetLine | string {
  if (!isObj(raw)) return 'not an object';
  if (raw.contract !== FLEET_LINE) return `contract ${String(raw.contract).slice(0, 40)} is not ${FLEET_LINE}`;
  if (!time(raw.at) || !time(raw.until)) return 'at or until is not a time';
  const front = (Array.isArray(raw.front) ? raw.front : []).filter(isObj).filter(f => typeof f.id === 'string' && !!f.id && typeof f.rule === 'string')
    .map(f => ({ id: f.id as string, rule: f.rule as string, ...(typeof f.why === 'string' ? { why: f.why.slice(0, 200) } : {}), ...(time(f.until) ? { until: f.until } : {}) }));
  const rules = (Array.isArray(raw.rules) ? raw.rules : []).filter(isObj).flatMap((r) => { const body = typeof r.rule === 'string' ? ruleOf(r) : null; return body ? [{ rule: r.rule as string, ...body }] : []; });
  return { contract: FLEET_LINE, at: raw.at, until: raw.until, by: typeof raw.by === 'string' ? raw.by : '', front, rules };
}

function readFile(path: string): FleetLine | string | null {
  if (!existsSync(path)) return null;
  try { return parseFleetLine(JSON.parse(readFileSync(path, 'utf8'))); } catch (error) { return `unreadable: ${String(error).slice(0, 120)}`; }
}
function writeAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value)}\n`);
  renameSync(tmp, path);
}
export const writeFleetLine = (dspDir: string, line: FleetLine): void => writeAtomic(join(dspDir, LINE_FILE), line);
export const readFleetLineFile = (dspDir: string): FleetLine | null => { const r = readFile(join(dspDir, LINE_FILE)); return r && typeof r !== 'string' ? r : null; };

/** The conductor's look at the line, once a round. A good line is kept beside the conductor's ledger, so a later broken, late or missing one
 *  still leaves the last order. `absent` = DSP never wrote one this build can read: the conductor's own order alone. */
export function readFleetLine(dspDir: string, conductorDir: string, now: Date): LineRead {
  const live = readFile(join(dspDir, LINE_FILE));
  if (live && typeof live !== 'string') {
    if (Date.parse(live.until) > now.getTime()) {
      const last = readFile(join(conductorDir, LAST_LINE_FILE));
      if (!last || typeof last === 'string' || last.at !== live.at) writeAtomic(join(conductorDir, LAST_LINE_FILE), live);
      return { state: 'fresh', line: live };
    }
    return { state: 'stale', line: live, why: `the line ended at ${live.until}` };
  }
  const last = readFile(join(conductorDir, LAST_LINE_FILE));
  const why = live === null ? 'no line file' : live;
  return last && typeof last !== 'string' ? { state: 'stale', line: last, why } : { state: 'absent', line: null, why };
}

export interface LineGoal { readonly id: string; readonly kind: string; readonly priority?: string; readonly version?: string; readonly at: string }
export interface LineFrontPick { /** named goals, in the line's order */ readonly named: string[]; /** goals a rule put in front, in order */ readonly ruled: string[]; readonly share: number; readonly dropped: Array<{ id: string; why: string }>; readonly skipped: LineSkip[] }

export interface LineSkip { id: string; code: string; until: string }

/** Who stands in front, out of the goals that may be placed now (`waiting`, in the conductor's own order). `known` says what a named goal is when it
 *  is not among them: running, done, held or unknown. Pure. */
export function lineFront(line: FleetLine, waiting: readonly LineGoal[], o: { now: Date; board: string | undefined; frontRules: readonly string[]; frontMax: number; known: (id: string) => string | null; /** kinds of the goals that run on a seat the rule gave them */ running?: readonly string[]; skips?: Readonly<Record<string, LineSkip>> }): LineFrontPick {
  const byId = new Map(waiting.map(g => [g.id, g])), named: string[] = [], dropped: LineFrontPick['dropped'] = [], skipped: LineSkip[] = [];
  for (const f of line.front) {
    if (named.includes(f.id) || dropped.some(x => x.id === f.id)) continue;   // the same goal twice counts once
    if (!o.frontRules.includes(f.rule)) { dropped.push({ id: f.id, why: `rule ${f.rule} is not in the policy` }); continue; }
    // A last-good line can outlive DSP, but each named place still has its own deadline.
    if (f.until && Date.parse(f.until) <= o.now.getTime()) { dropped.push({ id: f.id, why: 'its front place ended' }); continue; }
    if (!byId.has(f.id)) { dropped.push({ id: f.id, why: o.known(f.id) ?? 'no such goal' }); continue; }
    // A freshly named goal is answered even while its automatic rule place is skipped.
    if (named.length >= o.frontMax) { dropped.push({ id: f.id, why: `more than ${o.frontMax} named goals` }); continue; }
    named.push(f.id);
  }
  const rule = line.rules.find(r => r.rule === BOARD_P0), ruled: string[] = [];
  if (rule && o.board) {
    const unblocks = (g: LineGoal): number => Number(!rule.unblocks.includes(g.kind));
    const all = waiting.filter(g => g.priority === 'P0' && g.version === o.board && !named.includes(g.id))
      .map((g, i) => ({ g, i })).sort((a, b) => unblocks(a.g) - unblocks(b.g) || a.g.at.localeCompare(b.g.at) || a.i - b.i);
    // A seat the rule gave counts until its goal ends: the limits are «at a time», or one kind would pass through the front goal after goal.
    const per = new Map<string, number>(), runs = o.running ?? [];
    for (const kind of runs) per.set(kind, (per.get(kind) ?? 0) + 1);
    for (const { g } of all) {
      const skip = o.skips?.[g.id];
      if (skip && Date.parse(skip.until) > +o.now) { skipped.push(skip); continue; }
      if (ruled.length + runs.length >= rule.max) break;
      const cap = rule.perKind[g.kind] ?? rule.perKind.other, had = per.get(g.kind) ?? 0;
      if (cap !== undefined && had >= cap) continue;
      per.set(g.kind, had + 1); ruled.push(g.id);
    }
  }
  return { named, ruled, share: rule?.share ?? 1, dropped, skipped };
}

/** The queue with the front woven in: `safe` goals keep their head places, then the named goals, then the ruled ones holding `share` of the places
 *  until they are through, so the rest of the line still moves. Order inside each group is kept. */
export function weaveFront<T extends { readonly id: string }>(queue: readonly T[], pick: Pick<LineFrontPick, 'named' | 'ruled' | 'share'>, safe: (x: T) => boolean): T[] {
  const byId = new Map(queue.map(x => [x.id, x])), front = new Set([...pick.named, ...pick.ruled]);
  const head = queue.filter(safe), taken = new Set(head.map(x => x.id));
  const named = pick.named.map(id => byId.get(id)).filter((x): x is T => !!x && !taken.has(x.id));
  const ruled = pick.ruled.map(id => byId.get(id)).filter((x): x is T => !!x && !taken.has(x.id));
  const rest = queue.filter(x => !taken.has(x.id) && !front.has(x.id));
  const out = [...head, ...named];
  let r = 0, o = 0, credit = 1;
  while (r < ruled.length || o < rest.length) {
    if (r < ruled.length && (credit >= 1 || o >= rest.length)) { out.push(ruled[r++]!); credit = Math.max(0, credit - 1); }
    else if (o < rest.length) out.push(rest[o++]!);
    credit += pick.share;
  }
  return out;
}

/** DSP's next line: the named goals of the last one that still hold their place, the ones added now, and the rules of the policy. A goal the
 *  fleet answered for as placed, or as no longer waiting, leaves the front: its place goes to the next one. */
export function nextFleetLine(prev: FleetLine | null, p: FleetLinePolicy, now: Date, add: readonly Omit<LineFront, 'until'>[] = [], answer: FleetAnswer | null = null): FleetLine {
  const until = (min: number): string => new Date(now.getTime() + min * 60_000).toISOString();
  const gone = new Set(answer && prev && answer.line_at === prev.at ? [...answer.placed.map(x => x.id), ...(answer.dropped ?? []).map(x => x.id)] : []);
  const kept = (prev?.front ?? []).filter(f => f.until && Date.parse(f.until) > now.getTime() && p.frontRules.includes(f.rule) && !gone.has(f.id));
  const fresh = add.filter(a => p.frontRules.includes(a.rule) && !kept.some(k => k.id === a.id)).map(a => ({ ...a, until: until(p.frontTtlMin) }));
  // Urgent goals stand before the other named ones, at most urgent.max of them: the next one enters when one of them got its seat.
  const all = [...kept, ...fresh].filter((f, i, list) => list.findIndex(x => x.id === f.id) === i);
  const front = [...all.filter(f => f.rule === URGENT).slice(0, p.urgent.max), ...all.filter(f => f.rule !== URGENT)].slice(0, p.frontMax);
  return { contract: FLEET_LINE, at: now.toISOString(), until: until(p.ttlMin), by: 'DSP', front, rules: [{ rule: BOARD_P0, ...p.boardP0 }] };
}

/** DSP's line for the fleet, renewed (the DSP tick and DSP's own actions call this): the named goals that still hold their place, `add`, and the
 *  policy's rules. `stateRoot` holds both homes: loop-agents/dsp (the line) and loop-agents/fleet-conductor (the answer). */
export function writeDspFleetLine(stateRoot: string, now: Date, add: ReadonlyArray<{ id: string; rule: string; why?: string }> = []): { urgent: number; refused: string[] } {
  const home = join(stateRoot, 'loop-agents', 'dsp'), p = loadFleetLinePolicy(resolve(import.meta.dir, '../../..'), stateRoot), answer = readFleetAnswer(join(stateRoot, 'loop-agents', 'fleet-conductor'));
  // URGENT-IS-A-RULE-NOT-AN-ASK: the marks left for DSP. Whose mark counts is the policy's word; a mark places nothing by itself.
  const urgent = urgentFront(readUrgentMarks(home), p, now, answer);
  // A TC prescription is a request to DSP, not an assignment. Only name an
  // already verified goal for the same board; the normal fleet admission,
  // contract checks and placement gates remain responsible for the work.
  const requested: Array<{ id: string; rule: string; why: string }> = [];
  try {
    const { owedRx, rxUnitOf } = require('../elan-organ/rx-actor.js') as typeof import('../elan-organ/rx-actor.js');
    const { readConductorLedger } = require('../fleet-conductor/ledger-file.js') as typeof import('../fleet-conductor/ledger-file.js');
    const ledger = readConductorLedger(join(stateRoot, 'loop-agents', 'fleet-conductor', 'ledger.json'));
    for (const rx of owedRx(stateRoot, 'DSP', ['tc']).rows) {
      const unit = rxUnitOf(rx.id);
      const goal = unit && ledger.goals?.[unit.cell];
      if (unit && goal && goal.status === 'verified' && goal.version === unit.board)
        requested.push({ id: unit.cell, rule: 'relay', why: `TC front red ${unit.cell}@${unit.board}` });
    }
  } catch { /* no readable fleet ledger: leave the request for the next DSP tick */ }
  writeFleetLine(home, nextFleetLine(readFleetLineFile(home), p, now, [...urgent.add, ...add, ...requested], answer));
  settleUrgentMarks(urgent);
  return { urgent: urgent.add.length, refused: urgent.refused.map(x => `${x.id}: ${x.why}`) };
}

export const fleetLinePolicyPath = (root: string): string => join(root, 'graphs', 'policies', 'dispatch.yaml');
/** graphs/policies/dispatch.yaml `fleet_line`, with the ops-value ledger on top. Throws on a section that is missing or incomplete. */
export function loadFleetLinePolicy(root: string, stateRoot?: string): FleetLinePolicy {
  const doc = parse(withOpsValuesText('dispatch.yaml', readFileSync(fleetLinePolicyPath(root), 'utf8'), { stateRoot })) as Obj;
  const s = isObj(doc.fleet_line) ? doc.fleet_line : {}, rule = ruleOf(s.board_p0);
  const bp = isObj(s.board_p0) ? s.board_p0 : {}, u = isObj(s.urgent) ? s.urgent : {};
  if (!count(bp.no_front_min) || !Array.isArray(bp.no_front_codes) || !count(s.ttl_min) || !count(s.front_max) || !count(s.front_ttl_min) || !count(s.host_room_rounds) || !rule || !count(u.max) || !count(u.ttl_min)) throw Error('dispatch.yaml fleet_line is incomplete');
  return { ttlMin: s.ttl_min, frontMax: s.front_max, frontTtlMin: s.front_ttl_min, frontRules: names(s.front_rules), hostRoomRounds: s.host_room_rounds, boardP0: rule, noFrontCodes: names(bp.no_front_codes), noFrontMin: bp.no_front_min,
    urgent: { from: names(u.from).map(x => x.toUpperCase()), max: u.max, ttlMin: u.ttl_min } };
}

export interface FleetAnswer {
  readonly contract: typeof FLEET_ANSWER; readonly at: string; readonly run: string; readonly line_at: string | null; readonly line_state: LineState;
  readonly seats: { readonly free: number | null; readonly freeByKind?: Readonly<Record<string, number>> };
  /** Landing/green/waiting are the 20-minute comparison signals for DSP's reversible share step. */
  readonly metrics?: { readonly landings: number; readonly green: number; readonly waiting: number };
  /** The roster rank that was used for this answer, when the conductor could read it. */
  readonly roster?: Readonly<Record<string, number>>;
  readonly laneRank?: Readonly<Record<string, number>>;
  readonly version?: string;
  readonly placed: ReadonlyArray<{ id: string; batch: string | null; host: string | null }>;
  readonly refused: ReadonlyArray<{ id: string; code: string; why: string; owner: string | null }>;
  /** Codes remain visible beside the lane counts; share control only reads `waiting`. */
  readonly waitingByReason?: Readonly<Record<string, number>>;
  readonly waiting: Readonly<Record<string, number>>;
  readonly skipped?: readonly LineSkip[];
  /** named goals that do not wait: unknown, done, running already, or past their front time */
  readonly dropped?: ReadonlyArray<{ id: string; why: string }>;
}
export const writeFleetAnswer = (conductorDir: string, a: FleetAnswer): void => writeAtomic(join(conductorDir, ANSWER_FILE), a);
export function readFleetAnswer(conductorDir: string): FleetAnswer | null {
  try {
    const a = JSON.parse(readFileSync(join(conductorDir, ANSWER_FILE), 'utf8')) as FleetAnswer;
    return a?.contract === FLEET_ANSWER ? a : null;
  } catch { return null; }
}

/** What the conductor remembers between rounds: since when the line is late (said once), and for how many rounds in a row a front goal found no server. */
export interface LineMemory { stale?: { since: string; why: string }; hostRoom: Record<string, number>; asked: string[]; /** goals the rule put in front, until they end */ fronted: string[]; skips: Record<string, LineSkip> }
export function readLineMemory(conductorDir: string): LineMemory {
  try { const m = JSON.parse(readFileSync(join(conductorDir, LINE_STATE_FILE), 'utf8')) as Partial<LineMemory>; return { ...(m.stale ? { stale: m.stale } : {}), hostRoom: isObj(m.hostRoom) ? m.hostRoom as Record<string, number> : {}, asked: names(m.asked), fronted: names(m.fronted), skips: isObj(m.skips) ? Object.fromEntries(Object.entries(m.skips).filter(([id, v]) => isObj(v) && v.id === id && typeof v.code === 'string' && time(v.until))) as Record<string, LineSkip> : {} }; }
  catch { return { hostRoom: {}, asked: [], fronted: [], skips: {} }; }
}
export const writeLineMemory = (conductorDir: string, m: LineMemory): void => writeAtomic(join(conductorDir, LINE_STATE_FILE), m);
/** One round later: goals refused for `code` count one more, the others start again. Returns the goals that just passed `rounds` and were not asked for yet. */
export function countHostRoom(m: LineMemory, refused: ReadonlyArray<{ id: string; code: string }>, front: readonly string[], rounds: number): string[] {
  const next: Record<string, number> = {};
  for (const r of refused) if (r.code === 'host-room' && front.includes(r.id)) next[r.id] = (m.hostRoom[r.id] ?? 0) + 1;
  m.hostRoom = next;
  m.asked = m.asked.filter(id => id in next);
  const due = Object.keys(next).filter(id => next[id]! > rounds && !m.asked.includes(id));
  m.asked.push(...due);
  return due;
}

// ── URGENT-IS-A-RULE-NOT-AN-ASK ─────────────────────────────────────────────────────────────────────────────────────
// S: an urgent goal got its front place when an agent asked the fleet's keeper by hand. Q: how does «urgent» become a rule? A: whoever submits a goal
// may leave a mark (one small file for DSP). The mark is a request; DSP's policy says whose marks count, how many at once and for how long, and DSP
// names those goals in its line. Nothing is placed by the mark itself, and every hold still counts for an urgent goal.
export interface UrgentMark { readonly id: string; readonly by: string; readonly why: string; readonly at: string }
const markFile = (id: string): string => `${id.replace(/[^A-Za-z0-9._-]+/gu, '_').slice(0, 120)}.json`;
/** The goal id of a run of `eln harness ask` (the conductor's row id), or the id itself. */
export const urgentGoalId = (ref: string): string => /^run-/u.test(ref) ? `ELAN-ASK-${ref}`.toUpperCase().replace(/[^A-Z0-9-]+/gu, '-').replace(/-+/gu, '-').slice(0, 80) : ref;
/** Leave the mark: `by` asks DSP to put goal `id` in front. Marking twice keeps the first time. */
export function markUrgent(dspDir: string, m: UrgentMark): void {
  const path = join(dspDir, URGENT_DIR, markFile(m.id));
  if (!existsSync(path)) writeAtomic(path, { id: m.id, by: m.by.toUpperCase(), why: m.why.slice(0, 200), at: m.at });
}
export function readUrgentMarks(dspDir: string): Array<UrgentMark & { readonly file: string }> {
  const dir = join(dspDir, URGENT_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(f => f.endsWith('.json')).sort().flatMap((f) => {
    try { const m = JSON.parse(readFileSync(join(dir, f), 'utf8')) as Partial<UrgentMark>; return typeof m.id === 'string' && typeof m.by === 'string' && time(m.at) ? [{ id: m.id, by: m.by, why: typeof m.why === 'string' ? m.why : '', at: m.at, file: join(dir, f) }] : []; }
    catch { return []; }
  }).sort((a, b) => a.at.localeCompare(b.at));
}
/** DSP's reading of the marks: the goals to name (oldest mark first), the marks that do not count and why, and the ones that are over.
 *  `settled` = goals the fleet answered for as placed or as no longer waiting. A goal the fleet does not know yet keeps its mark: its ask is on the way. */
export function urgentFront(marks: ReadonlyArray<UrgentMark & { readonly file: string }>, p: FleetLinePolicy, now: Date, answer: FleetAnswer | null): { add: Array<Omit<LineFront, 'until'>>; refused: Array<{ file: string; id: string; why: string }>; over: string[] } {
  const settled = new Set(answer ? [...answer.placed.map(x => x.id), ...(answer.dropped ?? []).filter(x => x.why !== 'no such goal').map(x => x.id)] : []);
  const add: Array<Omit<LineFront, 'until'>> = [], refused: Array<{ file: string; id: string; why: string }> = [], over: string[] = [];
  for (const m of marks) {
    if (settled.has(m.id) || Date.parse(m.at) + p.urgent.ttlMin * 60_000 <= now.getTime()) over.push(m.file);
    else if (!p.urgent.from.includes(m.by.toUpperCase())) refused.push({ file: m.file, id: m.id, why: `${m.by} may not mark a goal urgent (dispatch.yaml fleet_line.urgent.from)` });
    else add.push({ id: m.id, rule: URGENT, why: `${m.by}: ${m.why}`.slice(0, 200) });
  }
  return { add, refused, over };
}
/** A mark that does not count is kept beside the others under another name, with the reason: its writer can read why. */
export function settleUrgentMarks(r: Pick<ReturnType<typeof urgentFront>, 'refused' | 'over'>): void {
  for (const f of r.over) rmSync(f, { force: true });
  for (const x of r.refused) { try { writeFileSync(x.file.replace(/\.json$/u, '.refused'), `${JSON.stringify({ id: x.id, why: x.why })}\n`); rmSync(x.file, { force: true }); } catch { /* read again at the next tick */ } }
}
