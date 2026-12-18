// kit/elan-organ/sources — live facts for an organ's shadow tick (ELAN-ORGANS). A source is named in organ.yaml `form.source`;
// an unknown name is unreadable (null), never an empty list. Members: a resident Elan is up when its own contract file
// (kit/elan-resident elanContractPath — written every tick of a resident Elan) is younger than `members_fresh_min`, down when
// older, unobserved when absent. Task Elans have no live slots in shadow (nothing is launched) · hands are not read in shadow
// (null — slots do not wait for a hand; the hand board is exercised by the sims until the live slice).
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { openCases, readCases } from '../case-ledger/index.js';
import { elanContractPath } from '../elan-resident/contract.js';
import { stageSignals } from '../stage-slots/index.js';
import { readStageSignals, stageSignalsPath } from '../stage-slots/live.js';
import type { OrganSpec } from './spec.js';
import { weaveDoneUnits } from './weave-done.js';
import type { MemberStatus, OrganFacts } from './tick.js';

type Pending = NonNullable<OrganFacts['pending']>;

/** One refused PR as the land ledger last decided it (head · class · reason · whose move is next). */
export interface RefusedRow { readonly pr: number; readonly head: string | null; readonly at: string; readonly since?: string; readonly cls: string | null; readonly why: string | null; readonly nextOwner: string | null }

/** The land graph's VERDICT events (a decision · a land-step refusal · a landing): `noticed` · `card` · `stall` · `receipt.*` …
 *  rows interleave with them and say nothing about whether the PR is refused now (12-06: the latest-of-any-event rule found 0
 *  refused PRs while 5 waited on a hand). */
const VERDICT_EVENTS: ReadonlySet<string> = new Set(['refused', 'decision', 'landing', 'landed']);

/** `land-ledger-refused` rows: PRs whose latest land-graph VERDICT event is a refusal (`refused` · `decision` action `refuse`) —
 *  synthetic rows skipped. Reads the ledger file itself (land-graph.ts landHome · ledger.jsonl) — importing the land graph module
 *  would pull the whole landing stack into a read view. A torn line is skipped (the same rule as land-graph readLedger). */
export function landLedgerRefusedRows(stateRoot: string): RefusedRow[] | string {
  const p = join(stateRoot, 'land-graph', 'ledger.jsonl');
  if (!existsSync(p)) return 'no land ledger on this state root';
  try {
    const last = new Map<number, RefusedRow & { refused: boolean }>();
    for (const l of readFileSync(p, 'utf8').split('\n')) {
      if (!l) continue;
      let r: { pr?: unknown; event?: unknown; action?: unknown; at?: unknown; synthetic?: unknown; head?: unknown; cls?: unknown; why?: unknown; next?: { owner?: unknown } | null };
      try { r = JSON.parse(l) as typeof r; } catch { continue; }
      if (r.synthetic || typeof r.pr !== 'number' || typeof r.event !== 'string' || typeof r.at !== 'string' || !VERDICT_EVENTS.has(r.event)) continue;
      const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
      const head = str(r.head);
      const cls = str(r.cls);
      const refused = r.event === 'refused' || (r.event === 'decision' && r.action === 'refuse');
      const prior = last.get(r.pr);
      const since = refused && prior?.refused && prior.head === head && prior.cls === cls ? prior.since ?? prior.at : r.at;
      last.set(r.pr, { pr: r.pr, at: r.at, ...(since !== r.at ? { since } : {}), head, cls,
        why: str(r.why), nextOwner: str(r.next?.owner), refused });
    }
    return [...last.values()].filter(r => r.refused).map(({ refused: _r, ...row }) => row);
  } catch (e) { return `land ledger unreadable: ${String(e).slice(0, 120)}`; }
}

async function landLedgerRefused(stateRoot: string): Promise<Pending | string> {
  const rows = landLedgerRefusedRows(stateRoot);
  return typeof rows === 'string' ? rows : rows.map(r => ({ id: String(r.pr), since: r.at }));
}

/** `elan-escalation`: missions whose single Elan's captain chose form-organ (kit/elan-organ/escalate.ts) — one JSON line each in
 *  `<state>/elan-organ/escalations.jsonl` ({ id, since, files? }); the latest line per id wins, `closed: true` drops it. */
async function elanEscalations(stateRoot: string): Promise<Pending | string> {
  const p = join(stateRoot, 'elan-organ', 'escalations.jsonl');
  if (!existsSync(p)) return 'no escalation ledger on this state root';
  const last = new Map<string, { since: string; files?: string[]; closed?: boolean }>();
  for (const l of readFileSync(p, 'utf8').split('\n')) {
    if (!l) continue;
    try {
      const r = JSON.parse(l) as { id?: unknown; since?: unknown; files?: unknown; closed?: unknown };
      if (typeof r.id === 'string' && typeof r.since === 'string') last.set(r.id, { since: r.since, ...(Array.isArray(r.files) ? { files: r.files.map(String) } : {}), closed: r.closed === true });
    } catch { /* a torn line is skipped */ }
  }
  return [...last.entries()].filter(([, r]) => !r.closed).map(([id, r]) => ({ id, since: r.since, ...(r.files ? { files: r.files } : {}) }));
}

export interface LandStageObservation {
  readonly ledgerKey: string;
  readonly staleDiverts: readonly { readonly id: string; readonly since: string }[];
  readonly trains: readonly { readonly id: string; readonly since: string; readonly cars: number }[];
  readonly stageSlots: unknown;
  readonly stage: 'land';
  readonly queueDepth: number | null;
  readonly waitP50Min: number | null;
  readonly signalAgeMs: number | null;
  /** Queue presence is not eligibility: the train owns admission and review. */
  readonly eligibleSupply: null;
}

/** Read the train ledger and guardian snapshot without treating queued PRs as eligible cars. */
export function landStageObservation(stateRoot: string, now = new Date()): LandStageObservation | string {
  const ledgerKey = join(stateRoot, 'land-graph', 'train.jsonl');
  const snapshot = join(stateRoot, 'loop-agents', 'guardian', 'stage-slots.json');
  try {
    const lines = readFileSync(ledgerKey, 'utf8').split('\n');
    const stageSlots: unknown = JSON.parse(readFileSync(snapshot, 'utf8'));
    const staleDiverts: { id: string; since: string }[] = [];
    const trains: { id: string; since: string; cars: number }[] = [];
    lines.forEach((line, index) => {
      if (!line) return;
      let row: { event?: unknown; at?: unknown; cars?: unknown };
      try { row = JSON.parse(line) as typeof row; } catch { return; }
      if (typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at)) || Date.parse(row.at) > now.getTime()) return;
      const id = `${ledgerKey}:${index + 1}`;
      if (row.event === 'train.stale-divert') staleDiverts.push({ id, since: row.at });
      if (row.event === 'train.compose' && Array.isArray(row.cars)) trains.push({ id, since: row.at, cars: row.cars.length });
    });
    const signal = stageSignals(readStageSignals(stageSignalsPath(stateRoot)), 'land').filter(row => row.at <= now.getTime()).at(-1);
    const land = (stageSlots as { stages?: { land?: { waitP50Min?: unknown } } } | null)?.stages?.land;
    const waitP50Min = typeof land?.waitP50Min === 'number' && Number.isFinite(land.waitP50Min) ? land.waitP50Min : null;
    return { ledgerKey, staleDiverts, trains, stageSlots, stage: 'land', queueDepth: signal?.waiting ?? null,
      waitP50Min, signalAgeMs: signal ? now.getTime() - signal.at : null, eligibleSupply: null };
  } catch (error) {
    return `land stage observation unreadable: ${String(error).slice(0, 120)}`;
  }
}

/** A decision is a handoff to TRAIN-MANAGER, never permission to launch a train or promote a PR. */
export interface LandStageDecision {
  readonly input: LandStageObservation;
  readonly staleDiverts: number;
  readonly singleCarRatio: number | null;
  readonly order: 'main-first' | 'unchanged';
  readonly slots: { readonly current: number | null; readonly target: number | null };
  readonly blocked: string | null;
}

/** Fold one observation using the declared organ thresholds and formation window. */
export function decideLandStage(spec: OrganSpec, observation: LandStageObservation, now: Date): LandStageDecision {
  if (spec.form.source !== 'land-stage') throw new Error('land-stage decision requires its own source');
  const target = (name: string): number => {
    const kpi = spec.contract.kpis.find(k => k.name === name && k.dir === 'at_most');
    if (!kpi || !Number.isFinite(kpi.target)) throw new Error(`missing land-stage policy: ${name}`);
    return kpi.target;
  };
  const since = now.getTime() - spec.form.windowMin * 60_000;
  const within = (at: string): boolean => Date.parse(at) >= since && Date.parse(at) <= now.getTime();
  const staleDiverts = observation.staleDiverts.filter(row => within(row.since)).length;
  const trains = observation.trains.filter(row => within(row.since));
  const singleCarRatio = trains.length ? trains.filter(row => row.cars === 1).length / trains.length : null;
  const stage = (observation.stageSlots as { stages?: { land?: { cap?: unknown } } } | null)?.stages?.land;
  const current = typeof stage?.cap === 'number' && Number.isSafeInteger(stage.cap) && stage.cap > 0 ? stage.cap : null;
  const congested = singleCarRatio !== null && singleCarRatio > target('single_car_ratio');
  return {
    input: observation,
    staleDiverts,
    singleCarRatio,
    order: staleDiverts > target('stale_diverts') ? 'main-first' : 'unchanged',
    slots: { current, target: current },
    blocked: current === null ? 'landing slot cap unobserved' : congested && observation.eligibleSupply === null
      ? 'eligible supply unobserved; no expansion or PR promotion' : null,
  };
}

type SourceResult = Pending | string | { pending: Pending; landStage: LandStageObservation };
async function landStage(stateRoot: string, now: Date): Promise<SourceResult> {
  const observation = landStageObservation(stateRoot, now);
  return typeof observation === 'string' ? observation : {
    pending: [
      ...observation.staleDiverts,
      ...observation.trains.filter(train => train.cars === 1).map(({ id, since }) => ({ id, since })),
    ],
    landStage: observation,
  };
}

/** OP organ (OP-ELAN-ORGAN-DECL): the rows COS admitted to OP (`decision: op`) inside the window — read from the COS intake ledger
 *  (<state>/cos/intake.jsonl · src/kit/cos-capacity). No ledger yet = a quiet organ (no units), not an unreadable one. */
async function opIntake(stateRoot: string, now: Date): Promise<SourceResult> {
  const p = join(stateRoot, 'cos', 'intake.jsonl');
  if (!existsSync(p)) return [];
  const out: { id: string; since: string }[] = [];
  for (const line of readFileSync(p, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let r: { id?: unknown; at?: unknown; decision?: unknown };
    try { r = JSON.parse(line); } catch { continue; }
    if (r.decision !== 'op' || typeof r.id !== 'string' || typeof r.at !== 'number' || r.at > now.getTime()) continue;
    out.push({ id: r.id, since: new Date(r.at).toISOString() });
  }
  return out;
}

/** Federation health sweep organ (FEDERATION-HEALTH-SWEEP-AUTONOMOUS): anomalies from latest 11-step observation. */
async function fedHealthSweepSource(stateRoot: string, now: Date): Promise<SourceResult> {
  const p = join(stateRoot, 'elan', 'organs', 'fed-health-sweep', 'observation.json');
  if (!existsSync(p)) return [];
  try {
    const obs = JSON.parse(readFileSync(p, 'utf8')) as { at?: unknown; findings?: Array<{ checkId?: unknown; subject?: unknown }> };
    const at = typeof obs.at === 'string' && Date.parse(obs.at) <= now.getTime() ? obs.at : now.toISOString();
    return (obs.findings ?? [])
      .filter((f): f is { checkId: string; subject: string } => typeof f.checkId === 'string' && typeof f.subject === 'string')
      .map(f => ({ id: `${f.checkId}:${f.subject}`, since: at }));
  } catch {
    return [];
  }
}

/** Coordinator organs (UX-SUPER-ELAN-LIVE · MK-SUPER-ELAN-LIVE · TC-SUPER-ELAN-LIVE · No shadow mode): `seat-cells:<SEAT>` = the seat's
 *  open work — yellow cells whose owner (the assignment's owner, else the feature's) is SEAT on the board window
 *  (graphs/policies/coordinator-organs.yaml board_window: the first N boards not yet cut, in cut order = current..current+N-1) ·
 *  ordered board → priority (priority_order) → longest wait · unit id `<cell>@<board>` · since = the assignment's updated_at.
 *  Read from <state>/release/features.sqlite (the file the coordinators' wake watches). No ledger = a quiet organ (no units). */
// #47893 pregate release-build-gate: the policy loader lives in coordinator-organ-policy.ts (this file holds a main-guarded await —
// a require() of it breaks the bundle) · re-exported here for its readers
export { loadCoordinatorOrganPolicy, type CoordinatorOrganPolicy } from './coordinator-organ-policy.js';
import { loadCoordinatorOrganPolicy, type CoordinatorOrganPolicy } from './coordinator-organ-policy.js';
export function seatCellRows(stateRoot: string, seat: string, now: Date, policy: CoordinatorOrganPolicy = loadCoordinatorOrganPolicy()): Pending | string {
  const p = join(stateRoot, 'release', 'features.sqlite');
  if (!existsSync(p)) return [];
  try {
    const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
    const db = new Database(p, { readonly: true });
    try {
      const boards = (db.query('SELECT version FROM release_schedules WHERE cut_at > ?1 ORDER BY cut_at, version LIMIT ?2')
        .all(now.toISOString(), policy.boardWindow) as { version: string }[]).map(b => b.version);
      if (!boards.length) return [];
      const rows = db.query(`SELECT a.feature_id AS id, a.version AS version, a.updated_at AS since, a.priority AS priority FROM assignments a
        JOIN features f ON f.id = a.feature_id WHERE a.status = 'yellow' AND COALESCE(NULLIF(a.owner, ''), f.owner) = ?1
        AND a.version IN (${boards.map(() => '?').join(', ')})`).all(seat, ...boards) as { id: string; version: string; since: string; priority: string | null }[];
      const rank = (pr: string | null): number => { const k = pr ? policy.priorityOrder.indexOf(pr) : -1; return k < 0 ? policy.priorityOrder.length : k; };
      // TC-STALE-PRESCRIPTION-CLOSE (12-18): a cell whose PR already landed carries `landed` — it waits on its judge receipt, not a hand
      const landed = (require('./cell-landed.js') as typeof import('./cell-landed.js')).landedCellsOf(stateRoot, rows.map(r => ({ id: r.id, version: r.version })));
      return rows.filter(r => Number.isFinite(Date.parse(r.since)))
        .sort((a, b) => boards.indexOf(a.version) - boards.indexOf(b.version) || rank(a.priority) - rank(b.priority) || Date.parse(a.since) - Date.parse(b.since) || a.id.localeCompare(b.id))
        .map(r => { const pr = landed.get(`${r.id}@${r.version}`); return { id: `${r.id}@${r.version}`, since: new Date(Date.parse(r.since)).toISOString(), ...(pr !== undefined ? { landed: pr } : {}) }; });
    } finally { db.close(); }
  } catch (e) { return `seat-cells:${seat}: ${(e as Error).message}`; }
}

/** #47893 r1t m5 (TC-STALE-PRESCRIPTION-CLOSE): one cell's own state for the stale-close check — read directly, never inferred from
 *  «not in pending» · inWindow = its board is one of the window's uncut boards · null = the cell is not on the ledger (never closed). */
export interface SeatCellState { readonly status: string; readonly owner: string | null; readonly inWindow: boolean; readonly landed?: number }
export function seatCellStates(stateRoot: string, units: readonly string[], now: Date, policy: CoordinatorOrganPolicy = loadCoordinatorOrganPolicy(),
  confirm?: (pr: number) => boolean): Map<string, SeatCellState> {
  const out = new Map<string, SeatCellState>();
  const p = join(stateRoot, 'release', 'features.sqlite');
  if (!units.length || !existsSync(p)) return out;
  const { Database } = require('bun:sqlite') as typeof import('bun:sqlite');
  const db = new Database(p, { readonly: true });
  const cells: Array<{ id: string; version: string; unit: string; status: string; owner: string | null; inWindow: boolean }> = [];
  try {
    const boards = new Set((db.query('SELECT version FROM release_schedules WHERE cut_at > ?1 ORDER BY cut_at, version LIMIT ?2')
      .all(now.toISOString(), policy.boardWindow) as { version: string }[]).map(b => b.version));
    const q = db.query(`SELECT a.status AS status, COALESCE(NULLIF(a.owner, ''), f.owner) AS owner FROM assignments a JOIN features f ON f.id = a.feature_id
      WHERE a.feature_id = ?1 AND a.version = ?2`);
    for (const unit of units) {
      const at = unit.lastIndexOf('@'); if (at <= 0) continue;
      const id = unit.slice(0, at); const version = unit.slice(at + 1);
      const r = q.get(id, version) as { status: string; owner: string | null } | null;
      if (r) cells.push({ id, version, unit, status: r.status, owner: r.owner, inWindow: boards.has(version) });
    }
  } finally { db.close(); }
  const landed = (require('./cell-landed.js') as typeof import('./cell-landed.js')).landedCellsOf(stateRoot, cells.map(c => ({ id: c.id, version: c.version })), ...(confirm ? [confirm] : []));
  for (const c of cells) { const pr = landed.get(c.unit); out.set(c.unit, { status: c.status, owner: c.owner, inWindow: c.inWindow, ...(pr !== undefined ? { landed: pr } : {}) }); }
  return out;
}

/** DESIGN-DEBUG-ORGAN-SPLIT — open immune cases whose antigen id (`<zone>.<antigen>` · graphs/policies/immune.yaml) starts with
 *  `prefix`, read from the zone's case domain `immune-<zone>` (kit/case-ledger). One unit per open case. An open case is current
 *  work however old it is — since = `now` (its age is the case ledger's SLA · overdueCases, not the organ's formation window, so a
 *  case left open past window_min is never dropped). A resolved/escalated case is no longer work. desktop-debug forms on
 *  `immune:desktop.layout.`. */
export function immuneCaseRows(stateRoot: string, prefix: string, now: Date): Pending | string {
  const zone = prefix.split('.')[0] ?? '';
  if (!/^[a-z][a-z0-9-]*$/u.test(zone)) return `immune source needs <zone>.<antigen prefix> (got ${prefix})`;
  return openCases(readCases(stateRoot, `immune-${zone}`)).flatMap(c => {
    const sig = (c.meta as { signature?: { zone?: unknown; antigen?: unknown } } | undefined)?.signature;
    const antigen = typeof sig?.zone === 'string' && typeof sig.antigen === 'string' ? `${sig.zone}.${sig.antigen}` : c.id;
    return antigen.startsWith(prefix) ? [{ id: c.id, since: now.toISOString() }] : [];
  });
}

const SOURCES: Readonly<Record<string, (stateRoot: string, now: Date) => Promise<SourceResult>>> = {
  'land-ledger-refused': landLedgerRefused,
  'elan-escalation': elanEscalations,
  'land-stage': landStage,
  'op-intake': opIntake,
  'fed-health-sweep': fedHealthSweepSource,
};
/** Parameterised families (`<family>:<arg>`) — the argument is the organ's own scope (a seat address). */
const SOURCE_FAMILIES: Readonly<Record<string, (arg: string) => (stateRoot: string, now: Date) => Promise<SourceResult>>> = {
  'seat-cells': (seat) => async (stateRoot, now) => seatCellRows(stateRoot, seat, now),
  // DESIGN-DEBUG-ORGAN-SPLIT: `immune:<zone>.<antigen prefix>` — open immune cases of that antigen family (immuneCaseRows)
  immune: (prefix) => async (stateRoot, now) => immuneCaseRows(stateRoot, prefix, now),
  // WEAVE-ORGAN-SIGNAL-TRIGGER: `weave:<id>.done` — one unit per announced done run of weave <id> (kit/elan-organ/weave-done.ts)
  weave: (arg) => async (stateRoot) => (arg.endsWith('.done') ? weaveDoneUnits(stateRoot, arg.slice(0, -'.done'.length)) : `weave source needs <id>.done (got ${arg})`),
};
export const organSourceNames = (): string[] => [...Object.keys(SOURCES), ...Object.keys(SOURCE_FAMILIES).map(f => `${f}:<arg>`)];
function sourceFor(name: string): ((stateRoot: string, now: Date) => Promise<SourceResult>) | null {
  if (Object.hasOwn(SOURCES, name)) return SOURCES[name]!;
  const at = name.indexOf(':');
  const fam = at > 0 ? name.slice(0, at) : '';
  const arg = at > 0 ? name.slice(at + 1).trim() : '';
  return Object.hasOwn(SOURCE_FAMILIES, fam) && arg ? SOURCE_FAMILIES[fam]!(arg) : null;
}

export function residentStatus(stateRoot: string, agent: string, nowMs: number, freshMin: number): MemberStatus | null {
  const p = elanContractPath(stateRoot, agent);
  if (!existsSync(p)) return null;
  return nowMs - statSync(p).mtimeMs <= freshMin * 60_000 ? 'up' : 'down'; // not-policy: unit conversion (min → ms)
}

export async function liveOrganFacts(spec: OrganSpec, stateRoot: string, now: Date): Promise<OrganFacts> {
  const src = sourceFor(spec.form.source);
  const got = src ? await src(stateRoot, now) : `no source adapter named ${spec.form.source} (known: ${organSourceNames().join(', ')})`;
  const members: Record<string, MemberStatus> = {};
  for (const m of spec.members) if (m.kind === 'resident') {
    const s = residentStatus(stateRoot, m.agent!, now.getTime(), spec.membersFreshMin);
    if (s) members[m.role] = s;
  }
  if (typeof got === 'string') return { pending: null, unreadable: got, members, hands: null };
  if ('landStage' in got) return { pending: got.pending, landStage: got.landStage, members, hands: null };
  return { pending: got, members, hands: null };
}

/** Run a single observation and record a decision without starting or modifying the train. */
export async function recordLandStageDecision(stateRoot: string, now: Date): Promise<LandStageDecision> {
  const { loadOrgans } = await import('./spec.js');
  const { organDir } = await import('./store.js');
  const organ = loadOrgans().find(row => row.name === 'land-stage');
  if (!organ?.spec || organ.spec.level !== 'live') throw new Error(`land-stage organ unavailable: ${organ?.errors.join('; ') ?? 'missing'}`);
  const facts = await liveOrganFacts(organ.spec, stateRoot, now);
  if (!facts.landStage) throw new Error(facts.unreadable ?? 'land-stage observation missing');
  const decision = decideLandStage(organ.spec, facts.landStage, now);
  const dir = organDir(stateRoot, organ.spec.id);
  mkdirSync(dir, { recursive: true });
  appendFileSync(join(dir, 'decisions.jsonl'), `${JSON.stringify({ at: now.toISOString(), organ: organ.spec.id, ...decision })}\n`);
  return decision;
}

if (import.meta.main && process.argv[2] === 'land-stage-tick') {
  const { effectiveInstanceRoot } = await import('../../instance/resolve.js');
  try {
    const decision = await recordLandStageDecision(effectiveInstanceRoot(), new Date());
    console.log(JSON.stringify({ outcome: 'ok', result: decision }));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: String(error) }));
    process.exitCode = 1;
  }
}
