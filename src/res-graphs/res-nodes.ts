/**
 * Command nodes for the RES graphs (graphs/triggers/res-ready-pool · res-burst-lease · res-reservation).
 * Run by the graph runner as `cmd:` recipes; context from $ELANOUS_GRAPH_CONTEXT (same shape as trigger-nodes.ts).
 *
 * Machines are touched ONLY through one actuator seam: `$ELANOUS_RES_ACTUATOR <step> <host> <leaseId>` (default
 * scripts/res/res-actuator.sh → cloud-vm.sh with the cost ledger · ssh sanitize · rail-catchup.py · codex mirror push ·
 * pregate.py --light · inflight count). The sim world and the test universe swap the actuator for a fake shim.
 * Stage ≠ live never calls the actuator and never writes pool state: it writes a shadow receipt (what it would do).
 *
 * Run-scoped state (which host/lease this run is about) lives in `{root}/runs/<runId>.json`, written by the pick/route
 * node and read by the step nodes. Every node prints one JSON line `{ outcome, ... }`.
 */
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  burstPoolHosts, DRAIN_GRACE_MIN, READY_MAX_AGE_DAYS, dueLeases, isReady, issuePermit, loadLeases, markReady, mintLeaseId, receipt, registerBurstHost,
  releasePhase, resRoot, revokePermit, saveLeases, spentUsd, staleHosts, syncReservation, unregisterBurstHost, updateLease, withLeaseLock, writeBoard, type Lease,
} from './burst.js';
import { dueServices, loadServicePolicy, reconcileServices } from './service-host.js';
import { serviceReconcileDeps } from './service-host-gcp.js';
import { liveStepdownHold } from './od-stop-door.js';
import { loadDrainStopPolicy } from './vm-actuator-one.js';
import { approvedDailyCapUsd, loadVmRosterPolicy, rosterCollect, rosterJudge, rosterReport, rosterStop, type RosterDeps } from './vm-roster.js';
import { activeHolds, classifyStartFailure, readAbsent, redactTail } from '../kit/res-organs/index.js';
import { readVmOrgans } from '../kit/res-organs/live.js';
import { recordHostChange } from '../resource-ledger/host-change.js';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { startedHere } from '../version/node-script.js';

export interface NodeContext {
  graphId?: string; runId?: string;
  input?: { window?: string; stage?: string; reason?: string; vars?: { stateRoot?: string; seatState?: string; unifiedActuator?: string }; shadowDir?: string };
  nodeInput?: Record<string, unknown>;
}
export interface NodeDeps {
  /** BURST-POOL-FROM-REGISTRY seam — absent = the GUARDIAN registry's burst hosts (burst.ts burstPoolHosts) */
  burstHosts?: () => string[];
  /** OD-STOP-ONE-DOOR seam — absent = the live step-down ledger (od-stop-door.ts) */
  stepdownHold?: (resRoot: string, host: string) => string | null;
  /** Explicit in-memory test universe only; never wired to a live actuator or production pools. */
  onboardSimulation?: import('./onboard-simulation.js').OnboardSimulation;
  now?: () => Date;
  actuate?: (step: string, host: string, leaseId: string) => { status: number | null; stdout: string; stderr: string };
  /** BURST-READY: the incident door (kit/incident) — used only when the graph node declares `input.incident`. Default = the live
   *  ledger under the run's state root ⊕ ladder mail from GUARDIAN (kit/incident/live). */
  incident?: {
    /** raise one «burst host not ready» incident (the same key merges) · returns the kit outcome */
    raise(input: { key: string; owner: string; coordinator: string; severity: string; detail: string; by: string; refs: string[] }, now: Date): string;
    /** close it when the host is ready again · returns resolved | none */
    resolve?(key: string, why: string, now: Date): string;
  } | null; // Explicit null simulates an unavailable door without falling back to live mail.
}
type IncidentDoor = NonNullable<NodeDeps['incident']>;
type Out = Record<string, unknown> & { outcome: string };

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ACTUATOR = join(HERE, '..', '..', 'scripts', 'res', 'res-actuator.sh');
/** Per-step actuator timeout (catchup = rail ≤ 25 min + ssh wait). */
export const STEP_TIMEOUT_MS: Readonly<Record<string, number>> = { start: 600_000, stop: 600_000, 'roster-stop': 600_000, roster: 240_000, map: 10_000, signal: 30_000, sanitize: 300_000, catchup: 1_900_000, auth: 300_000, smoke: 2_700_000, inflight: 60_000 };

function seatState(ctx: NodeContext): string { return ctx.input?.vars?.seatState ?? join(process.env.HOME ?? '', 'elanous-hq', 'seat-state'); }
// the canonical instance root — never process.cwd() (a node runs with cwd = the installed package · #40570 class)
function stateRoot(ctx: NodeContext): string { return ctx.input?.vars?.stateRoot ?? process.env.ELANOUS_STATE_DIR ?? effectiveInstanceRoot(); }
function root(ctx: NodeContext): string { const r = ctx.nodeInput?.root; return typeof r === 'string' ? r.replaceAll('{seatState}', seatState(ctx)) : resRoot(seatState(ctx)); }
const live = (ctx: NodeContext) => ctx.input?.stage === 'live';

function runFile(ctx: NodeContext): string { return join(root(ctx), 'runs', `${(ctx.runId ?? 'manual').replace(/[^\w.-]/g, '_')}.json`); }
interface RunRec { host: string; leaseId: string; purpose: 'ready-pool' | 'lease'; drainWhy?: string }
function saveRun(ctx: NodeContext, rec: RunRec): void { mkdirSync(dirname(runFile(ctx)), { recursive: true }); writeFileSync(runFile(ctx), `${JSON.stringify(rec)}\n`); }
function loadRun(ctx: NodeContext): RunRec {
  const p = runFile(ctx);
  if (!existsSync(p)) throw new Error(`no run record ${p} (pick/route node did not run)`);
  return JSON.parse(readFileSync(p, 'utf8')) as RunRec;
}

function shadow(ctx: NodeContext, would: Record<string, unknown>, now: Date): Out {
  const dir = ctx.input?.shadowDir ?? join(stateRoot(ctx), 'loops', 'shadow', ctx.graphId ?? 'res');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${(ctx.input?.window ?? 'manual').replace(/[^\w.-]/g, '_')}.json`);
  writeFileSync(file, `${JSON.stringify({ would, runId: ctx.runId, at: now.toISOString() })}\n`);
  return { outcome: 'shadow', shadow: true, receipt: file, would };
}

function actuate(deps: NodeDeps, step: string, host: string, leaseId: string) {
  return refuseDryRun(step, deps.actuate ? deps.actuate(step, host, leaseId) : spawnActuator(step, host, leaseId));
}

function spawnActuator(step: string, host: string, leaseId: string) {
  const act = process.env.ELANOUS_RES_ACTUATOR || DEFAULT_ACTUATOR;
  const r = spawnSync(act, [step, host, leaseId], { encoding: 'utf8', timeout: STEP_TIMEOUT_MS[step] ?? 600_000 });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? (r.error ? String(r.error) : '')) };
}

/** VM-START-APPLY (12-01): cloud-vm.sh defaults to a dry run and exits 0 without touching the VM. A start/stop that
 *  only simulated is a FAILED step (four activations «succeeded» on 12-01 while every VM stayed stopped). */
export function refuseDryRun(step: string, res: { status: number | null; stdout: string; stderr: string }) {
  if ((step === 'start' || step === 'stop') && res.status === 0 && /\bdry-run\b/.test(res.stdout)) {
    return { status: 3, stdout: res.stdout, stderr: `${step} was a dry run (cloud-vm.sh without --apply) — the VM was not touched` };
  }
  return res;
}

/** RES-LEASE-STOP-POLICY-REFUSAL: cloud-vm.sh `stop --apply` exits 3 only for a policy refusal (keep-on label via
 *  keep-on-guard.sh · PROTECT row/name · always-on hand host); exit 4 (label unreadable) and 1 (probe/transition/cloud
 *  failure) stay retryable. The dry-run guard above also maps to 3 — that one is a wiring fault, not a policy, so it
 *  keeps the lease draining. Returns the refusal line, or null. */
export function policyRefusal(res: { status: number | null; stdout: string; stderr: string }): string | null {
  if (res.status !== 3) return null;
  if (/was a dry run/.test(res.stderr)) return null;
  const line = res.stderr.trim().split('\n').filter(Boolean).at(-1) ?? res.stdout.trim().split('\n').at(-1) ?? '';
  return (line || 'stop refused by policy (exit 3)').slice(0, 200);
}

function ledgerRate(host: string, seat: string): number | null {
  // cloud-vm.sh map → type, cloud-rates.tsv → usd/hour. Unknown = null (no budget enforcement, never invented).
  try {
    const map = spawnSync(join(seat, 'OP', 'tools', 'cloud-vm.sh'), ['map'], { encoding: 'utf8', timeout: 10_000 }).stdout ?? '';
    const type = map.split('\n').map(l => l.split('\t')).find(c => c[0] === host)?.[4];
    const rates = readFileSync(join(seat, 'OP', 'cloud-rates.tsv'), 'utf8').split('\n').map(l => l.split('\t'));
    const usd = Number(rates.find(c => c[0] === 'vm' && c[1] === type)?.[4]);
    return Number.isFinite(usd) && usd > 0 ? usd : null;
  } catch { return null; }
}

/** The start failure reason word (first matching rule of vm-organs.yaml · `unknown` when none or the file is unreadable). */
export function startFailureReason(text: string): string {
  const pol = readVmOrgans();
  return pol ? classifyStartFailure(text, pol.startFailure) : 'unknown';
}
/** Hosts the guardian holds now ⊕ hosts absent from the cloud list (kit/res-organs) — never picked by the ready pool. */
export function guardianBlockedHosts(r: string, now: Date): Map<string, string> {
  const out = new Map<string, string>();
  try { for (const [h, hold] of activeHolds(r, now.getTime())) out.set(h, `held until ${hold.until}: ${hold.why}`); } catch { /* no holds */ }
  try { for (const a of readAbsent(r)) out.set(a.host, `absent since ${a.since}`); } catch { /* no overlay */ }
  return out;
}

// ── ready pool ───────────────────────────────────────────────────────────────
export function readyPick(ctx: NodeContext, deps: NodeDeps = {}): Out {
  const now = deps.now?.() ?? new Date(); const r = root(ctx);
  const hosts = Array.isArray(ctx.nodeInput?.hosts) ? ctx.nodeInput!.hosts as string[] : null;
  // a list the graph names is narrowed to the registry pool — a retired or non-burst host is never started on its say-so
  const pool = (deps.burstHosts ?? burstPoolHosts)();
  const candidates = hosts ? hosts.filter(h => pool.includes(h)) : pool;
  const maxAge = typeof ctx.nodeInput?.max_age_days === 'number' ? ctx.nodeInput.max_age_days : READY_MAX_AGE_DAYS;
  // GUARDIAN-FULL-ELAN: a host the guardian holds (start → fail → stop loop · a start that failed for a known reason) or the
  // cloud no longer lists is not picked — 12-03 one cloud host was started, failed and stopped every 4 min for an hour.
  const blocked = guardianBlockedHosts(r, now);
  const stale = staleHosts(r, candidates, maxAge, now).filter(s => !blocked.has(s.host));
  if (!stale.length) return { outcome: 'none', evidence: blocked.size ? `no stale burst host (held/absent: ${[...blocked.keys()].join(',')})` : 'no stale burst host' };
  const pick = stale[0]!;
  if (!live(ctx)) return shadow(ctx, { readyPool: pick.host, why: pick.why, steps: ['start', 'sanitize', 'catchup', 'auth', 'smoke', 'mark', 'stop'] }, now);
  // The ready run holds an internal 90-minute lease: one permit/budget/drain model, and a crashed run is drained at ttl.
  const ttlMin = 90;
  const lease: Lease = { id: mintLeaseId(loadLeases(r), 'R', pick.host, now), host: pick.host, ttlMin, budgetUsd: null,
    reason: `ready-pool: ${pick.why}`, requester: 'res-ready-pool', state: 'active', requestedAt: now.toISOString(), startedAt: now.toISOString(),
    endsAt: new Date(now.getTime() + ttlMin * 60_000).toISOString(), ratePerHourUsd: ledgerRate(pick.host, seatState(ctx)) };
  saveLeases(r, [...loadLeases(r), lease]);
  saveRun(ctx, { host: pick.host, leaseId: lease.id, purpose: 'ready-pool' });
  receipt(r, { kind: 'ready-run', lease: lease.id, host: pick.host, why: pick.why }, now);
  return { outcome: 'picked', host: pick.host, lease: lease.id, why: pick.why };
}

/** ONBOARD-CATCHUP-DESIRED-CHURN (12-19 19:39·19:52 eln res onboard aws2 · two catchup incidents): rail-catchup.py ends with one JSON
 *  event row {status · reason}. Two of its BLOCKED reasons are not a host fault and pass on a fresh attempt:
 *   · «desired changed before|during rail» — desired moved (155c9b → ffdff5 → 5d46aa in minutes): the next attempt reads the newest
 *   · «rail exit N» — rail-now's HQ-local install failed though the remote target installed: the next attempt reads the remote version
 *     first and answers READY «already current» when it is there (a truly failed remote fails again)
 *  Returns the retryable reason or null (any other failure stays a failure). */
export function catchupRetryReason(stdout: string): string | null {
  const last = stdout.trim().split('\n').reverse().find(l => l.trim().startsWith('{'));
  let row: { status?: unknown; reason?: unknown } | null = null;
  try { row = last ? JSON.parse(last) as { status?: unknown; reason?: unknown } : null; } catch { row = null; }
  if (row?.status !== 'BLOCKED' || typeof row.reason !== 'string') return null;
  return /^(?:desired changed (?:before|during) rail|rail exit \d+)$/u.test(row.reason) ? row.reason : null;
}
export const RAIL_CATCHUP_POLICY = join(import.meta.dir, '../../graphs/policies/rail-catchup.yaml');
/** Extra catchup attempts on a retryable reason (graphs/policies/rail-catchup.yaml desired_churn_retries) · unreadable = 0 (fail closed). */
export function catchupRetries(path = RAIL_CATCHUP_POLICY): number {
  try {
    const { parse } = require('yaml') as typeof import('yaml');
    const v = (parse(readFileSync(path, 'utf8')) as { desired_churn_retries?: unknown }).desired_churn_retries;
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0;
  } catch { return 0; }
}

/** One actuator step for this run's host. `catchup` first issues the graph's rail permit (no hand-written file). */
export function step(ctx: NodeContext, name: string, deps: NodeDeps = {}): Out {
  const now = deps.now?.() ?? new Date(); const r = root(ctx); const run = loadRun(ctx);
  if (name === 'catchup') {
    const lease = loadLeases(r).find(l => l.id === run.leaseId);
    if (!lease) return { outcome: 'fail', error: `lease ${run.leaseId} vanished` };
    issuePermit(r, lease, ctx.graphId ?? 'res');
  }
  let res = actuate(deps, name, run.host, run.leaseId);
  // ONBOARD-CATCHUP-DESIRED-CHURN: desired churn / an HQ-local rail failure → a fresh attempt (capped), each one with its receipt
  for (let retry = 1, cap = name === 'catchup' ? catchupRetries() : 0; res.status !== 0 && retry <= cap; retry++) {
    const why = catchupRetryReason(res.stdout);
    if (!why) break;
    receipt(r, { kind: 'step-catchup-retry', host: run.host, lease: run.leaseId, attempt: retry + 1, why }, now);
    res = actuate(deps, name, run.host, run.leaseId);
  }
  const tail = (res.stdout.trim().split('\n').at(-1) ?? '').slice(0, 300);
  receipt(r, { kind: `step-${name}`, host: run.host, lease: run.leaseId, exit: res.status, tail }, now);
  if (res.status !== 0) return { outcome: 'fail', step: name, host: run.host, exit: res.status, error: (res.stderr.trim() || tail).slice(-400) };
  return { outcome: 'ok', step: name, host: run.host, tail };
}

export function readyMark(ctx: NodeContext, deps: NodeDeps = {}): Out {
  const now = deps.now?.() ?? new Date(); const run = loadRun(ctx);
  markReady(root(ctx), run.host, 'ready', `graph ${ctx.graphId} run ${ctx.runId} · start→sanitize→catchup→auth→smoke ok`, now);
  const inc = incidentSpec(ctx);
  const closed = inc?.resolve ? incidentDoor(ctx, deps)?.resolve?.(burstIncidentKey(run.host), `ready again · graph ${ctx.graphId} run ${ctx.runId}`, now) ?? 'no-door' : null;
  // Golden image hook: TODO actuator — when `image: true` and the actuator implements `image`, snapshot after ready.
  if (ctx.nodeInput?.image === true) {
    const res = actuate(deps, 'image', run.host, run.leaseId);
    receipt(root(ctx), { kind: 'image', host: run.host, exit: res.status, note: res.status === 0 ? 'snapshot requested' : 'image actuator not wired (TODO)' }, now);
  }
  return { outcome: 'ok', host: run.host, ...(closed ? { incident: closed } : {}) };
}

/** A failed ready/activation run: mark failed, card-worthy evidence, and always stop the host it started. BURST-READY: with
 *  `input.incident` the failure is ONE incident per host (kit/incident · named owner · clock ladder) — never a quiet «failed» row. */
export function runFail(ctx: NodeContext, deps: NodeDeps = {}): Out {
  const now = deps.now?.() ?? new Date(); const r = root(ctx); const run = loadRun(ctx);
  markReady(r, run.host, 'failed', `graph ${ctx.graphId} run ${ctx.runId} failed (see receipts.jsonl)`, now);
  const stopped = stopLease(ctx, run, 'failed', deps, now);
  const inc = incidentSpec(ctx);
  const raised = inc && !inc.resolve ? incidentDoor(ctx, deps)?.raise({ key: burstIncidentKey(run.host), owner: inc.owner, coordinator: inc.coordinator, severity: inc.severity,
    detail: `유료 버스트 호스트 ${run.host} 준비 실패 — graph ${ctx.graphId} run ${ctx.runId} (receipts.jsonl) · 호스트 ${stopped ? '멈춤' : '멈춤 실패(draining)'} · 수리 = res-burst-lease 준비 경로 재실행`,
    by: `graph:${ctx.graphId ?? 'res'}`, refs: [`run:${ctx.runId ?? '?'}`, `host:${run.host}`] }, now) ?? 'no-door' : null;
  return { outcome: 'ok', host: run.host, stopped, ...(raised ? { incident: raised } : {}) };
}

// ── BURST-READY (OP 11-29 16:4x) — readiness KPI snapshot ⊕ incident door ───────────────────────────────────────────
const burstIncidentKey = (host: string): string => `burst-not-ready:${host}`;
const burstDrainStuckKey = (leaseId: string): string => `burst-drain-stuck:${leaseId}`;
function incidentSpec(ctx: NodeContext): { resolve: boolean; owner: string; coordinator: string; severity: string } | null {
  const v = ctx.nodeInput?.incident;
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const s = (k: string) => (typeof o[k] === 'string' && o[k] ? String(o[k]) : null);
  if (o.resolve === true) return { resolve: true, owner: '', coordinator: '', severity: '' };
  const owner = s('owner'); const coordinator = s('coordinator'); const severity = s('severity');
  return owner && coordinator && severity ? { resolve: false, owner, coordinator, severity } : null; // a half-declared spec raises nothing (YAML lint is the caller's)
}
/** resolved = closed now · none = nothing open under this key · refused = still open (the ledger was busy or not written). */
export function closeIncident(io: import('../kit/incident/index.js').IncidentIo, key: string, by: { by: string; why: string }, now: Date): 'resolved' | 'none' | 'refused' {
  const k = require('../kit/incident/index.js') as typeof import('../kit/incident/index.js');
  if (k.resolve(io, key, by, now)) return 'resolved';
  return k.readIncidents(io).some(i => i.key === key && i.state !== 'resolved') ? 'refused' : 'none';
}
function incidentDoor(ctx: NodeContext, deps: NodeDeps): IncidentDoor | null {
  if (deps.incident !== undefined) return deps.incident;
  try {
    const k = require('../kit/incident/index.js') as typeof import('../kit/incident/index.js');
    const live = require('../kit/incident/live.js') as typeof import('../kit/incident/live.js');
    const io = live.liveIncidentIo(stateRoot(ctx), live.msgStoreMail('GUARDIAN'));
    if (!io) return null;
    return {
      raise: (input, now) => k.raise(io, input, now).outcome,
      resolve: (key, why, now) => closeIncident(io, key, { by: `graph:${ctx.graphId ?? 'res'}`, why }, now),
    };
  } catch { return null; }
}
/** Ready burst hosts now: the condition's list minus the stale ones (a host under a live lease counts as available). */
function burstReadySnapshot(r: string, maxAgeDays: number, now: Date, pool: readonly string[]): { at: string; ready: number; total: number; maxAgeDays: number; notReady: Array<{ host: string; why: string }> } {
  const notReady = staleHosts(r, [...pool], maxAgeDays, now);
  return { at: now.toISOString(), ready: pool.length - notReady.length, total: pool.length, maxAgeDays, notReady };
}

function stopLease(ctx: NodeContext, run: RunRec, final: 'stopped' | 'failed', deps: NodeDeps, now: Date): boolean {
  const r = root(ctx);
  const existing = loadLeases(r).find(l => l.id === run.leaseId);
  if (existing?.state === 'stopped' || (existing?.state === 'failed' && existing.stoppedAt)) return true;
  // Failure count is durable before raise. A crash can leave the incident open without its marker.
  const resolveDrain = (why: string) => {
    if (!existing?.stopFailures && !existing?.stopEscalatedAt) return;
    const incident = incidentDoor(ctx, deps)?.resolve?.(burstDrainStuckKey(run.leaseId), `${why} · graph ${ctx.graphId} run ${ctx.runId}`, now) ?? 'no-door';
    receipt(r, { kind: 'lease-stop-resolution', lease: run.leaseId, host: run.host, incident }, now);
  };
  const isLocal = existing?.local === true;
  // OD-STOP-ONE-DOOR: while the guardian step-down runs, a lease end releases the lease but never stops a host the plan keeps
  const held = isLocal ? null : (deps.stepdownHold ?? liveStepdownHold)(r, run.host);
  if (held) {
    revokePermit(r, run.host); unregisterBurstHost(r, run.host);
    updateLease(r, run.leaseId, { state: final, stoppedAt: now.toISOString(), note: `lease ended · host left running: ${held}` });
    resolveDrain(`lease ended (held: ${held})`);
    receipt(r, { kind: 'lease-end-held', lease: run.leaseId, host: run.host, why: held, final }, now);
    writeBoard(r, now);
    return true;
  }
  if (!isLocal) {
    receipt(r, { kind: 'lease-stop-attempt', lease: run.leaseId, host: run.host, attempt: (existing?.stopFailures ?? 0) + 1 }, now);
    if (existing) withLeaseLock(r, `stop-attempt:${run.leaseId}`, () => updateLease(r, run.leaseId, { stopAttemptAt: now.toISOString() }));
  }
  const res = isLocal ? { status: 0, stdout: 'local lease: no stop', stderr: '' } : actuate(deps, 'stop', run.host, run.leaseId);
  revokePermit(r, run.host); unregisterBurstHost(r, run.host);
  if (res.status === 2 && /표에 없음|not in (?:the )?(?:VM )?map/i.test(res.stderr)) {
    const note = 'host not in VM map — nothing to stop';
    updateLease(r, run.leaseId, { state: 'stopped', stoppedAt: now.toISOString(), note });
    resolveDrain(note);
    receipt(r, { kind: 'lease-stop-host-gone', lease: run.leaseId, host: run.host, exit: res.status, why: note }, now);
    writeBoard(r, now);
    return true;
  }
  // RES-LEASE-STOP-POLICY-REFUSAL (12-06: gcp3 keep-on lease re-fired 74×/29h): exit 3 = cloud-vm.sh refused by policy
  // (keep-on label · PROTECT · always-on hand host). A retry never changes that → end the lease like `held`, host left running.
  const refused = policyRefusal(res);
  if (refused) {
    updateLease(r, run.leaseId, { state: final, stoppedAt: now.toISOString(), note: `lease ended · host left running: keep-on/protect refusal (${refused})` });
    resolveDrain(`policy refusal (${refused})`);
    receipt(r, { kind: 'lease-end-policy-refused', lease: run.leaseId, host: run.host, exit: res.status, why: refused, final }, now);
    writeBoard(r, now);
    return true;
  }
  let note: string | undefined;
  if (res.status === 0 && !isLocal) {
    try {
      const change = recordHostChange(
        { host: run.host, change: 'stopped', by: 'res-burst-lease', reason: `lease ${run.leaseId} ${final}`, key: `res-burst-lease:${run.leaseId}:stopped` },
        { ledgerPath: resourceLedgerPath(stateRoot(ctx)), now },
      );
      if (change.result === 'refused') note = `machine change record failed: ${change.why} · record host change manually`;
    } catch (error) {
      note = `machine change record failed: ${error instanceof Error ? error.message : String(error)} · record host change manually`;
    }
  }
  if (res.status === 0) {
    const lease = withLeaseLock(r, `stop-done:${run.leaseId}`, () => {
      const cur = loadLeases(r).find(l => l.id === run.leaseId);
      if (!cur) return undefined;
      return updateLease(r, cur.id, { state: final, stoppedAt: now.toISOString() });
    });
    const spent = lease ? spentUsd(lease, now) : null;
    resolveDrain('stopped');
    receipt(r, { kind: 'lease-stopped', lease: run.leaseId, host: run.host, exit: res.status,
      spentUsd: spent === null ? null : Math.round(spent * 100) / 100, final, ...(note ? { note } : {}) }, now);
    writeBoard(r, now);
    return true;
  }
  const drainPolicy = loadDrainStopPolicy(typeof ctx.nodeInput?.policy === 'string' ? ctx.nodeInput.policy : undefined);
  const failState = withLeaseLock(r, `stop-fail:${run.leaseId}`, () => {
    const cur = loadLeases(r).find(l => l.id === run.leaseId);
    if (!cur) return null;
    const failures = (cur.stopFailures ?? 0) + 1;
    const updated = updateLease(r, cur.id, {
      state: 'draining',
      stopFailures: failures,
      lastStopFailedAt: now.toISOString(),
      note: `stop exit ${res.status ?? 'unknown'} (${failures}/${drainPolicy.maxAttempts})`,
    });
    return { updated, failures, alreadyEscalated: Boolean(cur.stopEscalatedAt) };
  });
  const spent = failState ? spentUsd(failState.updated, now) : null;
  receipt(r, { kind: 'lease-stop-failed', lease: run.leaseId, host: run.host, exit: res.status,
    ...(failState ? { failures: failState.failures, maxAttempts: drainPolicy.maxAttempts } : {}),
    spentUsd: spent === null ? null : Math.round(spent * 100) / 100, final, ...(note ? { note } : {}) }, now);
  if (failState && failState.failures >= drainPolicy.maxAttempts && !failState.alreadyEscalated) {
    receipt(r, { kind: 'lease-stop-escalating', lease: run.leaseId, host: run.host, failures: failState.failures }, now);
    const raised = incidentDoor(ctx, deps)?.raise({
      key: burstDrainStuckKey(run.leaseId),
      owner: drainPolicy.incident.owner,
      coordinator: drainPolicy.incident.coordinator,
      severity: drainPolicy.incident.severity,
      detail: `유료 버스트 호스트 ${run.host} 반납(stop) ${failState.failures}회 연속 실패 — lease ${run.leaseId} 켜진 채 남음 (후속 반납은 계속 진행) · graph ${ctx.graphId ?? 'res-burst-lease'} run ${ctx.runId ?? '?'}`,
      by: `graph:${ctx.graphId ?? 'res-burst-lease'}`,
      refs: [`lease:${run.leaseId}`, `host:${run.host}`, `run:${ctx.runId ?? '?'}`],
    }, now) ?? 'no-door';
    // A flood summary is keyed separately and cannot stand in for this lease.
    const confirmed = raised === 'opened' || raised === 'merged';
    if (confirmed) withLeaseLock(r, `stop-escalated:${run.leaseId}`, () => updateLease(r, run.leaseId, { stopEscalatedAt: now.toISOString() }));
    receipt(r, { kind: confirmed ? 'lease-stop-escalated' : 'lease-stop-escalation-failed', lease: run.leaseId, host: run.host, failures: failState.failures, incident: raised }, now);
  }
  writeBoard(r, now);
  return false;
}

export function runStop(ctx: NodeContext, deps: NodeDeps = {}): Out {
  const now = deps.now?.() ?? new Date(); const run = loadRun(ctx);
  return stopLease(ctx, run, 'stopped', deps, now) ? { outcome: 'ok', host: run.host } : { outcome: 'fail', host: run.host, error: 'stop failed; lease left draining (re-fires)' };
}

// ── burst lease ──────────────────────────────────────────────────────────────
export function leaseRoute(ctx: NodeContext, deps: NodeDeps = {}): Out {
  if (live(ctx) && dueServices(root(ctx), loadServicePolicy()).length) return { outcome: 'service' };
  return burstRoute(ctx, deps);
}

function burstRoute(ctx: NodeContext, deps: NodeDeps): Out {
  const now = deps.now?.() ?? new Date(); const r = root(ctx);
  const drainPolicy = loadDrainStopPolicy(typeof ctx.nodeInput?.policy === 'string' ? ctx.nodeInput.policy : undefined);
  const due = dueLeases(r, now, drainPolicy);
  if (!due.length) return { outcome: 'none' };
  const d = due[0]!;
  // VM-ACTUATOR-ONE: when unified single-actuator mode (vm-auto) is enabled, res-burst-lease delegates
  // VM activation instead of competing to start the same lease (res-burst-lease direct activations = 0).
  const unifiedVmAuto = ctx.nodeInput?.unified_actuator === true || ctx.input?.vars?.unifiedActuator === 'vm-auto';
  if (d.action === 'activate' && unifiedVmAuto) {
    receipt(r, { kind: 'lease-delegated', lease: d.lease.id, host: d.lease.host, delegatedTo: 'vm-auto', resBurstLeaseActivations: 0 }, now);
    return { outcome: 'none', delegatedTo: 'vm-auto', lease: d.lease.id, host: d.lease.host, resBurstLeaseActivations: 0 };
  }
  if (!live(ctx)) { const s = shadow(ctx, { action: d.action, lease: d.lease.id, host: d.lease.host, ...(d.action === 'drain' ? { why: d.why } : {}) }, now); return { ...s, outcome: 'none' }; }
  saveRun(ctx, { host: d.lease.host, leaseId: d.lease.id, purpose: 'lease', ...(d.action === 'drain' ? { drainWhy: d.why } : {}) });
  return { outcome: d.action, lease: d.lease.id, host: d.lease.host, ...(d.action === 'drain' ? { why: d.why } : {}) };
}

export function leaseStart(ctx: NodeContext, deps: NodeDeps = {}): Out {
  const now = deps.now?.() ?? new Date(); const r = root(ctx); const run = loadRun(ctx);
  const lease = loadLeases(r).find(l => l.id === run.leaseId);
  if (!lease) return { outcome: 'fail', error: `lease ${run.leaseId} vanished` };
  const res = lease.local ? { status: 0, stdout: 'local lease: no start', stderr: '' } : actuate(deps, 'start', run.host, run.leaseId);
  // GUARDIAN-FULL-ELAN: a failed start keeps WHY (graphs/policies/vm-organs.yaml start_failure) on the lease and its receipt —
  // 12-03 four «start exit 1» hid «the cloud credentials are not on this host» for an hour.
  const failReason = res.status !== 0 ? startFailureReason(`${res.stderr}\n${res.stdout}`) : null;
  receipt(r, { kind: 'step-start', host: run.host, lease: lease.id, exit: res.status, ...(failReason ? { reason: failReason, tail: redactTail(`${res.stderr} ${res.stdout}`) } : {}) }, now);
  if (res.status !== 0) { updateLease(r, lease.id, { state: 'failed', note: `start exit ${res.status} (${failReason})`, failReason: failReason ?? 'unknown' }); return { outcome: 'fail', reason: failReason, error: redactTail(res.stderr, 300) }; }
  const started = updateLease(r, lease.id, { state: 'active', startedAt: now.toISOString(), endsAt: new Date(now.getTime() + lease.ttlMin * 60_000).toISOString(),
    ratePerHourUsd: lease.ratePerHourUsd ?? ledgerRate(run.host, seatState(ctx)) });
  issuePermit(r, started, ctx.graphId ?? 'res-burst-lease');
  return { outcome: lease.local || isReady(r, run.host, READY_MAX_AGE_DAYS, now) ? 'ready' : 'stale', host: run.host, endsAt: started.endsAt };
}

export function leaseRegister(ctx: NodeContext, deps: NodeDeps = {}): Out {
  const now = deps.now?.() ?? new Date(); const r = root(ctx); const run = loadRun(ctx);
  const lease = loadLeases(r).find(l => l.id === run.leaseId);
  if (!lease) return { outcome: 'fail', error: `lease ${run.leaseId} vanished` };
  const slots = typeof ctx.nodeInput?.pregate_slots === 'number' ? ctx.nodeInput.pregate_slots : 2;
  registerBurstHost(r, lease, slots);
  receipt(r, { kind: 'lease-registered', lease: lease.id, host: lease.host, pregateSlots: slots, until: lease.endsAt }, now);
  writeBoard(r, now);
  return { outcome: 'ok', host: lease.host, until: lease.endsAt };
}

/** Drain: no new pregates (unregister), wait for inflight ones until ttl + grace (budget: no wait), then stop. */
export function leaseDrain(ctx: NodeContext, deps: NodeDeps = {}): Out {
  const now = deps.now?.() ?? new Date(); const r = root(ctx); const run = loadRun(ctx);
  const lease = loadLeases(r).find(l => l.id === run.leaseId);
  if (!lease) return { outcome: 'fail', error: `lease ${run.leaseId} vanished` };
  if (lease.state !== 'draining') { updateLease(r, lease.id, { state: 'draining' }); receipt(r, { kind: 'lease-draining', lease: lease.id, why: run.drainWhy }, now); }
  unregisterBurstHost(r, lease.host);
  const inf = actuate(deps, 'inflight', lease.host, lease.id);
  const inflight = inf.status === 0 ? Number.parseInt(inf.stdout.trim().split('\n').at(-1) ?? '0', 10) || 0 : 0;
  const hardEnd = Date.parse(lease.endsAt ?? now.toISOString()) + DRAIN_GRACE_MIN * 60_000;
  if (inflight > 0 && run.drainWhy !== 'budget' && now.getTime() < hardEnd) {
    return { outcome: 'wait', host: lease.host, inflight, stopBy: new Date(hardEnd).toISOString() };
  }
  return { outcome: 'stop', host: lease.host, inflight };
}

// ── reservation ──────────────────────────────────────────────────────────────
export function reservationSync(ctx: NodeContext, deps: NodeDeps = {}): Out {
  const now = deps.now?.() ?? new Date();
  if (!live(ctx)) {
    return { ...shadow(ctx, { reservation: releasePhase(stateRoot(ctx), now) }, now), outcome: 'ok' };
  }
  const { change, reservation } = syncReservation(root(ctx), stateRoot(ctx), now);
  return { outcome: 'ok', change, active: reservation.active, phase: reservation.phase, version: reservation.version };
}

/** Goal line: every successful path ends here so the registry's ledger-line goal sees this window. */
export function windowDone(ctx: NodeContext, deps: NodeDeps = {}): Out {
  const now = deps.now?.() ?? new Date();
  const ledger = typeof ctx.nodeInput?.ledger === 'string' ? ctx.nodeInput.ledger.replaceAll('{stateRoot}', stateRoot(ctx))
    : join(stateRoot(ctx), 'loops', `${ctx.graphId ?? 'res'}.jsonl`);
  mkdirSync(dirname(ledger), { recursive: true });
  appendFileSync(ledger, `${JSON.stringify({ window: ctx.input?.window ?? 'manual', graph: ctx.graphId, runId: ctx.runId, stage: ctx.input?.stage ?? 'manual', at: now.toISOString() })}\n`);
  // BURST-READY: the guardian's burst_hosts_ready KPI file (node input kpi_file · max_age_days — YAML, not code)
  const kpiFile = typeof ctx.nodeInput?.kpi_file === 'string' ? ctx.nodeInput.kpi_file.replaceAll('{stateRoot}', stateRoot(ctx)) : null;
  const age = typeof ctx.nodeInput?.max_age_days === 'number' && ctx.nodeInput.max_age_days > 0 ? ctx.nodeInput.max_age_days : READY_MAX_AGE_DAYS;
  if (kpiFile) { const snap = burstReadySnapshot(root(ctx), age, now, (deps.burstHosts ?? burstPoolHosts)()); mkdirSync(dirname(kpiFile), { recursive: true }); writeFileSync(kpiFile, `${JSON.stringify(snap)}\n`); return { outcome: 'ok', ledger, burstReady: snap.ready }; }
  return { outcome: 'ok', ledger };
}

// ── CLOUD-VM-ROSTER (0.4.2) — the vm-roster graph's steps (src/res-graphs/vm-roster.ts · policy graphs/policies/vm-roster.yaml)
function rosterDeps(ctx: NodeContext, deps: NodeDeps): RosterDeps {
  const now = deps.now?.() ?? new Date();
  const policyPath = typeof ctx.nodeInput?.policy === 'string' ? ctx.nodeInput.policy : undefined;
  return {
    now, live: live(ctx), root: root(ctx), seatState: seatState(ctx), leases: () => loadLeases(root(ctx)),
    actuate: (s, h, tag) => actuate(deps, s, h, tag), incident: incidentDoor(ctx, deps),
    dailyCapUsd: () => approvedDailyCapUsd(stateRoot(ctx)), policy: loadVmRosterPolicy(policyPath), shadow: would => shadow(ctx, would, now),
  };
}

export function runNode(command: string, ctx: NodeContext, deps: NodeDeps = {}): Out {
  switch (command) {
    case 'onboard-simulate': {
      if (!deps.onboardSimulation) return { outcome: 'error', error: 'isolated simulation dependency required' };
      const message = ctx.nodeInput?.message;
      if (typeof message !== 'string') return { outcome: 'error', error: 'onboard message required' };
      try { return { ...deps.onboardSimulation.run(message) }; }
      catch (error) { return { outcome: 'error', error: error instanceof Error ? error.message : String(error) }; }
    }
    case 'roster-collect': return rosterCollect(rosterDeps(ctx, deps));
    case 'roster-judge': return rosterJudge(rosterDeps(ctx, deps));
    case 'roster-stop': return rosterStop(rosterDeps(ctx, deps));
    case 'roster-report': return rosterReport(rosterDeps(ctx, deps));
    case 'window-done': return windowDone(ctx, deps);
    case 'ready-pick': return readyPick(ctx, deps);
    case 'ready-mark': return readyMark(ctx, deps);
    case 'run-fail': return runFail(ctx, deps);
    case 'run-stop': return runStop(ctx, deps);
    case 'service-tick': {
      if (!live(ctx)) return { outcome: 'fail' };
      const moved = reconcileServices(root(ctx), serviceReconcileDeps(stateRoot(ctx)));
      // A pending Guardian delivery must not starve a simultaneous burst drain.
      return { ...burstRoute(ctx, deps), busy: moved === null, moved };
    }
    case 'lease-route': return leaseRoute(ctx, deps);
    case 'lease-start': return leaseStart(ctx, deps);
    case 'lease-register': return leaseRegister(ctx, deps);
    case 'lease-drain': return leaseDrain(ctx, deps);
    case 'reservation-sync': return reservationSync(ctx, deps);
    default:
      if (command.startsWith('step:')) return step(ctx, command.slice(5), deps);
      return { outcome: 'error', error: `unknown res node: ${command}` };
  }
}

if (startedHere(import.meta)) {
  try {
    const path = process.env.ELANOUS_GRAPH_CONTEXT;
    const ctx = path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as NodeContext : {};
    console.log(JSON.stringify(runNode(process.argv[2] ?? '', ctx)));
  } catch (error) {
    console.log(JSON.stringify({ outcome: 'error', error: error instanceof Error ? error.message : String(error) }));
    process.exitCode = 1;
  }
}
