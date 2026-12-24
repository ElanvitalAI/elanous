// TRIGGER-STEWARD-MULTILANE — the I/O half: reads only existing doors (no new collector) records prescriptions and guarded declaration treatments.
//   registry   = src/loops/trigger-ledger-read (readonly handle · listTriggers ⊕ listFires for retry-wait rows ⊕ launchesSince) ⊕ triggerCadenceMs
//   drift      = loop-logs `trigger-declaration-drift` (the register door's install pass writes it · newest batch only)
//   owners     = src/kit/liaison loadLiaisonMap (actors · the run_concurrency policy owner by action_rights)
//   capacity   = launches in the window ⊕ reserve membership (src/loops/trigger-launch derive/classify — the admission's own rule) ⊕ os load
//   writes     = <stateRoot>/loop-agents/trigger-steward/steward/{latest.md · facts.jsonl · state.json · prescriptions.jsonl · treatments.jsonl}
// Registered declaration drift is treated through the registry update door; other prescriptions retain their existing handoff.
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { lastDriftBatch, newPrescriptions, parseStewardPolicy, stewardCycle, stewardLine, stewardPage, writtenFromLedger,
  type CapacityFacts, type DriftRow, type StewardCycle, type StewardPolicy, type StewardTriggerRow } from './index.js';

export const STEWARD_ID = 'trigger-steward';
const PACKAGE_ROOT = resolve(import.meta.dir, '../../..');
export const STEWARD_POLICY_PATH = join(PACKAGE_ROOT, 'graphs', 'policies', 'trigger-steward.yaml');
export const stewardHome = (stateRoot: string): string => join(stateRoot, 'loop-agents', STEWARD_ID, 'steward');
const TAIL_BYTES = 512 * 1024;

export function loadStewardPolicy(path = STEWARD_POLICY_PATH): StewardPolicy { return parseStewardPolicy(readFileSync(path, 'utf8')); }

function tail(path: string, bytes: number): string {
  if (!existsSync(path)) return '';
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size; const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start); readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return start ? text.slice(text.indexOf('\n') + 1) : text;
  } finally { closeSync(fd); }
}
/**
 * r1 m3: the prescription rows written since `sinceIso` — read backward in chunks until a row older than the cut (or the file start),
 * never a fixed byte tail. null = the cut was not reached within `maxBytes` (policy prescriptions.ledger_scan_max_mb · unmeasured → the caller withholds writes).
 */
export function ledgerSince(path: string, sinceIso: string, maxBytes: number, chunk = 256 * 1024): Record<string, unknown>[] | null {
  if (!existsSync(path)) return [];
  const fd = openSync(path, 'r');
  try {
    const size = fstatSync(fd).size;
    // r1b ②: cut on the newline BYTE and decode whole lines only — a chunk edge inside a multi-byte character (한글 graphId) never
    // splits a row's text.
    let pos = size; let carry = Buffer.alloc(0); const out: Record<string, unknown>[] = [];
    while (pos > 0) {
      if (size - pos >= maxBytes) return null;
      const start = Math.max(0, pos - chunk); const buf = Buffer.alloc(pos - start); readSync(fd, buf, 0, buf.length, start); pos = start;
      const joined = Buffer.concat([buf, carry]);
      const nl = pos > 0 ? joined.indexOf(0x0a) : -1;
      carry = nl >= 0 ? joined.subarray(0, nl) : pos > 0 ? joined : Buffer.alloc(0);
      if (pos > 0 && nl < 0) continue;   // no complete line in this chunk yet
      const whole = nl >= 0 ? joined.subarray(nl + 1) : joined;
      let reached = false;
      for (const r of jsonl(whole.toString('utf8')).reverse()) { if (typeof r.at === 'string' && r.at < sinceIso) reached = true; else out.push(r); }
      if (reached) return out.reverse();
    }
    if (carry.length) for (const r of jsonl(carry.toString('utf8')).reverse()) if (!(typeof r.at === 'string' && r.at < sinceIso)) out.push(r);
    return out.reverse();
  } finally { closeSync(fd); }
}

const jsonl = (text: string): Record<string, unknown>[] => text.split('\n').flatMap(l => { try { const r = JSON.parse(l); return r && typeof r === 'object' ? [r as Record<string, unknown>] : []; } catch { return []; } });

/** `loop.owner` of a declaration — the drift log may carry an absolute path (seat-state trigger files) or a repo-relative one. */
export function declOwner(file: string, root = PACKAGE_ROOT): string | null {
  try {
    const d = readGraphFile(isAbsolute(file) ? file : join(root, file)) as { loop?: { owner?: unknown } } | null;
    return typeof d?.loop?.owner === 'string' ? d.loop.owner : null;
  } catch { return null; }
}

/** The newest install-pass drift batch, each row with its declaration's owner (`loop.owner`) when readable. */
export async function readDriftBatch(stateRoot: string): Promise<DriftRow[]> {
  const { loopCronLogPath } = await import('../../loops/loop-log.js');
  const { TRIGGER_DECLARATION_DRIFT_LOG } = await import('../../loops/trigger-cli.js');
  const rows = jsonl(tail(loopCronLogPath(TRIGGER_DECLARATION_DRIFT_LOG, stateRoot), TAIL_BYTES)).filter(r => typeof r.graphId === 'string');
  return lastDriftBatch(rows).map(r => ({ graphId: String(r.graphId), file: String(r.file ?? ''), registrySha: typeof r.registrySha === 'string' ? r.registrySha : null,
    why: String(r.why ?? ''), owner: typeof r.file === 'string' ? declOwner(r.file) : null, ...(typeof r.at === 'string' ? { at: r.at } : {}) }));
}

async function openRegistryReadonly(stateRoot: string) {
  const { triggerRegistryPath } = await import('../../loops/trigger-ledger-read.js');
  const path = triggerRegistryPath(stateRoot);
  if (!existsSync(path)) return null;
  const { Database } = await import('bun:sqlite');
  return new Database(path, { readonly: true });
}

/** Registry rows through the READ door only (trigger-ledger-read · a readonly handle — no mkdir · CREATE · ALTER · migration on the
 *  live registry) · null = no registry at this state root (the cycle is «미측정», never an empty green). */
export async function readRegistryRows(stateRoot: string, policy: StewardPolicy, now: Date): Promise<StewardTriggerRow[] | null> {
  const db = await openRegistryReadonly(stateRoot);
  if (!db) return null;
  const { listTriggers, listFires } = await import('../../loops/trigger-ledger-read.js');
  const { triggerCadenceMs } = await import('../../loops/trigger-registry.js');
  try {
    return listTriggers(db).map(r => ({ graphId: r.graphId, owner: r.owner, stage: r.stage, lastStatus: r.lastStatus, lastAt: r.lastAt,
      registeredAt: r.registeredAt, cadenceMs: r.stage === 'live' ? triggerCadenceMs(r, policy.conditionCadenceMin, now) : null,
      declSha: r.declSha, loopAgent: r.loopAgent ?? null, ...(r.lane ? { lane: r.lane } : {}), goalDeadlineMin: r.goalDeadlineMin,
      lastError: r.lastStatus === 'retry-wait' ? (listFires(db, r.graphId, 1)[0]?.error ?? null) : null }));
  } finally { db.close(); }
}

/** The run_concurrency policy owner: the liaison-map domain whose A holds that policy in its action_rights · else the policy fallback. */
export async function capacityOwner(policy: StewardPolicy, mapIn?: import('../liaison/index.js').LiaisonMap | null): Promise<string> {
  try {
    const { loadLiaisonMap } = await import('../liaison/index.js');
    const map = mapIn === undefined ? loadLiaisonMap() : mapIn;
    // r1 m2: the right must name this policy key (`<file>#<key>`) or the whole file (no fragment) — a right on another key of the
    // same file is not ownership of run_concurrency.
    const want = `${policy.capacity.policyPath}#${policy.capacity.policyKey}`;
    for (const d of map?.rnr.domains.values() ?? []) {
      if (d.actionRights.policies.some(p => p === want || p === policy.capacity.policyPath) && d.A[0]) return d.A[0];
    }
  } catch { /* fall back */ }
  return policy.capacity.ownerFallback;
}

/** HQ capacity facts for the window — reserve membership by the admission's own rule (derive ⊕ classify), occupancy sampled per minute. */
export async function readCapacityFacts(stateRoot: string, policy: StewardPolicy, rows: readonly StewardTriggerRow[], now: Date,
  o: { loadPerCpu?: number | null; owner?: string } = {}): Promise<CapacityFacts | null> {
  const db = await openRegistryReadonly(stateRoot);
  if (!db) return null;
  const { launchesSince } = await import('../../loops/trigger-ledger-read.js');
  const nowMs = now.getTime(); const from = nowMs - policy.capacity.windowH * 3_600_000;
  let launches: ReturnType<typeof launchesSince>;
  try { launches = launchesSince(db, new Date(from).toISOString()); } finally { db.close(); }
  if (launches === null) return null;
  const tl = await import('../../loops/trigger-launch.js');
  let run = tl.loadRunTimeoutPolicy();
  let members = new Set<string>(); let slots = 0; let ordinarySlots: number | null = null;
  const listed = new Set<string>(run.reserve?.graphs ?? []); const derivedIds = new Set<string>();   // trigger-registry.yaml reserve.graphs — each listed with its reason there
  if (run.reserve) {
    run = { ...run, reserve: tl.deriveReserveMembers(run.reserve, join(PACKAGE_ROOT, 'graphs', 'loop-agents')) };
    const derived = new Set(run.reserve!.graphs.filter(id => !listed.has(id)));
    run = tl.classifyReserve(run, rows.map(r => ({ graphId: r.graphId, ...(r.lane ? { lane: r.lane } : {}), ...(r.goalDeadlineMin !== undefined ? { goalDeadlineMin: r.goalDeadlineMin } : {}) })));
    members = new Set(run.reserve!.graphs); slots = run.reserve!.slots;
    ordinarySlots = Math.max(0, run.hqMax - slots - (run.reserve!.landingCritical?.slots ?? 0));
    for (const id of derived) derivedIds.add(id);
  }
  const spans = launches.map(l => ({ id: l.graphId, s: Math.max(from, Date.parse(l.startedAt)), e: Math.min(nowMs, l.endedAt ? Date.parse(l.endedAt) : nowMs) }))
    .filter(x => Number.isFinite(x.s) && Number.isFinite(x.e) && x.e > x.s);
  const occ: number[] = [];
  for (let t = from; t <= nowMs; t += 60_000) occ.push(spans.filter(x => members.has(x.id) && x.s <= t && t < x.e).length);
  const sorted = [...occ].sort((a, b) => a - b);
  const reserve = slots && occ.length ? { slots, mean: occ.reduce((a, b) => a + b, 0) / occ.length, p90: sorted[Math.floor(0.9 * (sorted.length - 1))]!,
    fullPct: Math.round(100 * occ.filter(x => x >= slots).length / occ.length) } : null;
  const byId = new Map(rows.map(r => [r.graphId, r]));
  // r1 m1: every launch that overlaps the window counts — one started before the window and holding a slot through it is the
  // biggest occupier, not absent. Hours = the overlap (spans) · mean = the run's whole length.
  const agg = new Map<string, { runs: number; ms: number }>();
  for (const x of launches) {
    const s = Date.parse(x.startedAt); const e = x.endedAt ? Date.parse(x.endedAt) : nowMs;
    if (!Number.isFinite(s) || !Number.isFinite(e) || e <= from || s >= nowMs) continue;
    const a = agg.get(x.graphId) ?? { runs: 0, ms: 0 }; a.runs++; a.ms += e - s; agg.set(x.graphId, a);
  }
  const occupied = new Map<string, number>();
  for (const x of spans) occupied.set(x.id, (occupied.get(x.id) ?? 0) + (x.e - x.s));
  const graphs = [...agg.entries()].map(([graphId, a]) => {
    const r = byId.get(graphId);
    const member = members.has(graphId);
    return { graphId, owner: (r?.owner ?? '?').toUpperCase(), member, memberWhy: !member ? null : listed.has(graphId) ? 'listed' as const : derivedIds.has(graphId) ? 'derived' as const : null, runs: a.runs,
      hours: (occupied.get(graphId) ?? 0) / 3_600_000, meanSec: a.ms / a.runs / 1000 };
  });
  const lpc = o.loadPerCpu !== undefined ? o.loadPerCpu : (cpus().length ? loadavg()[0]! / cpus().length : null);
  return { owner: o.owner ?? await capacityOwner(policy), windowH: policy.capacity.windowH, loadPerCpu: lpc, reserve, ordinarySlots, graphs };
}

interface StewardState { retryWait: Record<string, number> }
function readState(path: string): StewardState {
  try { const s = JSON.parse(readFileSync(path, 'utf8')) as Partial<StewardState>; return { retryWait: s.retryWait ?? {} }; } catch { return { retryWait: {} }; }
}

export interface StewardRun { readonly cycle: StewardCycle; readonly line: string; readonly written: number; readonly page: string; readonly unmeasured?: string }

/** One cycle: observe through the existing doors → cycle → own home (page · fact line · state · new prescription rows). */
export async function runStewardCycle(o: { stateRoot: string; now?: Date; policy?: StewardPolicy;
  packageRoot?: string;
  read?: { rows?: StewardTriggerRow[]; drift?: DriftRow[]; actors?: ReadonlySet<string> | null; capacity?: CapacityFacts | null } }): Promise<StewardRun> {
  const now = o.now ?? new Date(); const policy = o.policy ?? loadStewardPolicy();
  const rows = o.read?.rows ?? await readRegistryRows(o.stateRoot, policy, now);
  const home = stewardHome(o.stateRoot); mkdirSync(home, { recursive: true });
  const { repairDeclarationDrift, recoverDriftTreatments } = await import('./repair.js');
  recoverDriftTreatments(o.stateRoot, home);
  if (rows === null) {   // no registry here → «미측정» fact line · no page/state/rows (never an empty green)
    const line = '트리거 감독: 미측정 — 레지스트리 없음(graph-trigger-registry.db)';
    appendFileSync(join(home, 'facts.jsonl'), JSON.stringify({ at: now.toISOString(), line, kpi: null }) + '\n');
    const empty = stewardCycle({ rows: [], drift: [], actors: null, prevRetryWait: {}, nowMs: now.getTime(), policy });
    return { cycle: empty, line, written: 0, page: join(home, 'latest.md'), unmeasured: 'registry-missing' };
  }
  const drift = o.read?.drift ?? await readDriftBatch(o.stateRoot);
  let actors: ReadonlySet<string> | null;
  if (o.read && 'actors' in o.read) actors = o.read.actors ?? null;
  else { const { loadLiaisonMap } = await import('../liaison/index.js'); const map = loadLiaisonMap(); actors = map ? new Set(map.actors.keys()) : null; }
  const capacity = o.read && 'capacity' in o.read ? o.read.capacity ?? null : await readCapacityFacts(o.stateRoot, policy, rows, now).catch(() => null);
  const statePath = join(home, 'state.json'); const state = readState(statePath);
  const cycle = stewardCycle({ rows, drift, actors, prevRetryWait: state.retryWait, nowMs: now.getTime(), policy, capacity });
  const at = now.toISOString();
  const ledger = join(home, 'prescriptions.jsonl');
  // dedup from the ledger itself (one source) — a crash between the append and state.json can no longer repeat rows
  const recent = ledgerSince(ledger, new Date(now.getTime() - policy.reopenAfterMin * 60_000).toISOString(), policy.ledgerScanMaxMb * 1024 * 1024);
  // unmeasured ledger (cut beyond the scan cap) → write nothing this cycle rather than repeat rows
  const fresh = recent === null ? [] : newPrescriptions(cycle.prescriptions, writtenFromLedger(recent), now.getTime(), policy);
  if (fresh.length) appendFileSync(ledger, fresh.map(p => JSON.stringify({ at, by: 'TRIGGER-STEWARD', state: 'open', ...p }) + '\n').join(''));
  const treatments = repairDeclarationDrift({ stateRoot: o.stateRoot, packageRoot: o.packageRoot ?? PACKAGE_ROOT,
    now, drift, prescriptions: recent === null ? [] : cycle.prescriptions.map(p => p.kind === 'reregister'
      ? { ...p, graphIds: cycle.lanes.find(l => l.owner === p.lane)?.driftStale ?? p.graphIds } : p),
    limit: policy.repairMaxPerCycle ?? 0, reopenAfterMin: policy.reopenAfterMin });
  recoverDriftTreatments(o.stateRoot, home);
  const line = stewardLine(cycle);
  appendFileSync(join(home, 'facts.jsonl'), JSON.stringify({ at, line, kpi: cycle.kpi, totals: cycle.totals, rx: fresh.length, treatments }) + '\n');
  const page = join(home, 'latest.md');
  writeFileSync(page + '.tmp', stewardPage(cycle, at)); renameSync(page + '.tmp', page);
  const next: StewardState = { retryWait: Object.fromEntries(cycle.lanes.map(l => [l.owner, l.retryWait.length])) };
  writeFileSync(statePath + '.tmp', JSON.stringify(next)); renameSync(statePath + '.tmp', statePath);
  return { cycle, line, written: fresh.length, page };
}
