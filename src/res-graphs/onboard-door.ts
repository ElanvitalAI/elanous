/**
 * GUARDIAN-HOST-ONBOARD-DOOR (0.4.3) — a NEW machine that already runs (person-plugged · person-ssh'd) becomes a federation
 * member in one door run: detection → sanitize → real-work PASS (catchup · auth · light pregate) → ledger registration.
 *
 * S: the simulated path landed (#41433 — onboard-simulation.ts · guardian onboard-simulate fixture CLI) but production
 *    could not enroll a real host: `res:onboard:<host>` had no door intent, no CLI, and no actuator step.
 * C: actuator seam already carries every machine-touching step (res-actuator.sh sanitize · catchup · auth · smoke) —
 *    the missing piece is a ledger-registering driver that runs them in order and answers with one receipt.
 * Q: how does `res:onboard:<host>` become detect → sanitize → real-work PASS → registered in the same tick, fail-closed?
 * A: this module = the pure driver + the actuator seam. Steps:
 *    1. detect   → res-actuator.sh detect <host> — one ssh round trip: os · nproc · MemTotal · container · wsl (JSON)
 *    2. sanitize → res-actuator.sh sanitize <host> — stale /tmp · worktree prune · disk ≥ 15% · MemAvailable ≥ 4 GiB
 *    3. real work PASS → catchup (rail permit → rail-catchup.py) → auth (codex mirror) → smoke (pregate.py --light)
 *    4. register → markReady(root, host, 'ready', …) · registerBurstHost (pregate pool) · onboard ledger row
 *    A failure at any step marks ready.json 'failed' and returns an incident-shaped result (fail-closed · no partial ledger).
 *    els/hosts.json stays person-edited (src/els/hosts.ts header): the receipt prints the human line instead of writing it.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withFileLockSync } from '../storage/file-lock.js';
import { fileURLToPath } from 'node:url';
import { isReady, loadReady, loadLeases, markReady, receipt, registerBurstHost, type Lease, type ReadyRow } from './burst.js';
import { sanitizeSourceTree, sanitizeSourceTreeAsync, type CloudVmCheckResult } from '../kit/remote-hand/cloud-vm-ready.js';
import { readPolicyFile, resourceFacts } from '../kit/resource-facts/facts.js';
import { loadHostTagSchema, tagError } from '../kit/resource-facts/host-tags.js';
import { fixedVm } from '../kit/resource-facts/sweep-hosts.js';
import { workerHosts } from '../kit/resource-facts/route.js';
import { readinessCurrent } from '../kit/host-readiness/index.js';
import { writeHost } from '../resource-ledger/host-registry.js';
import { catchupRetries, catchupRetryReason, STEP_TIMEOUT_MS } from './res-nodes.js';

export type OnboardStep = 'detect' | 'sanitize' | 'catchup' | 'auth' | 'smoke' | 'register';

export interface Detection {
  readonly os: string;
  readonly cpus: number;
  readonly ramGiB: number;
  readonly container: 'docker' | 'podman' | 'none';
  readonly wsl: boolean;
  readonly ramBytes?: number;
}

export type OnboardOutcome =
  | { outcome: 'registered'; host: string; detection: Detection; receipt: { ready: true; board: true; pregatePool: true; catalog: true }; steps: Array<{ step: OnboardStep; rc: 0; tail: string }> }
  | { outcome: 'incident'; host: string; step: OnboardStep; rc: number; reason: string; tail?: string };

type ActResult = { status: number | null; stdout: string; stderr: string };

export interface OnboardDeps {
  /** The one machine seam: default scripts/res/res-actuator.sh (env ELANOUS_RES_ACTUATOR replaces it in tests). */
  actuate?: (step: string, host: string, leaseId: string) => ActResult;
  now?: () => Date;
  sourceTree?: (host: string) => CloudVmCheckResult;
  registryHealth?: (host: string, health: 'onboarding' | 'ready', reason: string) => void;
  /** GATE-ROLE-LOST-ON-SPOT-ROTATION: the registry row a non-spot onboard writes (declared policy tags ⊕ health ready). */
  registryRow?: (host: string, tags: readonly string[], reason: string) => void;
  registryLedgerPath?: string;
  policyFile?: string;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const HOST_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/u;

/** Read the actuator path — same convention as res-nodes.ts (env ELANOUS_RES_ACTUATOR first). */
export function readActuatorPath(): string {
  return process.env.ELANOUS_RES_ACTUATOR || join(HERE, '..', '..', 'scripts', 'res', 'res-actuator.sh');
}

const tailOf = (stdout: string): string => (stdout.trim().split('\n').filter(l => l.trim()).at(-1) ?? '').slice(0, 300);

/** Parse the actuator's `detect` JSON (last JSON-looking line). Returns null when the line cannot be read. */
export function parseDetection(stdout: string): Detection | null {
  const lines = stdout.split('\n').filter(l => l.trim().startsWith('{')).reverse();
  for (const line of lines) {
    try {
      const j = JSON.parse(line) as Record<string, unknown>;
      const os = typeof j.os === 'string' ? j.os : '';
      const cpus = Number(j.cpus);
      const ramGiB = Number(j.ramGiB);
      const container = j.container === 'docker' || j.container === 'podman' || j.container === 'none' ? j.container : null;
      const wsl = j.wsl === true;
      const ramBytes = Number(j.ramBytes);
      if (!os || os.toLowerCase() === 'darwin-unknown' || !Number.isInteger(cpus) || cpus < 1 || !Number.isFinite(ramGiB) || ramGiB < 1 || !container) return null;
      return { os, cpus, ramGiB, container, wsl, ...(Number.isFinite(ramBytes) && ramBytes > 0 ? { ramBytes } : {}) };
    } catch { /* try the next line */ }
  }
  return null;
}

/** One enrolled-host row in the onboard ledger (`{root}/onboard-ledger.json`) — an append-only history, one row per attempt. */
export interface OnboardLedgerRow {
  readonly host: string; readonly at: string; readonly outcome: 'registered' | 'incident';
  readonly requester: string; readonly reason: string; readonly step?: OnboardStep; readonly rc?: number;
  readonly detection?: Detection;
}

const onboardLedgerPath = (root: string) => join(root, 'onboard-ledger.json');
export function loadOnboardLedger(root: string): OnboardLedgerRow[] {
  if (!existsSync(onboardLedgerPath(root))) return [];
  try { return JSON.parse(readFileSync(onboardLedgerPath(root), 'utf8')) as OnboardLedgerRow[]; } catch { return []; }
}
/** Append one row — read-modify-write under the ledger's file lock, so concurrent onboardings (CLI ⊕ guardian, one lock per host)
 *  never drop each other's row. */
export function appendOnboardLedger(root: string, row: OnboardLedgerRow): void {
  mkdirSync(root, { recursive: true });
  withFileLockSync(`${onboardLedgerPath(root)}.lock`, () => {
    const rows = [...loadOnboardLedger(root), row];
    const tmp = `${onboardLedgerPath(root)}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(rows, null, 1)}\n`, { mode: 0o600 });
    renameSync(tmp, onboardLedgerPath(root));
  }, { breakDeadHolder: true });
}

/** The catalog row the receipt reports (ready.json already feeds `eln res catalog`; this is the receipt's summary row). */
export function discoveredCatalogRow(host: string, detection: Detection, at: string): { host: string; kind: 'onboarded'; ramGiB: number; cpu: number; os: string; at: string } {
  return { host, kind: 'onboarded', ramGiB: detection.ramGiB, cpu: detection.cpus, os: detection.os, at };
}

/**
 * The production onboarding driver. `root` = the RES graph-state root (ready.json · burst-hosts.json live there);
 * `host` = a machine already running (person-plugged) — this driver NEVER powers a machine on (no `start` step, no budget).
 */
export function onboardHost(root: string, target: string | undefined, input: { requester: string; reason: string }, deps: OnboardDeps = {}): OnboardOutcome {
  const facts = resourceFacts({ fresh: true, ledgerPath: deps.registryLedgerPath, policyFile: deps.policyFile });
  const requested = target?.trim().toLowerCase();
  const workers = new Set(workerHosts({ facts }));
  const ready = facts.hosts.filter(f => f.source === 'ledger' && fixedVm(f) && f.state === 'active'
    && workers.has(f.host) && f.registryHealth === 'ready' && readinessCurrent(f)?.verdict === 'ready');
  // Explicit first enrollment of a non-VM remains possible. A named fixed VM must pass the same checks as auto-selection.
  const known = facts.hosts.find(f => f.host === requested) ?? facts.retiredHosts?.find(f => f.host === requested);
  const enrolled = requested === undefined ? loadReady(root) : undefined;
  const host = requested ?? ready.find(f => enrolled?.[f.host]?.state !== 'ready')?.host;
  if (!host || (known?.tags?.includes('billing:fixed') && !ready.includes(known))) {
    return { outcome: 'incident', host: host ?? '', step: 'detect', rc: 2, reason: 'No eligible ready fixed VM in the world ledger' };
  }
  const act = deps.actuate ?? ((step, hst, lease) => {
    const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
    const timeout = step === 'catchup' ? STEP_TIMEOUT_MS.catchup : 600_000;
    const r = spawnSync(readActuatorPath(), [step, hst, lease], { encoding: 'utf8', timeout });
    if (step === 'catchup' && r.error && 'code' in r.error && r.error.code === 'ETIMEDOUT') {
      return { status: null, stdout: r.stdout ?? '', stderr: `budget-kill: catch-up exceeded ${timeout} ms` };
    }
    return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? (r.error ? String(r.error) : '')) };
  });
  const steps = onboardSteps(root, host, input, deps.now?.() ?? new Date(), process.env.ELANOUS_RES_SMOKE_PR, deps);
  let next = steps.next();
  while (!next.done) {
    const request = next.value;
    if (Array.isArray(request)) { next = steps.next(act(...request)); continue; }
    if ('source' in request) {
      try { next = steps.next(sourceResult((deps.sourceTree ?? (h => sanitizeSourceTree(h, 'linux')))(request.source))); }
      catch (error) { next = steps.next({ status: 1, stdout: '', stderr: String(error) }); }
      continue;
    }
    const error = request.register();
    next = steps.next(error ? { status: 1, stdout: '', stderr: error } : { status: 0, stdout: '', stderr: '' });
  }
  return next.value;
}

/** The register step handed to the caller: runs the ledger writes, returns null or the failure reason. */
export type OnboardRegister = (prepareOnly?: boolean) => string | null;

/** The same door, with asynchronous machine calls and synchronous ledger registration. A spot caller gets the register step in
 *  `commitRegister` and must run it itself — inside the lock that also guards its own fleet row (a preemption never interleaves). */
export async function onboardHostAsync(root: string, host: string, input: { requester: string; reason: string },
  opts: {
    actuate: (step: string, host: string, leaseId: string) => Promise<ActResult>;
    now: Date;
    smokePr: string;
    spot?: boolean;
    commitRegister?: (detection: Detection, register: OnboardRegister) => Promise<void>;
  } & OnboardSafety): Promise<OnboardOutcome> {
  const steps = onboardSteps(root, host, input, opts.now, opts.smokePr, opts, opts.spot);
  let next = steps.next();
  while (!next.done) {
    const request = next.value;
    if ('source' in request) {
      // Never synchronous here: it held every other machine of the process for a clone each (12-23 14:47: 57, 61, 49 and 44 s in a row).
      try { next = steps.next(sourceResult(await (opts.sourceTree ?? (h => sanitizeSourceTreeAsync(h, 'linux')))(request.source))); }
      catch (error) { next = steps.next({ status: 1, stdout: '', stderr: String(error) }); }
      continue;
    }
    if (!Array.isArray(request)) {
      try {
        if (opts.commitRegister) await opts.commitRegister(request.detection, request.register);
        else { const error = request.register(); if (error) throw new Error(error); }
        next = steps.next({ status: 0, stdout: '', stderr: '' });
      } catch (error) {
        next = steps.next({ status: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error) });
      }
      continue;
    }
    const [step, h, lease] = request;
    next = steps.next(await opts.actuate(step, h, lease));
  }
  return next.value;
}

const sourceResult = (check: CloudVmCheckResult): ActResult => ({ status: 0, stdout: JSON.stringify(check), stderr: '' });

/** The spot source-tree seams (GUARDIAN-SANITIZE-SOURCE-TREE) both drivers pass through. */
export type OnboardSafety = Pick<OnboardDeps, 'registryHealth' | 'registryLedgerPath' | 'registryRow' | 'policyFile'> & {
  sourceTree?: (host: string) => CloudVmCheckResult | Promise<CloudVmCheckResult> };

/** GATE-ROLE-LOST-ON-SPOT-ROTATION: the tags a host's policy row declares (the tag YAML) that the registry schema accepts. */
export function declaredPolicyTags(host: string, policyFile?: string): string[] {
  const tags = readPolicyFile(policyFile).policy?.hosts?.[host]?.tags;
  const schema = loadHostTagSchema();
  return Array.isArray(tags) ? tags.filter(t => typeof t === 'string' && !tagError(t, schema)) : [];
}

function* onboardSteps(root: string, host: string, input: { requester: string; reason: string }, now: Date,
  smokePr: string | undefined, deps: OnboardSafety = {}, spot = input.requester === 'guardian-spot'):
  Generator<[string, string, string] | { source: string } | { detection: Detection; register: OnboardRegister }, OnboardOutcome, ActResult> {
  if (!HOST_RE.test(host.trim().toLowerCase())) return { outcome: 'incident', host, step: 'detect', rc: 2, reason: `host «${host}» is not a plain token (a-z0-9._-)` };
  const h = host.trim().toLowerCase();
  const runId = `onboard-${h}-${now.toISOString().replace(/[-:]/g, '').slice(0, 13)}`;
  const leaseId = runId;
  const steps: Array<{ step: OnboardStep; rc: 0; tail: string }> = [];
  let detection: Detection | null = null;
  const incident = (step: OnboardStep, rc: number, reason: string, tail?: string): OnboardOutcome => {
    markReady(root, h, 'failed', `onboard ${runId} · ${step} exit ${rc}: ${reason.slice(0, 300)}`, now);
    receipt(root, { kind: 'onboard-incident', host: h, runId, step, exit: rc, reason: reason.slice(0, 300) }, now);
    appendOnboardLedger(root, { host: h, at: now.toISOString(), outcome: 'incident', requester: input.requester, reason: input.reason, step, rc, ...(detection ? { detection } : {}) });
    return { outcome: 'incident', host: h, step, rc, reason, ...(tail !== undefined ? { tail } : {}) };
  };
  const registryHealth = deps.registryHealth ?? ((host: string, health: 'onboarding' | 'ready', reason: string) => {
    const result = writeHost({ op: health === 'onboarding' ? 'add' : 'set', host, kind: 'vm', by: 'GUARDIAN', health, reason }, { now, ledgerPath: deps.registryLedgerPath });
    if (result.result !== 'applied' && result.result !== 'noop') throw new Error(result.why);
  });
  // GATE-ROLE-LOST-ON-SPOT-ROTATION: a host whose role lived only in the tag YAML had no registry row after onboarding; the next
  // registry write (ledger over policy) dropped its role:gate — with the gate spots rotated out, no gate host was left.
  const registryRow = deps.registryRow ?? ((host: string, tags: readonly string[], reason: string) => {
    const result = writeHost({ op: 'add', host, by: 'GUARDIAN', health: 'ready', reason, ...(tags.length ? { addTags: [...tags] } : {}) }, { now, ledgerPath: deps.registryLedgerPath });
    if (result.result !== 'applied' && result.result !== 'noop') throw new Error(result.why);
  });
  if (spot) {
    try { registryHealth(h, 'onboarding', `source tree preparation ${runId}`); }
    catch (e) { return incident('sanitize', 1, `registry onboarding failed: ${String(e)}`); }
  }
  // 1. detect — one ssh round trip
  const dRes = yield ['detect', h, leaseId];
  if (dRes.status !== 0) return incident('detect', dRes.status ?? 1, dRes.stderr.trim() || dRes.stdout.trim().slice(0, 300) || 'detect failed', tailOf(dRes.stdout));
  detection = parseDetection(dRes.stdout);
  if (!detection) return incident('detect', 2, 'detect produced no readable {os,cpus,ramGiB,container} JSON', tailOf(dRes.stdout));
  steps.push({ step: 'detect', rc: 0, tail: `${detection.os} · ${detection.cpus} cpu · ${detection.ramGiB} GiB · ${detection.container}${detection.wsl ? ' · wsl' : ''}` });
  // 2. sanitize (stale /tmp · worktree prune · disk/mem gates)
  const sRes = yield ['sanitize', h, leaseId];
  if (sRes.status !== 0) return incident('sanitize', sRes.status ?? 1, sRes.stderr.trim() || tailOf(sRes.stdout) || 'sanitize failed', tailOf(sRes.stdout));
  steps.push({ step: 'sanitize', rc: 0, tail: tailOf(sRes.stdout) });
  if (spot) {
    if (!detection.os.toLowerCase().startsWith('linux')) return incident('sanitize', 1, 'spot source tree requires Linux');
    const sourced = yield { source: h };
    try {
      if (sourced.status !== 0) throw sourced.stderr;
      const check = JSON.parse(sourced.stdout) as CloudVmCheckResult;
      if (!check.ok) return incident('sanitize', 1, `source_tree_fresh: ${check.detail}`);
      receipt(root, { kind: 'onboard-source-tree', host: h, runId, remediated: check.remediated, detail: check.detail }, now);
    } catch (e) { return incident('sanitize', 1, `source_tree_fresh: ${String(e)}`); }
  }
  // 3. real work PASS — catchup (rail permit) → auth → smoke. A test universe may unset the smoke PR: the step
  //    is then recorded as skipped-in-test, not a silent pass (real runs always have a smoke PR via the actuator).
  if (spot && !smokePr) return incident('smoke', 1, 'spot onboarding requires a real-work smoke target');
  for (const name of ['catchup', 'auth', 'smoke'] as const) {
    if (name === 'smoke' && !smokePr) { steps.push({ step: 'smoke', rc: 0, tail: 'no ELANOUS_RES_SMOKE_PR — smoke not run (test universe)' }); continue; }
    let r = yield [name, h, leaseId];
    // ONBOARD-CATCHUP-DESIRED-CHURN: «desired changed before|during rail» · «rail exit N» (HQ-local) → a fresh catchup (capped) —
    // the next attempt reads the newest desired and the remote's own version first (READY «already current» when it is there)
    for (let retry = 1, cap = name === 'catchup' ? catchupRetries() : 0; r.status !== 0 && retry <= cap; retry++) {
      const why = catchupRetryReason(r.stdout);
      if (!why) break;
      receipt(root, { kind: 'onboard-catchup-retry', host: h, runId, attempt: retry + 1, why }, now);
      r = yield [name, h, leaseId];
    }
    if (r.status !== 0) return incident(name, r.status ?? 1, r.stderr.trim() || tailOf(r.stdout) || `${name} failed`, tailOf(r.stdout));
    if (spot && name === 'smoke') {
      let task: unknown;
      try { task = (JSON.parse(tailOf(r.stdout)) as { task?: unknown }).task; } catch { /* fail closed */ }
      if (typeof task !== 'string' || !/^SPOT_TASK sha=[0-9a-f]{40} secs=[0-9]+ rc=0$/u.test(task)) {
        return incident('smoke', 1, 'real-task PASS receipt missing or invalid', tailOf(r.stdout));
      }
    }
    steps.push({ step: name, rc: 0, tail: tailOf(r.stdout) });
  }
  // 4. register — ready.json + BOARD.md + pregate pool + onboard ledger row (fail-closed: a throw leaves 'failed')
  let prepared = false;
  const register: OnboardRegister = (prepareOnly = false) => {
    try {
      if (prepareOnly) {
        registryHealth(h, 'ready', `source tree verified · awaiting readiness ${runId}`);
        prepared = true;
        return null;
      }
      if (!spot) registryRow(h, declaredPolicyTags(h, deps.policyFile), `onboard passed ${runId}`);
      markReady(root, h, 'ready', `onboard ${runId} · detect → sanitize → catchup → auth → smoke ok · ${detection.os}/${detection.cpus}c/${detection.ramGiB}G`, now);
      // registerBurstHost expects a lease row; onboarding synthesizes one (pregate pool membership only — no lease
      // lifecycle: the graph never starts/stops an onboarded machine, so no row is added to leases.json).
      const synthetic: Lease = { id: leaseId, host: h, ttlMin: 24 * 60, budgetUsd: null, reason: input.reason.slice(0, 200) || `onboard ${runId}`, requester: input.requester, state: 'active', requestedAt: now.toISOString(), startedAt: now.toISOString(), endsAt: new Date(now.getTime() + 24 * 60 * 60_000).toISOString() };
      registerBurstHost(root, synthetic, 2);
      receipt(root, { kind: 'onboard-registered', host: h, runId, requester: input.requester, detection: { os: detection.os, cpus: detection.cpus, ramGiB: detection.ramGiB, container: detection.container, wsl: detection.wsl } }, now);
      appendOnboardLedger(root, { host: h, at: now.toISOString(), outcome: 'registered', requester: input.requester, reason: input.reason, detection });
      if (spot && !prepared) registryHealth(h, 'ready', `source tree verified and onboard passed ${runId}`);
      return null;
    } catch (e) {
      return `ledger write failed: ${e instanceof Error ? e.message : String(e)}`;
    }
  };
  if (spot) {
    // the spot caller publishes its world facts and runs `register` under its fleet lock (onboardHostAsync commitRegister)
    const publication = yield { detection, register };
    if (publication.status !== 0) return incident('register', 1, publication.stderr);
  } else {
    const error = register();
    if (error) return incident('register', 1, error);
  }
  return { outcome: 'registered', host: h, detection, receipt: { ready: true, board: true, pregatePool: true, catalog: true }, steps };
}

/** The human line for els/hosts.json (person-edited by contract — code prints it, never writes it). */
export function elsHostsHumanLine(host: string, detection: Detection): string {
  return `{ "name": "${host}", "baseUrl": "http://${host}.ts.net:8790" } — person edit only (src/els/hosts.ts 머리 주석 · 코드는 쓰지 않는다) · detected ${detection.os}/${detection.cpus}c/${detection.ramGiB}G`;
}

/** Readiness of a previously onboarded host (the door's status face). */
export function onboardStatus(root: string, host: string, maxAgeDays: number, now: Date): { host: string; ready: boolean; row: ReadyRow | null } {
  const row = loadReady(root)[host] ?? null;
  return { host, ready: !!row && row.state === 'ready' && now.getTime() - Date.parse(row.verifiedAt) <= maxAgeDays * 86_400_000, row };
}

export { isReady, loadLeases };
