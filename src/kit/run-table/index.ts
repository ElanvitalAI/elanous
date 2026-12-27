// RUN-TABLE — one page: every run (goal · body · server · brain · step · last progress · files · last failure), and beside it the servers,
// the brains' limits, the checks and the goals that wait. DSP and RUN-DOCTOR read this page and nothing else for «what runs now».
//
// S: the facts were in the conductor's 62 MB ledger, the mission records, the check desk, the readiness sweep and the allocation snapshot.
// C: each organ read what it knew, so none could say «three runs fail for one cause» or «two runs touch one PR».
// Q: what do both organs read? A: no new ledger. The conductor writes its part (small) whenever it saves its ledger. The other parts are
//    already one file per event or one snapshot, and are read as they are. Each part has the time it was measured. A part that cannot be
//    read is named, never shown as empty.
// 세 얼굴: 관측 = `eln fleet runs` · <conductor>/runs.json / 판단 근거 = graphs/policies/run-table.yaml / 수복과 인계 = readers act (DSP · RUN-DOCTOR).
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { fileDeskStore } from '../gate-desk/index.js';
import { policiesDir } from '../ops-values/reader.js';
import { savedLanded } from '../../land-graph/landed-local.js';
import { walkRates, walksOf, type Walked } from './walks.js';

export const RUNS_FILE = 'runs.json';
/** Free places per server, as the conductor's refill counted them (fleet-conductor/refill.ts writes it). */
export const REFILL_FILE = 'refill.json';
const CONDUCTOR = ['loop-agents', 'fleet-conductor'] as const;

export interface RunRow {
  readonly goal: string; readonly kind: string; readonly body: string; readonly host: string | null; readonly brain: string | null;
  readonly step: string; readonly pr: number | null; readonly head: string | null; readonly batch: string | null;
  readonly startedAt: string | null; readonly progressAt: string | null; readonly files: readonly string[];
  readonly tries: number; readonly lastFailure: string | null; readonly lastRefusal: string | null;
}
export interface RunWait { readonly id: string; readonly kind: string; readonly pr: number | null; readonly status: string; readonly wait?: { readonly since: string; readonly at: string; readonly code: string; readonly why: string; readonly first?: true } }
/** A try that ended without a PR: the material of «the same failure in three runs». */
export interface RunEnd { readonly goal: string; readonly kind: string; readonly pr: number | null; readonly cause: string; readonly said: string | null; readonly host: string | null; readonly brain: string | null; readonly body: string | null; readonly at: string }
export interface RunHost { readonly host: string; readonly ready: boolean; readonly failed: readonly string[]; readonly diskPercent: number | null; readonly build: string | null; readonly memory: string | null; readonly at: string | null }
export interface RunBrain { readonly brain: string; readonly account: string | null; readonly left: number | null; readonly why: string }
export interface RunCheck { readonly kind: string; readonly pr: number | null; readonly head: string | null; readonly host: string | null; readonly state: string; readonly since: string }
/** `at` = when it was measured (null = never read) · `late` = older than the policy allows · `why` = it could not be read */
export interface RunPart { readonly at: string | null; readonly late: boolean; readonly why?: string }
export interface RunTable {
  readonly at: string; readonly tookMs: number; readonly runs: readonly (RunRow & { readonly quiet: boolean; readonly alsoOnPr: readonly string[] })[];
  readonly waits: readonly RunWait[]; readonly ended: readonly RunEnd[]; readonly hosts: readonly RunHost[]; readonly brains: readonly RunBrain[]; readonly checks: readonly RunCheck[];
  /** free seats of the fleet (null = not measured) */ readonly seats: number | null; readonly mainRed: string | null;
  /** Per-server empty places and blocked servers; a missing explanation is explicitly unread. */
  readonly emptySeats: readonly { readonly host: string; readonly seats: number; readonly why: string }[];
  /** what the bodies that ended did on their graph (null = not read) */ readonly walks: Walked | null;
  readonly parts: Readonly<Record<string, RunPart>>;
}
export interface RunTablePolicy { readonly endedMs: number; readonly quietMs: number; readonly lateMs: number; readonly walksMs: number }

const HOUR = (h: number) => h * 3_600_000; // not-policy: hours to milliseconds
const MINUTE = (m: number) => m * 60_000; // not-policy: minutes to milliseconds
export function runTablePolicy(text = readFileSync(join(policiesDir(), 'run-table.yaml'), 'utf8')): RunTablePolicy {
  const raw = parse(text) as Record<string, unknown>;
  const n = (k: string): number => { const v = raw[k]; if (typeof v !== 'number' || !(v > 0)) throw new Error(`run-table.yaml: ${k} must be a positive number`); return v; };
  return { endedMs: HOUR(n('ended_h')), quietMs: MINUTE(n('quiet_min')), lateMs: MINUTE(n('late_min')), walksMs: HOUR(n('walks_h')) };
}

interface LedgerGoal {
  id: string; kind: string; status: string; at: string; progressAt?: string; why?: string; cls?: string; summary?: string; host?: string; pr?: number | null; attempts: number;
  repairHead?: string; files?: string[]; wait?: RunWait['wait']; rejected?: { cause: string }; batch?: string;
}
interface LedgerBatch {
  id: string; host: string; goals: string[]; at: string; state: string; resourceBody?: string; executionPath?: string; brain?: { model?: string } | null; brainRan?: string;
  missionVerifiedAt?: string | null; lastReplyAt?: string; repairHeads?: Record<string, string>; shipping?: true; splitPending?: string; adopted?: { endedAt?: string }; finishedAt?: string; outcomes?: { goal: string; class: string; reason: string; wallMin: number | null; body: string; walk?: string; brainRan?: string }[]; produced?: Record<string, string>;
}
export interface RunLedger { readonly goals: Readonly<Record<string, LedgerGoal>>; readonly batches: Readonly<Record<string, LedgerBatch>> }
export interface ConductorPart { readonly at: string; readonly runs: readonly RunRow[]; readonly waits: readonly RunWait[]; readonly ended: readonly RunEnd[]; readonly walks?: Omit<Walked, 'rates'> }

const line = (s: string | undefined | null, max = 200): string | null => s?.replace(/\s+/gu, ' ').trim().slice(0, max) || null;
const later = (...at: (string | null | undefined)[]): string | null => at.filter((x): x is string => !!x).sort().at(-1) ?? null;
const prOf = (g: LedgerGoal): number | null => g.pr ?? (Number(/^(?:LAND-REPAIR|PR-REPAIR)-(\d+)/u.exec(g.id)?.[1]) || null);
const bodyOf = (b: LedgerBatch): string => b.resourceBody ?? b.executionPath ?? 'mission';
const brainOf = (b: LedgerBatch | undefined): string | null => b?.brainRan ?? b?.brain?.model ?? null;

/** The conductor's part of the page, from its ledger. */
export function conductorPart(l: RunLedger, now: Date, p: Pick<RunTablePolicy, 'endedMs' | 'walksMs'>): ConductorPart {
  const runs: RunRow[] = [], waits: RunWait[] = [], ended: RunEnd[] = [];
  for (const b of Object.values(l.batches)) {
    if (b.state !== 'placed') continue;
    for (const id of b.goals) {
      const g = l.goals[id];
      if (g?.batch && g.batch !== b.id) continue;   // it runs in another batch now
      runs.push({
        goal: id, kind: g?.kind ?? 'unknown', body: bodyOf(b), host: b.host, brain: brainOf(b), batch: b.id,
        step: b.shipping ? 'shipping' : b.splitPending ? 'answered, HQ has not taken it' : b.adopted?.endedAt ? 'ended' : b.missionVerifiedAt === null ? 'starting' : 'working',
        pr: g ? prOf(g) : null, head: b.repairHeads?.[id] ?? g?.repairHead ?? null, startedAt: b.at, progressAt: later(b.at, b.missionVerifiedAt, b.lastReplyAt),
        files: g?.files ?? [], tries: g?.attempts ?? 0, lastFailure: line(g?.summary), lastRefusal: line(g?.rejected?.cause),
      });
    }
  }
  for (const g of Object.values(l.goals)) {
    if (g.status === 'verified' || g.status === 'routed') waits.push({ id: g.id, kind: g.kind, pr: prOf(g), status: g.status, ...(g.wait ? { wait: g.wait } : {}) });
    const at = g.progressAt ?? g.at;
    if ((g.status !== 'carded' && g.status !== 'failed') || +now - Date.parse(at) >= p.endedMs) continue;
    const b = g.batch ? l.batches[g.batch] : undefined;
    ended.push({ goal: g.id, kind: g.kind, pr: prOf(g), cause: g.cls ?? line(g.why) ?? 'not named', said: line(g.summary), host: g.host ?? b?.host ?? null, brain: brainOf(b), body: b ? bodyOf(b) : null, at });
  }
  return { at: now.toISOString(), runs, waits, ended, walks: walksOf(Object.values(l.batches), l.goals, now, p.walksMs) };
}
/** The conductor calls this whenever it saves its ledger. The page is an observation: it never stops a save. */
export function writeRuns(dir: string, l: RunLedger, now: Date): void {
  try {
    const file = join(dir, RUNS_FILE), tmp = `${file}.${process.pid}.tmp`;
    mkdirSync(dir, { recursive: true }); writeFileSync(tmp, `${JSON.stringify(conductorPart(l, now, runTablePolicy()))}\n`); renameSync(tmp, file);
  } catch (e) { console.error(`run-table: the conductor's part was not written: ${String(e).slice(0, 160)}`); }
}

const json = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const text = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

function missionRuns(stateRoot: string, now: Date, p: RunTablePolicy): RunRow[] {
  const dir = join(stateRoot, 'agent-missions'), out: RunRow[] = [];
  let names: string[];
  try { names = readdirSync(dir); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []; throw e; }
  for (const name of names) {
    if (!/^[\w-]+\.json$/u.test(name) || +now - statSync(join(dir, name)).mtimeMs > p.endedMs) continue;
    const m = json<Record<string, unknown>>(join(dir, name));
    if (m.status !== 'running') continue;
    out.push({ goal: text(m.missionId) ?? name, kind: 'mission', body: 'mission', host: 'hq', brain: text(m.model) ?? text(m.agent), step: 'working', pr: null, head: null, batch: null,
      startedAt: text(m.createdAt), progressAt: text(m.updatedAt), files: [], tries: 0, lastFailure: null, lastRefusal: null });
  }
  return out;
}
function deskChecks(stateRoot: string): RunCheck[] {
  return fileDeskStore(join(stateRoot, 'gate-desk')).open().map(j => {
    const q = j.params as unknown as Record<string, unknown>, pr = Number(q.pr);
    return { kind: j.kind, pr: Number.isInteger(pr) && pr > 0 ? pr : null, head: text(q.head), host: j.host ?? null, state: j.status, since: j.startedAt ?? j.queuedAt };
  });
}
interface ReadinessFile { at?: string; results?: { host: string; outcome?: string; failed?: string[]; diskPercent?: number; measuredAt?: string; checks?: { id: string; value?: string }[] }[] }
function hostFacts(stateRoot: string): { at: string | null; rows: RunHost[] } {
  const f = json<ReadinessFile>(join(stateRoot, 'host-readiness', 'last.json'));
  return { at: f.at ?? null, rows: (f.results ?? []).map(r => {
    const said = (id: string) => line(r.checks?.find(c => c.id === id)?.value, 80);
    return { host: r.host, ready: r.outcome === 'ready', failed: r.failed ?? [], diskPercent: r.diskPercent ?? null, build: said('eln_version'), memory: said('memory'), at: r.measuredAt ?? null };
  }) };
}
interface AllocationFile { writtenAt?: string; reviewRouting?: { supply?: { member: string; accounts?: { account: string; headroom?: number | null; why?: string }[] }[] } }
function brainRoom(stateRoot: string): { at: string | null; rows: RunBrain[] } {
  const f = json<AllocationFile>(join(stateRoot, 'llm-allocation', 'snapshot.json'));
  return { at: f.writtenAt ?? null, rows: (f.reviewRouting?.supply ?? []).flatMap(s => (s.accounts ?? []).map(a => ({ brain: s.member, account: a.account, left: a.headroom ?? null, why: line(a.why, 120) ?? '' }))) };
}

/** The page. Each part is read on its own: one that fails or is old is named in `parts`, and the others stand. */
export function readRunTable(stateRoot: string, now: Date, p: RunTablePolicy = runTablePolicy()): RunTable {
  const began = performance.now(), parts: Record<string, RunPart> = {}, dir = join(stateRoot, ...CONDUCTOR), read = now.toISOString();
  const part = <T>(name: string, none: T, get: () => { at: string | null; rows: T }): T => {
    try { const r = get(); parts[name] = { at: r.at, late: r.at === null || +now - Date.parse(r.at) > p.lateMs }; return r.rows; }
    catch (e) { parts[name] = { at: null, late: true, why: String(e).slice(0, 160) }; return none; }
  };
  const fleet = part<ConductorPart | null>('fleet', null, () => { const f = json<ConductorPart>(join(dir, RUNS_FILE)); return { at: f.at, rows: f }; });
  const savedFile = () => json<{ goals?: Record<string, { at?: string; head?: string }>; hosts?: Record<string, { stuck?: boolean; failed?: number; since?: string; why?: string }> }>(join(dir, 'checkpoints.json'));
  // work a body saved at HQ is a sign of progress that the ledger does not have
  const saved = part<Record<string, { at?: string; head?: string }>>('saved', {}, () => ({ at: read, rows: savedFile().goals ?? {} }));
  // CHECKPOINT-PULL-STUCK-TOLD: a server whose saved work HQ cannot read is named here until a read works; the conductor counts, this only shows
  const stuck = parts.saved!.why ? [] : Object.entries(savedFile().hosts ?? {}).filter(([, h]) => h.stuck);
  if (stuck.length) parts.saved = { at: read, late: true, why: stuck.map(([host, h]) => `the work saved on ${host} was not read ${h.failed} times in a row since ${h.since}: ${line(h.why, 80)}`).join(' · ') };
  const missions = part<RunRow[]>('missions', [], () => ({ at: read, rows: missionRuns(stateRoot, now, p) }));
  const checks = part<RunCheck[]>('checks', [], () => ({ at: read, rows: deskChecks(stateRoot) }));
  const hosts = part<RunHost[]>('hosts', [], () => hostFacts(stateRoot)), brains = part<RunBrain[]>('brains', [], () => brainRoom(stateRoot));
  const room = part<Record<string, number> | null>('seats', null, () => {
    const r = json<{ at?: string; room?: Record<string, number> }>(join(dir, REFILL_FILE));
    return { at: r.at ?? null, rows: r.room ?? null };
  });
  const seats = room ? Object.values(room).reduce((n, x) => n + Math.max(0, x), 0) : null;
  const reasons = part<Record<string, string>>('empty-seat-reasons', {}, () => {
    const r = json<{ at?: string; hosts?: Record<string, unknown> }>(join(dir, 'empty-seat-reasons.json'));
    if (!r.hosts || typeof r.hosts !== 'object' || Array.isArray(r.hosts)) throw new Error('empty seat reasons not read');
    if (!r.at || !Number.isFinite(Date.parse(r.at))) throw new Error('empty seat reason time not read');
    return { at: r.at, rows: Object.fromEntries(Object.entries(r.hosts).filter((row): row is [string, string] => typeof row[1] === 'string' && !!row[1].trim())) };
  });
  const currentReasons = parts['empty-seat-reasons']?.late ? {} : reasons;
  const emptySeats = [...new Set([...Object.keys(room ?? {}), ...Object.keys(currentReasons)])].flatMap(host => {
    const n = room?.[host] ?? 0, why = currentReasons[host];
    return n > 0 || why ? [{ host, seats: n, why: why ?? 'reason not read' }] : [];
  });
  const mainRed = part<string | null>('main', null, () => {
    const m = json<{ checkedAt?: string; breaches?: string[]; why?: string }>(join(stateRoot, 'land-graph', 'main-red-kpi.json'));
    return { at: m.checkedAt ?? null, rows: m.breaches?.length ? line(m.why) : null };
  });
  const walks = part<Walked | null>('walks', null, () => {
    if (!fleet?.walks) throw new Error('the conductor has not written what the bodies did');
    const landed = savedLanded(stateRoot), rows = fleet.walks.rows.map(r => ({ ...r, landed: r.pr === null ? false : landed ? landed(r.pr) : null }));
    return { at: fleet.at, rows: { ...fleet.walks, rows, rates: walkRates(rows) } };
  });
  const all = [...(fleet?.runs ?? []), ...missions].map(r => {
    const s = saved[r.goal];
    return s?.at && r.startedAt && s.at > r.startedAt ? { ...r, progressAt: later(r.progressAt, s.at), head: s.head ?? r.head } : r;
  });
  const runs = all.map(r => ({ ...r, quiet: r.progressAt !== null && +now - Date.parse(r.progressAt) > p.quietMs, alsoOnPr: r.pr === null ? [] : all.filter(o => o !== r && o.pr === r.pr).map(o => o.goal) }));
  return { at: read, tookMs: Math.round(performance.now() - began), runs, waits: fleet?.waits ?? [], ended: fleet?.ended ?? [], hosts, brains, checks, seats, emptySeats, mainRed, walks, parts };
}
