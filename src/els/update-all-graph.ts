// UPDATE-ALL-GRAPH (대표 12-01 09:4x «update all 도 그래프러너로 변환해주세요»): the steps of graphs/triggers/els-update-all.yaml.
// Each step is one `cmd:` node (src/els/update-all-graph-node.ts <step>) that reads and writes the wave ledger
// (update-all-wave.ts) and prints {"outcome": …} for the runner's edge map. This file holds the step logic behind ports, so
// sims drive the same code with injected hosts · seats · rail door · incident ledger.
//
//   actor → install → enumerate → remote → migrate → baton → report   (every migrate outcome — ok · waiting · fail · error — passes baton)
//
// 12-01 failures this closes: ① rc 124 at the rail's 7 min cap with 2 seats still waiting and no state to continue from →
// waits live in the wave ledger and the graph's own trigger resumes them on the next tick · ② a run with no actor → the actor
// node refuses through the rail ledger door (incident rail-actor-missing) and nothing moves · ③ `local-els-owner-unavailable`
// printed «Migration requested for an unknown number of seats» with migrated 0 / waiting 0 → enumerate fails, one incident,
// and a run whose target count is unknown never reports success.
import type { UpdateAllIncidentDoor } from './update-all-incident.js';
import { recordRemoteUpdateIncidents, recordUnidentifiedTabIncidents, updateAllIncidentOwner, updateAllRunIncidentKey,
  UPDATE_ALL_INCIDENT_DETECTOR } from './update-all-incident.js';
import { isTriggersMonitor, railUpdateSummaryLine, updateAllElsTabs, updateAllReasonText, updateInstallProgress, updateRemoteHost, updateResultsTable, updateSummary,
  type UpdateAllDeps, type UpdateResultRow } from './update-all.js';
import { heldByOther, newWave, type UpdateWave, type WaveIo } from './update-all-wave.js';
import { seatUpdateHoldLine, type SeatUpdateHold } from './seat-update-hold.js';
import { HERDR_HOST_NAME } from './herdr-host.js';
import { AUTO_ACTING_SEATS, opBackOnDesired } from './baton.js';

export const UPDATE_ALL_STEPS = ['actor', 'install', 'enumerate', 'remote', 'migrate', 'baton', 'report'] as const;
export type UpdateAllStep = typeof UPDATE_ALL_STEPS[number];

/** How long one migrate node waits for turn boundaries before it hands the rest to the next tick (well under a 7 min cap). */
export const MIGRATE_SLICE_MS = 4 * 60 * 1000; // not-policy: node time slice below the recipe timeout (graphs/triggers/recipes.yaml els-update-all-migrate)
/** A lock whose heartbeat is older than this belongs to a dead run. */
export const WAVE_LOCK_STALE_MS = 15 * 60 * 1000; // not-policy: above the longest node heartbeat gap
/** A wave still waiting after this many ticks or this age is exhausted: failed + one incident to the owner. */
export const WAVE_MAX_TICKS = 20; // not-policy: ~2 h of 2 min cooldown + 4 min slices
export const WAVE_MAX_AGE_MS = 3 * 60 * 60 * 1000; // not-policy: a rail wave older than the next 2 h rail is stale

/** Reasons that are an incident (a repair owner must act), not only a refusal line. */
const INCIDENT_REASONS = ['local-els-owner-unavailable', 'els-list-unavailable', 'target-count-unknown', 'turn-boundary-wait-exhausted'] as const;

const SHA = /^[a-f0-9]{40}$/i;
const NON_ELN = ['codex', 'claude', 'grok', 'shell'];

export interface UpdateAllGraphInput {
  readonly launch?: 'cli' | 'tick';
  readonly actor?: string | null;
  readonly actorBasis?: string | null;
  readonly sender?: string | null;
  readonly approved?: boolean;
  readonly expectedDesired?: string | null;
}

export interface RailPort {
  open(actor: { actor: string; basis: string } | null, target: string | null): { ok: true; id: string } | { ok: false; reason: string; incidentKey: string | null };
  close(id: string, actor: string, r: { rc: number; outcome: 'ok' | 'failed'; detail: string; target: string | null }): void;
}

export interface UpdateAllGraphPorts {
  readonly wave: WaveIo;
  readonly now: () => Date;
  readonly runId: string;
  readonly input: UpdateAllGraphInput;
  /** The actor of this process from env (rail.yaml actor env) — a tick with no wave actor uses it. */
  readonly liveActor: () => { actor: string; basis: string } | null;
  readonly rail: RailPort;
  /** The live engine ports for `sender` (prepare = the guarded OP install with the CLI's approval). */
  readonly deps: (sender: () => string | null, o: { approved: boolean; expectedDesired: string | undefined; onInstall: (status: string) => void }) => UpdateAllDeps;
  readonly incidents: UpdateAllIncidentDoor | null;
  readonly ownerOf?: (key: string) => string | null;
  readonly sliceMs?: number;
  readonly log?: (line: string) => void;
  /** The els server's OP acting lease (status · auto-return). Absent = nothing to return (sims without a baton). */
  readonly baton?: BatonPort;
  /** SEAT-UPDATE-HOLD-KNOB: while this returns a hold the migrate step moves nothing — the wave keeps its carries and stays resumable. */
  readonly hold?: () => SeatUpdateHold | null;
}

export interface BatonPort {
  status(): Promise<{ owner: string; acting: string } | null>;
  giveBack(memo: string): Promise<boolean>;
}

export interface StepResult { readonly outcome: string; readonly detail?: string }

const touch = (w: UpdateWave, p: UpdateAllGraphPorts): UpdateWave => {
  const at = p.now().toISOString();
  w.updatedAt = at;
  if (w.lock && w.lock.runId === p.runId) w.lock = { runId: p.runId, at };
  return w;
};

function failWave(w: UpdateWave, p: UpdateAllGraphPorts, reason: string): StepResult {
  w.reason = reason;
  p.wave.write(touch(w, p));
  return { outcome: 'fail', detail: reason };
}

function senderOf(w: UpdateWave): () => string | null { return () => w.sender; }

function engineDeps(w: UpdateWave, p: UpdateAllGraphPorts): UpdateAllDeps {
  return p.deps(senderOf(w), { approved: p.input.approved === true, expectedDesired: p.input.expectedDesired ?? undefined,
    onInstall: status => { w.install = status; } });
}

/** One step against the wave ledger. Never throws for an expected refusal — the outcome names it. */
export async function runUpdateAllStep(step: UpdateAllStep, p: UpdateAllGraphPorts): Promise<StepResult> {
  const launch = p.input.launch ?? 'tick';
  const prior = p.wave.read();
  if (step === 'actor') {
    if (heldByOther(prior, p.runId, p.now(), WAVE_LOCK_STALE_MS)) return { outcome: 'busy', detail: `wave held by run ${prior!.lock!.runId}` };
    if (launch === 'tick') {
      if (!prior || prior.phase !== 'waiting') return { outcome: 'idle', detail: prior ? `wave ${prior.phase}` : 'no wave' };
      if (prior.ticks >= WAVE_MAX_TICKS || p.now().getTime() - Date.parse(prior.startedAt) > WAVE_MAX_AGE_MS) {
        prior.lock = { runId: p.runId, at: p.now().toISOString() };
        prior.reason = 'turn-boundary-wait-exhausted';
        prior.railRequestId = null;
        p.wave.write(touch(prior, p));
        return { outcome: 'exhausted', detail: `${Object.keys(prior.waits).length} seat(s) never reached a turn boundary` };
      }
    }
    // A CLI launch continues a waiting wave (the carried seats are not asked twice); anything else starts a new wave.
    const w: UpdateWave = prior && prior.phase === 'waiting' && (launch === 'tick' || !p.input.expectedDesired
      || prior.desired?.toLowerCase() === p.input.expectedDesired.toLowerCase()) ? prior : newWave(p.now(), launch);
    w.launch = launch;
    const actor = p.input.actor ? { actor: p.input.actor, basis: p.input.actorBasis ?? 'caller' }
      : launch === 'tick' && w.actor ? { actor: w.actor, basis: 'wave' } : p.liveActor();
    if (launch === 'cli') w.sender = p.input.sender ?? null;
    const req = p.rail.open(actor, p.input.expectedDesired ?? w.desired);
    if (!req.ok) {
      // RAIL-ACTOR-LEDGER: the door refused (rail-actor-missing incident to the rail owner) — nothing installs, nothing moves.
      // A refused tick leaves a waiting wave as it was (its seats stay carried); a refused launch records the refusal.
      if (w !== prior) { w.phase = 'failed'; w.reason = `rail ledger refused: ${req.reason}`; w.rc = 1;
        if (req.incidentKey) w.incidents = [...w.incidents, req.incidentKey]; p.wave.write(touch(w, p)); }
      return { outcome: 'refused', detail: `${req.reason}${req.incidentKey ? ` · incident ${req.incidentKey}` : ''}` };
    }
    w.actor = actor!.actor; w.actorBasis = actor!.basis; w.railRequestId = req.id;
    w.ticks += 1; w.phase = 'running'; w.reason = null; w.rc = null;
    w.lock = { runId: p.runId, at: p.now().toISOString() };
    p.wave.write(touch(w, p));
    return { outcome: 'ok', detail: `actor ${w.actor} (${w.actorBasis})` };
  }
  if (!prior || prior.lock?.runId !== p.runId) return { outcome: 'fail', detail: 'wave not held by this run (actor node did not run)' };
  const w = prior;
  if (step === 'install') {
    if (w.launch === 'tick' || w.sender !== 'OP') return { outcome: 'ok', detail: w.launch === 'tick' ? 'tick: install done by the launch' : 'not OP: install verified by its owner' };
    try { await engineDeps(w, p).prepare?.(); }
    catch (error) { return failWave(w, p, error instanceof Error ? error.message : String(error)); }
    p.wave.write(touch(w, p));
    return { outcome: 'ok', detail: w.install ?? 'installed' };
  }
  if (step === 'enumerate') {
    const deps = engineDeps(w, p);
    const sender = w.sender;
    if (sender !== 'OP' && sender !== 'RES-INFRA') return failWave(w, p, 'operator-seat-required');
    const { desired, installed } = deps.target();
    if (p.input.expectedDesired && w.launch === 'cli' && desired?.toLowerCase() !== p.input.expectedDesired.toLowerCase()) return failWave(w, p, 'approved-desired-changed');
    if (!desired || !installed || !SHA.test(desired) || !SHA.test(installed) || desired.toLowerCase() !== installed.toLowerCase())
      return failWave(w, p, 'desired-build-not-installed');
    let listing: Awaited<ReturnType<UpdateAllDeps['list']>>;
    try { listing = await deps.list(); }
    catch { return failWave(w, p, 'els-list-unavailable'); }
    if (!Array.isArray(listing.panes) || !Array.isArray(listing.hosts)) return failWave(w, p, 'invalid-els-list');
    if (listing.hostsProblem || listing.rejectedHosts?.length) return failWave(w, p, 'els-host-registry-invalid');
    if (!listing.hosts.some(host => host.reach === 'local')) return failWave(w, p, 'local-els-owner-unavailable');
    if (w.desired && w.desired.toLowerCase() !== desired.toLowerCase()) { w.waits = {}; w.remote = {}; w.rows = []; }
    w.desired = desired; w.installed = installed;
    const live = listing.panes.filter(pane => pane.state !== 'exited' && !NON_ELN.includes(pane.kind ?? '') && !isTriggersMonitor(pane));
    const localNames = new Set(listing.hosts.filter(h => h.reach === 'local').map(h => h.name));
    w.targets = { local: live.filter(pane => localNames.has(pane.host)).length,
      remote: live.filter(pane => !localNames.has(pane.host) && pane.host !== HERDR_HOST_NAME).length };
    p.wave.write(touch(w, p));
    return { outcome: 'ok', detail: `targets local ${w.targets.local} · remote ${w.targets.remote}` };
  }
  if (step === 'remote') {
    const deps = engineDeps(w, p);
    let listing: Awaited<ReturnType<UpdateAllDeps['list']>>;
    try { listing = await deps.list(); } catch { return failWave(w, p, 'els-list-unavailable'); }
    const hosts = listing.hosts.filter(host => host.reach !== 'local');
    // Hosts in parallel, each its own result; a host already updated in this wave is not caught up twice.
    await Promise.all(hosts.map(async host => {
      if (w.remote[host.name]?.result === 'updated') return;
      const panes = listing.panes.filter(pane => pane.host === host.name);
      const out = await updateRemoteHost(deps, host, panes, w.desired!);
      const attempts = (w.remote[host.name]?.attempts ?? 0) + 1;
      w.remote[host.name] = { result: out.rows.find(r => r.tab === `${host.name}:*`)?.result ?? 'skipped', rows: out.rows,
        ...(out.requested !== undefined ? { requested: out.requested } : {}), attempts };
      p.wave.write(touch(w, p));
    }));
    const failed = hosts.filter(h => w.remote[h.name]?.result === 'failed').map(h => h.name);
    p.wave.write(touch(w, p));
    return { outcome: 'ok', detail: `${hosts.length} host(s)${failed.length ? ` · failed ${failed.join(', ')}` : ''}` };
  }
  if (step === 'migrate') {
    // SEAT-UPDATE-HOLD-KNOB: a held migrate moves nothing. The carries and the waiting phase stay
    // exactly as they are, so the tick after the hold lifts (or its deadline passes) resumes the wave.
    const hold = p.hold?.();
    if (hold) return { outcome: 'waiting', detail: `0 row(s) moved · ${seatUpdateHoldLine(hold)}` };
    const deps = engineDeps(w, p);
    const remote = Object.values(w.remote);
    const result = await updateAllElsTabs({
      ...deps, prepare: undefined, expectedDesired: w.desired ?? undefined,
      remoteRows: { rows: remote.flatMap(h => h.rows), ...(remote.every(h => h.requested !== undefined) ? { requested: remote.reduce((n, h) => n + h.requested!, 0) } : {}) },
      carried: w.waits,
      onWaits: waits => { w.waits = waits; if (Object.keys(waits).length) w.phase = 'waiting'; p.wave.write(touch(w, p)); },
      timeoutMs: p.sliceMs ?? MIGRATE_SLICE_MS,
      carryDeferredOp: true,
    });
    w.rows = result.rows; w.requested = result.requested ?? null; w.waits = result.waits ?? {}; w.engineOk = result.ok;
    if (result.reason && !(result.reason === 'no-tabs' && (Object.keys(w.waits).length || result.ok))) w.reason = result.reason;
    p.wave.write(touch(w, p));
    const waiting = Object.keys(w.waits).length;
    return { outcome: waiting ? 'waiting' : 'ok', detail: `${result.rows.length} row(s)${waiting ? ` · ${waiting} seat(s) carried to the next tick` : ''}` };
  }
  if (step === 'baton') return batonStep(w, p);
  // report — the one place that closes the rail row, raises / resolves incidents and releases the wave.
  return report(w, p);
}

/** BATON-RETURN-NOT-TIED-TO-UPDATE-ALL: whatever migrate did (finished · sliced · failed · crashed), the automatic OP acting lease
 *  is checked here: OP live on the desired build → give it back; OP still carried at its turn boundary → kept (the next tick and
 *  the server's own probe return it). Never blocks the report. */
async function batonStep(w: UpdateWave, p: UpdateAllGraphPorts): Promise<StepResult> {
  if (!p.baton) return { outcome: 'ok', detail: 'no baton port' };
  try {
    const lease = await p.baton.status();
    if (!lease) return { outcome: 'ok', detail: 'no OP acting lease' };
    if (lease.owner !== 'OP' || !AUTO_ACTING_SEATS.includes(lease.acting)) return { outcome: 'ok', detail: `lease ${lease.owner}→${lease.acting} is not an automatic one — left alone` };
    const seats = engineDeps(w, p).seats();
    if (opBackOnDesired(seats, w.desired, Date.parse(w.startedAt) - 1)) {
      const back = await p.baton.giveBack(`update-all graph: OP live on ${w.desired?.slice(0, 12) ?? '?'} — lease ${lease.acting} → OP returned`);
      return { outcome: 'ok', detail: back ? `returned from ${lease.acting}` : 'return pending (server probe returns it)' };
    }
    return { outcome: 'ok', detail: 'OP' in w.waits ? `kept by ${lease.acting}: OP still at its turn boundary (next tick)` : `kept by ${lease.acting}: no live OP on the desired build yet (server probe returns it)` };
  } catch (error) { return { outcome: 'ok', detail: `baton check failed: ${error instanceof Error ? error.message : String(error)} (server probe returns it)` }; }
}

function hasFailedRows(rows: readonly UpdateResultRow[]): boolean {
  return rows.some(row => row.result === 'failed'
    || (row.tab.endsWith(':*') && row.result !== 'updated' && row.result !== 'skipped'));
}

function report(w: UpdateWave, p: UpdateAllGraphPorts): StepResult {
  const ownerOf = p.ownerOf ?? updateAllIncidentOwner;
  const now = p.now();
  const waiting = Object.keys(w.waits).length;
  const lines: string[] = [];
  const failedRows = hasFailedRows(w.rows);
  // A run that cannot say how many seats it asked never reports success (12-01 «unknown number of seats» with rc 0) — unless a
  // failed remote host already explains it (that host is its own incident).
  if (w.requested === null && w.rows.length && !w.reason && !failedRows) w.reason = 'target-count-unknown';
  // RAIL-UPDATE-RC-SEMANTICS + RAIL-UPDATE-RC-NON-ELN: carried turn-boundary waits and all-skipped waves (non-eln / exited /
  // loop-view) stay rc 0, while empty zero-tab hosts (no rows and no carried waits) fail closed with reason='no-tabs' / rc 1.
  const allSkipped = w.rows.length > 0 && w.rows.every(row => row.result === 'skipped');
  const progressed = w.rows.some(row => row.result === 'updated') || waiting > 0 || allSkipped;
  if (!w.reason && !w.rows.length && !waiting && w.desired) w.reason = 'no-tabs';
  const failed = !!w.reason || failedRows || !progressed;
  // Incidents: remote hosts · unidentified tabs (rows) ⊕ the run reasons above (one key per reason) — all one owner.
  lines.push(...recordRemoteUpdateIncidents(w.rows, p.incidents, now, ownerOf));
  lines.push(...recordUnidentifiedTabIncidents(w.rows, p.incidents, { now, ownerOf }).lines);
  for (const reason of INCIDENT_REASONS) {
    const key = updateAllRunIncidentKey(reason);
    if (w.reason === reason) {
      const owner = ownerOf(key);
      if (!p.incidents) lines.push(`incident ledger unavailable — ${key} not raised`);
      else if (!owner) lines.push(`incident ${key} not raised — no owner in liaison-map.yaml or rail.yaml`);
      else {
        const res = p.incidents.raise({ key, owner, by: UPDATE_ALL_INCIDENT_DETECTOR,
          detail: `els update-all: ${reason}${waiting ? ` · waiting ${Object.keys(w.waits).join(', ')}` : ''} · wave ${w.startedAt} · ticks ${w.ticks}` }, now);
        lines.push(`incident ${key} ${res.outcome}${res.error ? ` (${res.error})` : ''} · owner ${owner}`);
        if (!w.incidents.includes(key)) w.incidents = [...w.incidents, key];
      }
    } else if (!failed && p.incidents?.resolve(key, { by: UPDATE_ALL_INCIDENT_DETECTOR, why: 'els update-all wave completed' }, now)) lines.push(`incident ${key} resolved`);
  }
  const exhausted = w.reason === 'turn-boundary-wait-exhausted';
  w.phase = waiting && !exhausted ? 'waiting' : failed ? 'failed' : 'done';
  w.rc = failed ? 1 : 0;
  const summaryLine = railUpdateSummaryLine(w.rows, waiting);
  const railDetail = `${summaryLine} · ${w.phase}${w.reason ? ` · ${w.reason}` : ''}`;
  if (w.railRequestId && w.actor) {
    try { p.rail.close(w.railRequestId, w.actor, { rc: w.rc, outcome: failed ? 'failed' : 'ok', detail: railDetail, target: w.desired }); }
    catch { /* the wave ledger is the record */ }
  }
  for (const line of lines) p.log?.(line);
  w.lock = null;
  w.updatedAt = now.toISOString();
  p.wave.write(w);
  return { outcome: failed ? 'fail' : w.phase === 'waiting' ? 'waiting' : 'ok', detail: railDetail };
}

/** The CLI door's text from the wave ledger: the same reason line · summary · table as before ⊕ one line for carried seats. */
/** RAIL-RELIABILITY-1210: «not done yet» is not «failed» — the rail reads this rc as in-progress (no [RAIL FAIL], no els kick). */
export const UPDATE_ALL_IN_PROGRESS_RC = 75; // EX_TEMPFAIL

export function renderUpdateAllWave(w: UpdateWave | null, actorOutcome: StepResult | null, cwd: string): { stdout: string; stderr: string; rc: number } {
  // A second door while a wave runs: that wave owns the migration — in progress, not a failure (12-10 11:40 rail read it as rc 1).
  if (actorOutcome?.outcome === 'busy') return { stdout: '', stderr: `els update-all: in-progress — another update-all run holds the wave (${actorOutcome.detail ?? ''}) — it continues there\n`, rc: UPDATE_ALL_IN_PROGRESS_RC };
  if (actorOutcome?.outcome === 'refused') return { stdout: '', stderr: `els update-all: rail ledger refused: ${actorOutcome.detail ?? ''}\n`, rc: 1 };
  if (!w) return { stdout: '', stderr: 'els update-all: graph produced no wave ledger\n', rc: 1 };
  const waiting = Object.entries(w.waits);
  const stderr = w.install ? `${updateInstallProgress(w.install as 'updated', w.requested ?? undefined)}\n` : '';
  const stdout = `${w.reason ? `els update-all: ${updateAllReasonText(w.reason, w.sender, cwd)}\n` : ''}${updateSummary(w.rows)}\n${updateResultsTable(w.rows)}\n`
    + (waiting.length ? `Carried to the next tick: ${waiting.length} seat(s) at their turn boundary (${waiting.map(([seat]) => seat).join(', ')}) — graph els-update-all resumes them\n` : '');
  // Older completed waves can record rc 1 for a turn-boundary carry after a successful install.
  const carriedOnly = w.rc === 1 && w.phase === 'waiting' && !w.lock && waiting.length > 0 && !w.reason
    && (w.install === 'updated' || w.install === 'already up to date (skipped)') && !hasFailedRows(w.rows);
  // A wave still locked with no rc yet (seats carried to graph ticks · the OP baton deferred) is in progress: the graph finishes it.
  // A failed row or a run reason is still a failure now — only «not finished» becomes in-progress.
  const inProgress = w.rc == null && !!w.lock && !w.reason && !hasFailedRows(w.rows);
  if (inProgress) return { stdout: `${stdout}In progress: wave ${w.lock!.runId} continues in graph els-update-all (${railUpdateSummaryLine(w.rows, waiting.length)})\n`, stderr, rc: UPDATE_ALL_IN_PROGRESS_RC };
  return { stdout, stderr, rc: carriedOnly ? 0 : (w.rc ?? 1) };
}

/** Rows a sim or test expects for a host — re-exported for the node entry's progress lines. */
export type { UpdateResultRow };
