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
import { recordRemoteBuildLagIncidents, recordRemoteUpdateIncidents, recordUnidentifiedTabIncidents, updateAllIncidentOwner, updateAllRunIncidentKey,
  UPDATE_ALL_INCIDENT_DETECTOR } from './update-all-incident.js';
import { buildCountsLine, countTabBuilds, inferredPaneSeat, livePaneRows, isTriggersMonitor, railUpdateSummaryLine, updateAllElsTabs, updateAllReasonText, updateInstallProgress, updateRemoteHost, updateResultsTable, updateSummary,
  type UpdateAllDeps, type UpdateResultRow } from './update-all.js';
import { heldByOther, newWave, type UpdateWave, type WaveIo } from './update-all-wave.js';
import { seatUpdateHoldLine, type SeatUpdateHold } from './seat-update-hold.js';
import { partialHostsVerdict } from '../kit/stage-ledger/partial-hosts-verdict.js';
import { worldRailEligible } from '../kit/stage-ledger/rail-world-install.js';
import type { ResourceFacts } from '../kit/resource-facts/types.js';
import { HERDR_HOST_NAME } from './herdr-host.js';
import type { WaitingSinceIo, WaitingSinceMap } from './remote-waiting-since.js';
import { loadUpdateAllPolicy, type RemoteBuildLagRow } from './update-all.js';
import { AUTO_ACTING_SEATS, opBackOnDesired } from './baton.js';
import { isOpFaceSeat } from '../seat/director-seat.js';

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
  recoverInterrupted?(id: string, actor: string): boolean;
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
  /** RAIL-UPDATE-ALL-PARTIAL-HOSTS: the world's ACTIVE hosts → `eligible` (kit/stage-ledger worldRailEligible · the rail install's rule)
   *  or `deferred` (active but not eligible · degraded …). An els host absent here (unknown · retired · removed) holds «ghost tabs».
   *  null/absent = the world facts are unreadable → no filter (every host asked, as before). */
  readonly worldHosts?: () => ReadonlyMap<string, WorldHostClass> | null;
  /** Re-read at report time. A remote can go down after enumeration. */
  readonly registry?: () => Pick<ResourceFacts, 'hosts' | 'retiredHosts'>;
  readonly retiredSeats?: () => ReadonlySet<string>;
  /** REMOTE-WAITING-FOREVER-NO-INCIDENT: when each remote tab first answered waiting (kept across waves). Absent = no lag incidents. */
  readonly waitingSince?: WaitingSinceIo;
}

/**
 * REMOTE-WAITING-FOREVER-NO-INCIDENT: the remote tabs of the asked hosts as build-lag rows — a tab still `waiting` lags by the time since
 * it FIRST answered waiting for this desired build (kept in `since` across waves); an `updated` tab is current (its entry drops).
 * Pure: returns the rows and the next ledger. Tabs of hosts no longer asked keep their entries (a deferred host is not «recovered»).
 */
export function remoteWaitingLag(w: Pick<UpdateWave, 'remote' | 'desired'>, since: WaitingSinceMap, nowMs: number, thresholdMin: number, asked: readonly string[]):
  { rows: RemoteBuildLagRow[]; next: WaitingSinceMap } {
  const next: WaitingSinceMap = { ...since };
  const rows: RemoteBuildLagRow[] = [];
  const desired = (w.desired ?? '').toLowerCase();
  for (const host of asked) {
    for (const row of w.remote[host]?.rows ?? []) {
      if (row.tab.endsWith(':*')) continue;
      if (row.result === 'updated') {
        delete next[row.tab];
        rows.push({ host, tab: row.tab, seat: row.seat, installedSha: desired, runningSha: desired, status: 'current', lagMinutes: 0, exceedsThreshold: false });
      } else if (row.result === 'waiting') {
        const prior = next[row.tab];
        const start = prior && prior.desired === desired ? prior.since : new Date(nowMs).toISOString();
        next[row.tab] = { since: start, desired };
        // r1 m2: whole minutes rounded UP — the shared remoteBuildLagIncidents compares `lagMinutes > threshold`, so 60 min 30 s (61) is
        // over a 60-min threshold and 59 min 59 s (60) is not; flooring would have missed 60:01–60:59.
        const elapsedMs = Math.max(0, nowMs - Date.parse(start));
        const lagMinutes = Math.ceil(elapsedMs / 60_000);
        rows.push({ host, tab: row.tab, seat: row.seat, installedSha: desired, runningSha: 'unknown', status: 'lagging', lagMinutes, exceedsThreshold: elapsedMs > thresholdMin * 60_000 });
      }
    }
  }
  return { rows, next };
}

export type WorldHostClass = 'eligible' | 'deferred';
/** REMOTE-WAITING-FOREVER-NO-INCIDENT r1 m1 — matches the liaison `els-update-all(...)?:` owner row like the run reasons. */
export const WAITING_SINCE_UNREADABLE_KEY = 'els-update-all:waiting-since-unreadable';

/** The live worldHosts port: the world's ACTIVE hosts classed by the rail's rule. Facts that own no host row (no ledger and no policy
 *  read → only `source: 'default'` fallback hosts) are unreadable → null (no filter), never an empty map that ghosts every host. */
export function worldHostClasses(facts: Pick<ResourceFacts, 'hosts'>): ReadonlyMap<string, WorldHostClass> | null {
  if (!facts.hosts.some(h => h.source !== 'default')) return null;
  // a default (unregistered) host is not rail-eligible → deferred, never a ghost: only the world's own rows decide «not in the world»
  return new Map(facts.hosts.map(h => [h.host, worldRailEligible(h, '') ? 'eligible' as const : 'deferred' as const]));
}
/** RAIL-UPDATE-ALL-PARTIAL-HOSTS ② (OP 12-17): two kinds of skipped host, never mixed — a ghost (the world does not have it, or retired
 *  it: clean its tabs) and a deferred one (active but not healthy, e.g. degraded: the next wave takes it again once it is healthy). */
export const GHOST_HOST_CAUSE = 'ghost-host';
export const DEFERRED_HOST_CAUSE = 'deferred-degraded';
export const ghostHostIncidentKey = (host: string): string => `els-update-all-ghost-host:${host}`;
/** r1c m2: the world-facts port answered nothing usable — matches the liaison `els-update-all(...)?:` owner row like the run reasons. */
export const WORLD_FACTS_UNREADABLE_KEY = 'els-update-all:world-facts-unreadable';
export const deferredHostIncidentKey = (host: string): string => `els-update-all-deferred-degraded:${host}`;
const hostOfTab = (tab: string): string => tab.slice(0, Math.max(0, tab.indexOf(':')));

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

function waitForInstall(w: UpdateWave, p: UpdateAllGraphPorts, desired: string | null | undefined): StepResult {
  if (!w.backgroundId || !desired || !SHA.test(desired)) return failWave(w, p, 'desired-build-not-installed');
  const now = p.now();
  if (w.installWait?.desired !== desired) w.installWait = { desired, since: now.toISOString() };
  if (now.getTime() - Date.parse(w.installWait.since) >= 20 * 60_000) {
    delete w.installWait;
    return failWave(w, p, 'desired-build-not-installed');
  }
  p.wave.write(touch(w, p));
  return { outcome: 'fail', detail: 'waiting for desired build installation' };
}

function senderOf(w: UpdateWave): () => string | null { return () => w.sender; }

function engineDeps(w: UpdateWave, p: UpdateAllGraphPorts): UpdateAllDeps {
  const onInstall = (status: string): void => { w.install = status; };
  const options = { approved: p.input.approved === true, expectedDesired: p.input.expectedDesired ?? w.expectedDesired, onInstall };
  const deps = p.deps(senderOf(w), options);
  return w.backgroundId && !options.expectedDesired
    ? p.deps(senderOf(w), { ...options, expectedDesired: deps.target().desired }) : deps;
}

function recordPendingWait(p: UpdateAllGraphPorts, id: string, why: string): void {
  p.wave.notePending?.(id, why, p.now().toISOString());
  p.log?.(`pending ${id} ${why}`);
}

/** One step against the wave ledger. Never throws for an expected refusal — the outcome names it. */
export async function runUpdateAllStep(step: UpdateAllStep, p: UpdateAllGraphPorts, priorityTabs: readonly string[] = []): Promise<StepResult> {
  const launch = p.input.launch ?? 'tick';
  const prior = p.wave.read();
  if (step === 'actor') {
    const queued = launch === 'tick' && p.wave.pending?.();
    if (heldByOther(prior, p.runId, p.now(), WAVE_LOCK_STALE_MS)) {
      const why = `wave held by run ${prior!.lock!.runId}`;
      if (queued) recordPendingWait(p, queued.id, `waiting: ${why}`);
      return { outcome: 'busy', detail: why };
    }
    // The last run may have died before report. Recover its result before replacing its wave identity.
    if (prior?.phase === 'running' && prior.lock && prior.lock.runId !== p.runId && prior.railRequestId && prior.actor) {
      if (!p.rail.recoverInterrupted?.(prior.railRequestId, prior.actor)) {
        return { outcome: 'busy', detail: 'interrupted rail result could not be recorded' };
      }
    }
    const hold = queued ? p.hold?.() : null;
    if (queued && hold) {
      const why = `waiting: ${seatUpdateHoldLine(hold)}`;
      recordPendingWait(p, queued.id, why);
      return { outcome: 'idle', detail: why };
    }
    if (!queued && launch === 'tick') {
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
    const w: UpdateWave = (!queued || prior?.desired === queued.target) && prior && prior.phase === 'waiting' && (launch === 'tick' || !p.input.expectedDesired
      || prior.desired?.toLowerCase() === p.input.expectedDesired.toLowerCase()) ? prior : newWave(p.now(), launch);
    w.launch = launch;
    if (queued) {
      w.backgroundId = queued.id;
      w.sender = w.actor = queued.sender;
      w.desired = queued.target;
      w.launch = 'cli'; // Apply the same standing approval check as the foreground door.
    }
    const actor = p.input.actor ? { actor: p.input.actor, basis: p.input.actorBasis ?? 'caller' }
      : launch === 'tick' && w.actor ? { actor: w.actor, basis: 'wave' } : p.liveActor();
    if (launch === 'cli') {
      w.sender = p.input.sender ?? null;
      if (p.input.expectedDesired) w.expectedDesired = p.input.expectedDesired;
    }
    const req = p.rail.open(actor, p.input.expectedDesired ?? w.desired);
    if (!req.ok) {
      // RAIL-ACTOR-LEDGER: the door refused (rail-actor-missing incident to the rail owner) — nothing installs, nothing moves.
      // A refused tick leaves a waiting wave as it was (its seats stay carried); a refused launch records the refusal.
      if (queued) recordPendingWait(p, queued.id, `waiting: rail ledger refused: ${req.reason}`);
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
    if (w.expectedDesired && engineDeps(w, p).target().desired?.toLowerCase() !== w.expectedDesired.toLowerCase())
      return failWave(w, p, 'approved-desired-changed');
    if (w.launch === 'tick' && w.backgroundId && w.installWait) {
      const deps = engineDeps(w, p);
      const target = deps.target();
      if (!target.desired || !target.installed || target.desired.toLowerCase() !== target.installed.toLowerCase())
        return waitForInstall(w, p, target.desired);
      try { await deps.prepare?.(); } catch (error) { return failWave(w, p, error instanceof Error ? error.message : String(error)); }
    } else if (w.launch === 'tick' || !isOpFaceSeat(w.sender)) {
      return { outcome: 'ok', detail: w.launch === 'tick' ? 'tick: install done by the launch' : 'not OP: install verified by its owner' };
    } else {
      const deps = engineDeps(w, p);
      try { await deps.prepare?.(); }
      catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const target = deps.target();
        if (w.backgroundId && message.includes('standing approval covers migration only after') && target.desired !== target.installed)
          return waitForInstall(w, p, target.desired);
        return failWave(w, p, message);
      }
    }
    p.wave.write(touch(w, p));
    return { outcome: 'ok', detail: w.install ?? 'installed' };
  }
  if (step === 'enumerate') {
    const deps = engineDeps(w, p);
    const sender = w.sender;
    if (!isOpFaceSeat(sender) && sender !== 'RES-INFRA') return failWave(w, p, 'operator-seat-required');
    const { desired, installed } = deps.target();
    if (w.expectedDesired && desired?.toLowerCase() !== w.expectedDesired.toLowerCase()) return failWave(w, p, 'approved-desired-changed');
    if (!desired || !installed || !SHA.test(desired) || !SHA.test(installed) || desired.toLowerCase() !== installed.toLowerCase())
      return waitForInstall(w, p, desired);
    delete w.installWait;
    let listing: Awaited<ReturnType<UpdateAllDeps['list']>>;
    try { listing = await deps.list(); }
    catch { return failWave(w, p, 'els-list-unavailable'); }
    if (!Array.isArray(listing.panes) || !Array.isArray(listing.hosts)) return failWave(w, p, 'invalid-els-list');
    if (listing.hostsProblem || listing.rejectedHosts?.length) return failWave(w, p, 'els-host-registry-invalid');
    if (!listing.hosts.some(host => host.reach === 'local')) return failWave(w, p, 'local-els-owner-unavailable');
    if (w.desired && w.desired.toLowerCase() !== desired.toLowerCase()) { w.waits = {}; w.remote = {}; w.rows = []; }
    w.desired = desired; w.installed = installed;
    w.startBuildCounts ??= countTabBuilds(listing.panes, desired, listing.hosts.map(h => h.name));
    const retired = (p.retiredSeats ?? deps.retiredSeats)?.();
    let seats: ReturnType<UpdateAllDeps['seats']> | undefined;
    const live = listing.panes.filter(pane => {
      if (pane.state === 'exited' || NON_ELN.includes(pane.kind ?? '') || isTriggersMonitor(pane)) return false;
      if (!retired?.size) return true;
      const seat = pane.seat || (pane.reach === 'local' && pane.pid
        ? inferredPaneSeat(livePaneRows(deps, pane, seats ??= deps.seats())) : '');
      return !retired.has(seat.trim().toUpperCase());
    });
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
    let hosts = listing.hosts.filter(host => host.reach !== 'local');
    // RAIL-UPDATE-ALL-PARTIAL-HOSTS ② (12-17 rail 04d60d83: minih · world health degraded · 12 tabs «receipt absent» failed the
    // rail): a host the world does not list as rail-eligible is not caught up — its tabs are «ghost tabs», skipped, one incident.
    // r1c m2: a world-facts port that answers nothing usable (null · empty · throws) turns the filter off — never silently: one
    // `els-update-all:world-facts-unreadable` incident, resolved by the first wave that reads the facts again.
    let worldWhy = '';
    const world = (() => {
      if (!p.worldHosts) return null;
      try { const m = p.worldHosts(); if (!m) worldWhy = 'no owned host row (ledger · policy unread)'; else if (!m.size) worldWhy = 'empty host map'; return m && m.size ? m : null; }
      catch (error) { worldWhy = `read threw: ${error instanceof Error ? error.message : String(error)}`.slice(0, 200); return null; }
    })();
    if (p.worldHosts && p.incidents) {
      const key = WORLD_FACTS_UNREADABLE_KEY;
      if (!world) {
        const owner = (p.ownerOf ?? updateAllIncidentOwner)(key);
        if (owner) {
          const res = p.incidents.raise({ key, owner, by: UPDATE_ALL_INCIDENT_DETECTOR,
            detail: `els update-all: world facts unreadable (${worldWhy}) — ghost/deferred host filter OFF, every els host asked` }, p.now());
          p.log?.(`incident ${key} ${res.outcome} · owner ${owner}`);
        }
      } else if (p.incidents.resolve(key, { by: UPDATE_ALL_INCIDENT_DETECTOR, why: 'world facts read again' }, p.now())) p.log?.(`incident ${key} resolved`);
    }
    if (world) {
      const classOf = new Map([...world].map(([h, c]) => [h.toLowerCase(), c]));
      // r1b m1: the herdr panes of this machine are not a world host (updateRemoteHost skips them by contract) — never a ghost.
      // r1b should: a host this wave already caught up is never re-classed.
      const skipped = hosts.filter(h => h.reach === 'up' && h.name !== HERDR_HOST_NAME && w.remote[h.name]?.result !== 'updated')
        .map(h => ({ host: h, cls: classOf.get(h.name.toLowerCase()) })).filter(x => x.cls !== 'eligible');
      for (const { host, cls } of skipped) {
        const ghost = cls === undefined;
        const cause = ghost ? GHOST_HOST_CAUSE : DEFERRED_HOST_CAUSE;
        const panes = listing.panes.filter(pane => pane.host === host.name);
        const detail = ghost ? `ghost host: not in the world (unknown · retired · removed) — ${panes.length} tab(s) not updated`
          : `deferred: active but not healthy in the world — ${panes.length} tab(s) wait for the next wave`;
        w.remote[host.name] = { result: 'skipped', requested: 0, attempts: 0, rows: [
          { tab: `${host.name}:*`, seat: '', result: 'skipped', detail, cause },
          ...panes.map(pane => ({ tab: pane.address, seat: pane.seat ?? '', result: 'skipped' as const, detail: ghost ? 'ghost host tab' : 'deferred host tab', cause })),
        ] };
        const key = ghost ? ghostHostIncidentKey(host.name) : deferredHostIncidentKey(host.name);
        const owner = (p.ownerOf ?? updateAllIncidentOwner)(key);
        if (p.incidents && owner) {
          const res = p.incidents.raise({ key, owner, by: UPDATE_ALL_INCIDENT_DETECTOR, detail: ghost
            ? `els update-all: ${host.name} holds ${panes.length} tab(s) but the world does not have it (unknown · retired · removed) — clean the ghost tabs`
            : `els update-all: ${host.name} is active but not healthy in the world — ${panes.length} tab(s) deferred; the next wave takes it once it is healthy` }, p.now());
          p.log?.(`incident ${key} ${res.outcome} · owner ${owner}`);
        }
        // r1 should (#47252): the open incident is the CURRENT class only — a deferred host that left the world closes its deferral
        if (ghost && p.incidents?.resolve(deferredHostIncidentKey(host.name), { by: UPDATE_ALL_INCIDENT_DETECTOR, why: `${host.name} left the world — now a ghost` }, p.now()))
          p.log?.(`incident ${deferredHostIncidentKey(host.name)} resolved`);
      }
      // a host healthy again: its deferred incident resolves and it is asked like any other (a previous deferral never sticks) ·
      // a host the world has again (eligible or deferred): its ghost incident resolves (r1b should: ghosts auto-resolve)
      for (const h of hosts) {
        const cls = classOf.get(h.name.toLowerCase());
        if (cls !== undefined && p.incidents?.resolve(ghostHostIncidentKey(h.name), { by: UPDATE_ALL_INCIDENT_DETECTOR, why: `${h.name} is a world host again` }, p.now()))
          p.log?.(`incident ${ghostHostIncidentKey(h.name)} resolved`);
        if (cls !== 'eligible') continue;
        if (w.remote[h.name]?.rows.some(r => r.cause === DEFERRED_HOST_CAUSE)) delete w.remote[h.name];
        if (p.incidents?.resolve(deferredHostIncidentKey(h.name), { by: UPDATE_ALL_INCIDENT_DETECTOR, why: `${h.name} healthy again — taken by this wave` }, p.now()))
          p.log?.(`incident ${deferredHostIncidentKey(h.name)} resolved`);
      }
      const skippedNames = new Set(skipped.map(x => x.host.name));
      hosts = hosts.filter(h => !skippedNames.has(h.name));
    }
    // Hosts in parallel, each its own result; a host already updated in this wave is not caught up twice.
    await Promise.all(hosts.map(async host => {
      if (w.remote[host.name]?.result === 'updated') return;
      const panes = listing.panes.filter(pane => pane.host === host.name);
      const attempts = (w.remote[host.name]?.attempts ?? 0) + 1;
      const previous = w.remote[host.name]?.rows ?? [];
      const save = (out: { rows: UpdateResultRow[]; requested?: number }) => {
        const rows = [...out.rows, ...previous.filter(r => !r.tab.endsWith(':*') && r.result === 'updated' && !out.rows.some(n => n.tab === r.tab))];
        if (rows.some(r => r.result === 'waiting')) w.phase = 'waiting';
        w.remote[host.name] = { result: out.rows.find(r => r.tab === `${host.name}:*`)?.result ?? 'skipped', rows,
          ...(out.requested !== undefined ? { requested: out.requested } : {}), attempts };
        p.wave.write(touch(w, p));
      };
      save(await updateRemoteHost(deps, host, panes, w.desired!, save, previous));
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
    /** A standing wave goes on with the build that is wanted now: count the tabs again and move them there. */
    const follow = async (first: readonly string[]): Promise<StepResult> => {
      const target = deps.target();
      if (!target.desired || !target.installed || target.desired.toLowerCase() !== target.installed.toLowerCase()) return waitForInstall(w, p, target.desired);
      const nextDeps = engineDeps(w, p);
      try { await nextDeps.prepare?.(); } catch (error) { return failWave(w, p, error instanceof Error ? error.message : String(error)); }
      for (const again of ['enumerate', 'remote'] as const) {
        const done = await runUpdateAllStep(again, p);
        if (done.outcome !== 'ok') return done;
      }
      return runUpdateAllStep('migrate', p, first);
    };
    const nobodyAsked = () => Object.values(w.waits).every(wait => wait.unrequested);
    // The wanted build can also change between the count and this step.
    if (w.backgroundId && !w.expectedDesired && w.desired && nobodyAsked() && deps.target().desired?.toLowerCase() !== w.desired.toLowerCase()) return follow(priorityTabs);
    const remote = Object.values(w.remote);
    const priority = new Set(priorityTabs);
    const result = await updateAllElsTabs({
      ...deps, ...(priority.size ? { list: async () => {
        const listing = await deps.list();
        return { ...listing, panes: [...listing.panes].sort((a, b) => Number(priority.has(b.address)) - Number(priority.has(a.address))) };
      } } : {}), retiredSeats: p.retiredSeats ?? deps.retiredSeats, prepare: undefined, expectedDesired: w.desired ?? undefined,
      remoteRows: { rows: remote.flatMap(h => h.rows), ...(remote.every(h => h.requested !== undefined) ? { requested: remote.reduce((n, h) => n + h.requested!, 0) } : {}) },
      carried: w.waits, deferBusy: !!w.backgroundId,
      onWaits: waits => { w.waits = waits; if (Object.keys(waits).length) w.phase = 'waiting'; p.wave.write(touch(w, p)); },
      timeoutMs: p.sliceMs ?? MIGRATE_SLICE_MS,
      carryDeferredOp: true,
    });
    w.rows = result.rows; w.requested = result.requested ?? null; w.waits = result.waits ?? {}; w.engineOk = result.ok;
    if (result.reason && !(result.reason === 'no-tabs' && (Object.keys(w.waits).length || result.ok))) w.reason = result.reason;
    p.wave.write(touch(w, p));
    const waiting = Object.keys(w.waits).length;
    if (result.followUpCatchUp && w.expectedDesired) return failWave(w, p, 'approved-desired-changed');
    if (result.followUpCatchUp && w.backgroundId && nobodyAsked()) return follow(result.rows.filter(row => row.cause === 'follow-up-catch-up-pending').map(row => row.tab));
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

// UPDATE-ALL-REMOTE-WAITING-NOT-FAILED (12-17 rail 9267dd2a · rail.done still 0): since UPDATE-ALL-REMOTE-NO-TURN-WAIT a remote host whose
// busy tabs were requested at their turn boundary answers `waiting` (installed · the next wave verifies them) — that is progress, not
// failure. Read as failed, msb1 and minim5 (both `waiting`) were 2/2 remotes failed → systemic → the rail failed with 0 failed rows.
function hasFailedRows(rows: readonly UpdateResultRow[]): boolean {
  return rows.some(row => row.result === 'failed'
    || (row.tab.endsWith(':*') && !['updated', 'skipped', 'skipped-unreachable', 'waiting'].includes(row.result)));
}

/** Keep the raw remote receipts for retries. Only the reported wave and its rail verdict use the final registry snapshot. */
function classifyUpdateRows(w: UpdateWave, p: UpdateAllGraphPorts): void {
  const unreachable = new Set<string>();
  const retiredHosts = new Set<string>();
  const health = loadUpdateAllPolicy().unreachableHostHealth;
  try {
    const facts = p.registry?.();
    for (const h of facts?.retiredHosts ?? []) { unreachable.add(h.host.toLowerCase()); retiredHosts.add(h.host.toLowerCase()); }
    for (const h of facts?.hosts ?? []) {
      if (h.source !== 'default' && h.registryHealth && health.includes(h.registryHealth)) unreachable.add(h.host.toLowerCase());
    }
  } catch { /* missing evidence cannot excuse a failure */ }
  let retired: ReadonlySet<string> = new Set();
  try { retired = p.retiredSeats?.() ?? retired; } catch { /* keep live failures actionable */ }
  const retiredPaneHosts = new Set<string>();
  const skip = (row: UpdateResultRow, why: string): UpdateResultRow =>
    ({ ...row, result: 'skipped-unreachable', detail: `${why} — ${row.detail}` });
  w.rows = w.rows.map(row => {
    const host = hostOfTab(row.tab);
    const offline = unreachable.has(host.toLowerCase());
    const deferred = row.cause === GHOST_HOST_CAUSE || row.cause === DEFERRED_HOST_CAUSE;
    if (row.result !== 'failed' && row.result !== 'waiting' && !(offline && deferred)) return row;
    if (row.result === 'failed' && !deferred && !retiredHosts.has(host.toLowerCase()) && !retired.has(row.seat.toUpperCase())) return row;
    if (!offline && !retired.has(row.seat.toUpperCase())) return row;
    if (w.waits[row.seat]?.tab === row.tab) delete w.waits[row.seat];
    if (!offline && Object.hasOwn(w.remote, host)) retiredPaneHosts.add(host);
    return skip(row, offline ? 'host unavailable' : 'seat retired');
  });
  // SSH aggregates a child migration failure/wait into host:*. Drop that aggregate only if all its problems were retired.
  for (const host of retiredPaneHosts) {
    const panes = w.rows.filter(r => hostOfTab(r.tab) === host && !r.tab.endsWith(':*'));
    if (panes.some(r => r.result === 'failed')) continue;
    const i = w.rows.findIndex(r => r.tab === `${host}:*` && (r.result === 'failed' || r.result === 'waiting'));
    if (i < 0) continue;
    const aggregate = w.rows[i]!;
    w.rows[i] = panes.some(r => r.result === 'waiting')
      ? { ...aggregate, result: 'waiting' } : skip(aggregate, 'seat retired');
  }
}

async function report(w: UpdateWave, p: UpdateAllGraphPorts): Promise<StepResult> {
  if (w.startBuildCounts) {
    try {
      const deps = engineDeps(w, p);
      const listing = await deps.list();
      w.endBuildCounts = countTabBuilds(listing.panes, deps.target().desired, listing.hosts.map(h => h.name));
    } catch (error) {
      delete w.endBuildCounts;
      p.log?.(`build counts unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const ownerOf = p.ownerOf ?? updateAllIncidentOwner;
  const now = p.now();
  classifyUpdateRows(w, p);
  const waiting = Object.keys(w.waits).length + w.rows.filter(r => r.result === 'waiting' && !r.tab.endsWith(':*') && Object.hasOwn(w.remote, hostOfTab(r.tab))).length;
  const remotePending = Object.values(w.remote).some(h => h.result === 'waiting');
  const lines: string[] = [];
  const failedRows = hasFailedRows(w.rows);
  // RAIL-UPDATE-ALL-PARTIAL-HOSTS ①: the rail's one rule (kit/stage-ledger/partial-hosts-verdict · #47232) — a failing minority of
  // remote hosts is isolated (each keeps its own els-update-all-remote:<host> incident below) and the wave goes on; the local host
  // failing, or most remotes failing, fails the wave. Ghost hosts are neither asked nor counted.
  const remoteNames = Object.keys(w.remote);
  // r1b m1: herdr is never a counted remote host (not a world host · updateRemoteHost skips it) — it must not dilute the majority
  const skippedHosts = new Set(w.rows.filter(r => r.tab.endsWith(':*') && r.result === 'skipped-unreachable').map(r => hostOfTab(r.tab)));
  const counted = remoteNames.filter(h => h !== HERDR_HOST_NAME && !skippedHosts.has(h)
    && !w.remote[h]!.rows.some(r => r.tab === `${h}:*` && (r.cause === GHOST_HOST_CAUSE || r.cause === DEFERRED_HOST_CAUSE)));
  const failedRemote = counted.filter(h => hasFailedRows(w.rows.filter(r => hostOfTab(r.tab) === h)));
  const localFailed = w.rows.some(row => row.result === 'failed' && !remoteNames.includes(hostOfTab(row.tab)));
  const hostVerdict = partialHostsVerdict({ remoteHosts: counted, failedRemote, localFailed });
  // A run that cannot say how many seats it asked never reports success (12-01 «unknown number of seats» with rc 0) — unless a
  // failed remote host already explains it (that host is its own incident).
  const unknownCounts = remoteNames.filter(h => w.remote[h]!.requested === undefined);
  const explained = unknownCounts.length > 0 && unknownCounts.every(h => skippedHosts.has(h));
  if (w.requested === null && w.rows.length && !w.reason && !failedRows && !explained) w.reason = 'target-count-unknown';
  // RAIL-UPDATE-RC-SEMANTICS + RAIL-UPDATE-RC-NON-ELN: carried turn-boundary waits and all-skipped waves (non-eln / exited /
  // loop-view) stay rc 0, while empty zero-tab hosts (no rows and no carried waits) fail closed with reason='no-tabs' / rc 1.
  const allSkipped = w.rows.length > 0 && w.rows.every(row => row.result === 'skipped' || row.result === 'skipped-unreachable');
  const progressed = w.rows.some(row => row.result === 'updated' || row.cause === 'turn-boundary-deferred') || waiting > 0 || remotePending || allSkipped || !!w.installWait;
  if (!w.reason && !w.rows.length && !waiting && w.desired && !w.installWait) w.reason = 'no-tabs';
  // A returned pane failure is a migration failure even in a minority. Transport placeholders still use partialHostsVerdict.
  const migrationFailed = w.rows.some(r => r.result === 'failed' && r.seat && !r.tab.endsWith(':*')
    && (!r.cause || !w.remote[hostOfTab(r.tab)]?.rows.some(h => h.tab.endsWith(':*') && h.cause === r.cause)));
  const failed = !!w.reason || migrationFailed || (failedRows && hostVerdict.systemic) || !progressed;
  if (failedRows && !failed && hostVerdict.isolated.length) lines.push(`isolated ${hostVerdict.isolated.join(', ')} — ${hostVerdict.why} · the wave goes on`);
  // Incidents: remote hosts · unidentified tabs (rows) ⊕ the run reasons above (one key per reason) — all one owner.
  lines.push(...recordRemoteUpdateIncidents(w.rows, p.incidents, now, ownerOf));
  lines.push(...recordUnidentifiedTabIncidents(w.rows, p.incidents, { now, ownerOf }).lines);
  // REMOTE-WAITING-FOREVER-NO-INCIDENT: a remote tab waiting past build_lag.incident_threshold_min (since its FIRST waiting answer, across
  // waves) → remote-build-lag:<tab> (GUARDIAN) · resolved once the tab is updated. Only hosts this wave asked (not ghost · deferred · herdr).
  if (p.waitingSince) {
    try {
      const asked = Object.keys(w.remote).filter(h => h !== HERDR_HOST_NAME && !w.remote[h]!.rows.some(r => r.tab === `${h}:*` && r.cause !== undefined
        && (r.cause === GHOST_HOST_CAUSE || r.cause === DEFERRED_HOST_CAUSE)));
      const thresholdMin = loadUpdateAllPolicy().buildLag.incidentThresholdMin;
      const ledger = p.waitingSince.read();
      if (ledger.problem) {
        // r1 m1: the waiting clocks restart — said aloud (report line ⊕ one incident), never a silent fail-open
        lines.push(`waiting-since ledger unreadable — ${ledger.problem} · waiting clocks restart this wave`);
        const key = WAITING_SINCE_UNREADABLE_KEY;
        const owner = ownerOf(key);
        if (p.incidents && owner) {
          const res = p.incidents.raise({ key, owner, by: UPDATE_ALL_INCIDENT_DETECTOR, detail: `els update-all: waiting-since ledger unreadable — ${ledger.problem}` }, now);
          lines.push(`incident ${key} ${res.outcome} · owner ${owner}`);
        }
      } else if (p.incidents?.resolve(WAITING_SINCE_UNREADABLE_KEY, { by: UPDATE_ALL_INCIDENT_DETECTOR, why: 'waiting-since ledger read again' }, now)) lines.push(`incident ${WAITING_SINCE_UNREADABLE_KEY} resolved`);
      const lag = remoteWaitingLag(w, ledger.map, now.getTime(), thresholdMin, asked);
      p.waitingSince.write(lag.next);
      lines.push(...recordRemoteBuildLagIncidents(lag.rows, p.incidents, { now, thresholdMin }, ownerOf).lines);
    } catch (error) { lines.push(`remote waiting ledger unavailable: ${error instanceof Error ? error.message : String(error)}`); }
  }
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
  w.phase = (waiting || remotePending || w.installWait) && !exhausted && !w.reason ? 'waiting' : failed ? 'failed' : 'done';
  w.rc = failed ? 1 : 0;
  const summaryLine = railUpdateSummaryLine(w.rows, waiting);
  const railDetail = `${summaryLine} · ${w.phase}${w.reason ? ` · ${w.reason}` : ''}${hostVerdict.why ? ` · ${hostVerdict.why}${hostVerdict.isolated.length ? ` (${hostVerdict.isolated.join(', ')})` : ''}` : ''}${w.startBuildCounts ? ` · start ${buildCountsLine(w.startBuildCounts)}` : ''}${w.endBuildCounts ? ` · end ${buildCountsLine(w.endBuildCounts)}` : ''}`;
  if (w.railRequestId && w.actor) {
    try { p.rail.close(w.railRequestId, w.actor, { rc: w.rc, outcome: failed ? 'failed' : 'ok', detail: railDetail, target: w.desired }); }
    catch { /* the wave ledger is the record */ }
  }
  for (const line of lines) p.log?.(line);
  w.lock = null;
  w.updatedAt = now.toISOString();
  p.wave.write(w);
  if (w.backgroundId) p.wave.acknowledge?.(w.backgroundId, w.reason ?? w.phase);
  return { outcome: failed ? 'fail' : w.phase === 'waiting' ? 'waiting' : 'ok', detail: railDetail };
}

/** The CLI door's text from the wave ledger: the same reason line · summary · table as before ⊕ one line for carried seats. */
/** RAIL-RELIABILITY-1210: «not done yet» is not «failed» — the rail reads this rc as in-progress (no [RAIL FAIL], no els kick). */
export const UPDATE_ALL_IN_PROGRESS_RC = 75; // EX_TEMPFAIL

export function renderUpdateAllWave(w: UpdateWave | null, actorOutcome: StepResult | null, cwd: string): { stdout: string; stderr: string; rc: number } {
  // A second door while a wave runs: that wave owns the migration — in progress, not a failure (12-10 11:40 rail read it as rc 1).
  if (actorOutcome?.outcome === 'busy') {
    const rows = w?.rows ?? [];
    const summary = railUpdateSummaryLine(rows, Object.keys(w?.waits ?? {}).length);
    const failedZero = rows.some(row => row.result === 'failed') ? '' : ' · failed 0';
    return { stdout: '', stderr: `els update-all: in-progress — another update-all run holds the wave (${actorOutcome.detail ?? ''}) — it continues there\nbusy 1 · ${summary}${failedZero}\n`, rc: UPDATE_ALL_IN_PROGRESS_RC };
  }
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
