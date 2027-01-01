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
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { redactSecretText } from '../debug/secret-redaction.js';
import { dirname, join } from 'node:path';
import { withFileLockSync } from '../storage/file-lock.js';
import { fileURLToPath } from 'node:url';
import { isReady, loadReady, loadLeases, markReady, receipt, registerBurstHost, unregisterBurstHost, type Lease, type ReadyRow } from './burst.js';
import { sanitizeSourceTree, sanitizeSourceTreeAsync, type CloudVmCheckResult } from '../kit/remote-hand/cloud-vm-ready.js';
import { policyPath, readPolicyFile, resourceFacts } from '../kit/resource-facts/facts.js';
import { loadHostTagSchema, tagError } from '../kit/resource-facts/host-tags.js';
import { fixedVm } from '../kit/resource-facts/sweep-hosts.js';
import { workerHosts } from '../kit/resource-facts/route.js';
import { readinessCurrent } from '../kit/host-readiness/index.js';
import { writeHost } from '../resource-ledger/host-registry.js';
import { prepareMachine } from './machine-prepare.js';
import type { ReadyPort } from '../kit/spot-ready/index.js';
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
  actuate?: (step: string, host: string, leaseId: string) => ActResult | Promise<ActResult>;
  now?: () => Date;
  sourceTree?: (host: string) => CloudVmCheckResult;
  registryHealth?: (host: string, health: 'onboarding' | 'ready', reason: string) => void;
  /** GATE-ROLE-LOST-ON-SPOT-ROTATION: the registry row a non-spot onboard writes (declared policy tags ⊕ health ready). */
  registryRow?: (host: string, tags: readonly string[], reason: string) => void;
  registryLedgerPath?: string;
  policyFile?: string;
  markReady?: typeof markReady;
  registerBurstHost?: typeof registerBurstHost;
  receipt?: typeof receipt;
  appendOnboardLedger?: typeof appendOnboardLedger;
  /** Writes one note on the server and reads it back. */ store?: (host: string) => Promise<string | null>;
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
export async function onboardHost(root: string, target: string | undefined, input: { requester: string; reason: string }, deps: OnboardDeps = {}): Promise<OnboardOutcome> {
  const facts = resourceFacts({ fresh: true, allowFallback: false, ledgerPath: deps.registryLedgerPath, policyFile: deps.policyFile });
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
  if (!HOST_RE.test(host.toLowerCase())) return { outcome: 'incident', host, step: 'detect', rc: 2, reason: `host «${host}» is not a plain token (a-z0-9._-)` };
  let last: StepStop | null = null;
  const p = preparationSteps(root, host, input, { ...deps, actuate: async (...ask) => act(...ask), now: deps.now?.() ?? new Date(), smokePr: process.env.ELANOUS_RES_SMOKE_PR });
  const step = (ask: () => Promise<StepStop | null>): ReadyPort => async () => (last = await ask())?.reason ?? null;
  // The same unit a new spot goes through: a step that stops is put right and asked again before the server is refused.
  const end = await prepareMachine(root, { host, kind: 'fixed', roles: ['gate', 'test'] }, { now: () => performance.now(), once: ['versions'],
    steps: { detect: step(p.detect), source: step(p.source), versions: step(p.versions), logins: step(p.logins), check: step(p.check), register: step(p.register),
      store: async () => { const why = await deps.store?.(host) ?? null; if (why) last = { step: 'smoke', rc: 1, reason: why }; return why; } },
    record: row => receipt(root, { kind: 'spot-ready', ...row }, new Date()) });
  return end.exit === 'ready' ? p.done() : p.incident(last ?? { step: 'register', rc: 1, reason: end.why });
}

/** The register step handed to the caller: runs the ledger writes, returns null or the failure reason. */
export type OnboardRegister = (prepareOnly?: boolean) => string | null;

/** The same door, with asynchronous machine calls and synchronous ledger registration. A spot caller gets the register step in
 *  `commitRegister` and must run it itself — inside the lock that also guards its own fleet row (a preemption never interleaves). */
export async function onboardHostAsync(root: string, host: string, input: { requester: string; reason: string },
  opts: {
    actuate: (step: string, host: string, leaseId: string) => Promise<ActResult>;
    now: Date;
    /** Absent = no test is run (test universe). */ smokePr?: string;
    spot?: boolean;
    /** HQ-local directory for complete failed-step diagnostics. */
    outputRoot?: string;
    commitRegister?: (detection: Detection, register: OnboardRegister) => Promise<void>;
  } & OnboardSafety): Promise<OnboardOutcome> {
  return walk(onboardSteps(root, host, input, opts.now, opts.smokePr, opts, opts.spot), { ...opts, spot: opts.spot ?? input.requester === 'guardian-spot', outputRoot: opts.outputRoot ?? root });
}

type AsyncDoor = Parameters<typeof onboardHostAsync>[3];
function saveFailureOutput(opts: AsyncDoor, host: string, step: string, result: ActResult): void {
  if (!opts.spot || !opts.outputRoot || !/^[a-z0-9][a-z0-9._-]{0,62}$/u.test(host)) return;
  const dir = join(opts.outputRoot, 'onboard-output');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // DIRECTOR 12-29: the auth step handles leased keys and sign-ins, so even its masked output is not kept — only that it
  // failed and its exit code. Every other step's output passes the shared secret masking before it reaches the disk.
  const row = step === 'auth'
    ? { step, at: opts.now.toISOString(), status: result.status, note: `auth step failed, exit code ${result.status ?? 'none'}` }
    : { step, at: opts.now.toISOString(), status: result.status, stdout: redactSecretText(result.stdout), stderr: redactSecretText(result.stderr) };
  appendFileSync(join(dir, `${host}.jsonl`), `${JSON.stringify(row)}\n`, { mode: 0o600 });
}
/** Answers what the steps ask for, one after another. */
async function walk<T>(steps: Generator<StepAsk, T, ActResult>, opts: AsyncDoor): Promise<T> {
  let next = steps.next();
  while (!next.done) {
    const request = next.value;
    if ('source' in request) {
      // Never synchronous here: it held every other machine of the process for a clone each.
      try {
        const check = await (opts.sourceTree ?? (h => sanitizeSourceTreeAsync(h, 'linux')))(request.source);
        if (!check.ok && check.failureOutput) saveFailureOutput(opts, request.source, 'source_tree_fresh', check.failureOutput);
        next = steps.next(sourceResult({ ...check, failureOutput: undefined }));
      } catch (error) { next = steps.next({ status: 1, stdout: '', stderr: String(error) }); }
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
    const result = await opts.actuate(step, h, lease);
    if (result.status !== 0) saveFailureOutput(opts, h, step, result);
    next = steps.next(result);
  }
  return next.value;
}

/** The same steps one by one, for a graph that decides itself what follows a stop (graphs/units/spot-ready.yaml). */
export function preparationSteps(root: string, host: string, input: { requester: string; reason: string }, opts: AsyncDoor) {
  opts = { ...opts, spot: opts.spot ?? input.requester === 'guardian-spot', outputRoot: opts.outputRoot ?? root };
  const p = preparation(root, host, input, opts.now, opts.smokePr, opts, opts.spot!);
  return {
    detect: () => walk(p.detect(), opts), source: () => walk(p.sanitize(), opts), versions: () => walk(p.work('catchup'), opts),
    logins: () => walk(p.work('auth'), opts), check: () => walk(p.work('smoke'), opts), register: () => walk(p.register(), opts),
    detected: p.detected, incident: p.incident, done: p.done,
    /** Its registry row counts again: one that was set aside meanwhile is not in the list the last check reads. */
    readmit: p.readmit,
  };
}

const sourceResult = (check: CloudVmCheckResult): ActResult => ({ status: 0, stdout: JSON.stringify(check), stderr: '' });

/** The spot source-tree seams (GUARDIAN-SANITIZE-SOURCE-TREE) both drivers pass through. */
export type OnboardSafety = Pick<OnboardDeps, 'registryHealth' | 'registryLedgerPath' | 'registryRow' | 'policyFile' | 'markReady' | 'registerBurstHost' | 'receipt' | 'appendOnboardLedger'> & {
  sourceTree?: (host: string) => CloudVmCheckResult | Promise<CloudVmCheckResult> };

/** GATE-ROLE-LOST-ON-SPOT-ROTATION: the tags a host's policy row declares (the tag YAML) that the registry schema accepts. */
export function declaredPolicyTags(host: string, policyFile?: string): string[] {
  const { policy, warning } = readPolicyFile(policyFile);
  if (warning || !policy) throw new Error(warning ?? `policy missing or unreadable (${policyFile ?? policyPath()})`);
  if (policy.hosts !== undefined && (typeof policy.hosts !== 'object' || policy.hosts === null || Array.isArray(policy.hosts))) {
    throw new Error('policy hosts must be an object');
  }
  const row = policy.hosts?.[host];
  if (row === undefined) return [];
  if (row === null || typeof row !== 'object' || Array.isArray(row)) {
    throw new Error(`policy hosts.${host} must be an object`);
  }
  if (row.tags === undefined) return [];
  if (!Array.isArray(row.tags)) throw new Error(`policy hosts.${host}.tags must be an array`);
  const schema = loadHostTagSchema();
  const out: string[] = [];
  for (const tag of row.tags) {
    if (typeof tag !== 'string') throw new Error(`policy hosts.${host}.tags must contain only strings`);
    const invalid = tagError(tag, schema);
    if (!invalid) out.push(tag);
  }
  return out;
}

type StepAsk = [string, string, string] | { source: string } | { detection: Detection; register: OnboardRegister };
/** Why a step stopped. */
export interface StepStop { readonly step: OnboardStep; readonly rc: number; readonly reason: string; readonly tail?: string }
type StepRun = Generator<StepAsk, StepStop | null, ActResult>;

/** One preparation of one machine, step by step. onboardHostAsync walks them in a row, spot-ready@1 one graph node each. */
function preparation(root: string, host: string, input: { requester: string; reason: string }, now: Date,
  smokePr: string | undefined, deps: OnboardSafety, spot: boolean) {
  const h = host.trim().toLowerCase();
  const runId = `onboard-${h}-${now.toISOString().replace(/[-:]/g, '').slice(0, 13)}`;
  const leaseId = runId;
  const steps: Array<{ step: OnboardStep; rc: 0; tail: string }> = [];
  let detection: Detection | null = null;
  const stop = (step: OnboardStep, rc: number, reason: string, tail?: string): StepStop => ({ step, rc, reason, ...(tail !== undefined ? { tail } : {}) });
  const incident = ({ step, rc, reason, tail }: StepStop): OnboardOutcome => {
    // The cause stands in the last line: a long text keeps its start and its end.
    const said = reason.length <= 300 ? reason : `${reason.slice(0, 90)} … ${reason.trimEnd().slice(-207)}`; // not-policy: length of one ledger field
    markReady(root, h, 'failed', `onboard ${runId} · ${step} exit ${rc}: ${said}`, now);
    receipt(root, { kind: 'onboard-incident', host: h, runId, step, exit: rc, reason: said }, now);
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
  const passed = (step: OnboardStep, tail: string) => { steps.push({ step, rc: 0, tail }); return null; };

  // 1. detect — one ssh round trip
  function* detect(): StepRun {
    if (!HOST_RE.test(h)) return stop('detect', 2, `host «${host}» is not a plain token (a-z0-9._-)`);
    if (spot) {
      try { registryHealth(h, 'onboarding', `source tree preparation ${runId}`); }
      catch (e) { return stop('sanitize', 1, `registry onboarding failed: ${String(e)}`); }
    }
    const r = yield ['detect', h, leaseId];
    if (r.status !== 0) return stop('detect', r.status ?? 1, r.stderr.trim() || r.stdout.trim().slice(0, 300) || 'detect failed', tailOf(r.stdout));
    detection = parseDetection(r.stdout);
    if (!detection) return stop('detect', 2, 'detect produced no readable {os,cpus,ramGiB,container} JSON', tailOf(r.stdout));
    return passed('detect', `${detection.os} · ${detection.cpus} cpu · ${detection.ramGiB} GiB · ${detection.container}${detection.wsl ? ' · wsl' : ''}`);
  }
  // 2. sanitize (stale /tmp · worktree prune · disk/mem gates), then the source tree of a spot
  function* sanitize(): StepRun {
    const r = yield ['sanitize', h, leaseId];
    if (r.status !== 0) return stop('sanitize', r.status ?? 1, r.stderr.trim() || tailOf(r.stdout) || 'sanitize failed', tailOf(r.stdout));
    if (spot) {
      if (!detection?.os.toLowerCase().startsWith('linux')) return stop('sanitize', 1, 'spot source tree requires Linux');
      const sourced = yield { source: h };
      try {
        if (sourced.status !== 0) throw sourced.stderr;
        const check = JSON.parse(sourced.stdout) as CloudVmCheckResult;
        if (!check.ok) return stop('sanitize', 1, `source_tree_fresh: ${check.detail}`);
        receipt(root, { kind: 'onboard-source-tree', host: h, runId, remediated: check.remediated, detail: check.detail }, now);
      } catch (e) { return stop('sanitize', 1, `source_tree_fresh: ${String(e)}`); }
    }
    return passed('sanitize', tailOf(r.stdout));
  }
  // 3. real work PASS — catchup (rail permit) → auth → smoke. A test universe may unset the smoke PR: the step
  //    is then recorded as skipped-in-test, not a silent pass (real runs always have a smoke PR via the actuator).
  function* work(name: 'catchup' | 'auth' | 'smoke'): StepRun {
    if (spot && !smokePr) return stop('smoke', 1, 'spot onboarding requires a real-work smoke target');
    if (name === 'smoke' && !smokePr) return passed('smoke', 'no ELANOUS_RES_SMOKE_PR — smoke not run (test universe)');
    let r = yield [name, h, leaseId];
    // ONBOARD-CATCHUP-DESIRED-CHURN: «desired changed before|during rail» · «rail exit N» (HQ-local) → a fresh catchup (capped) —
    // the next attempt reads the newest desired and the remote's own version first (READY «already current» when it is there)
    for (let retry = 1, cap = name === 'catchup' ? catchupRetries() : 0; r.status !== 0 && retry <= cap; retry++) {
      const why = catchupRetryReason(r.stdout);
      if (!why) break;
      receipt(root, { kind: 'onboard-catchup-retry', host: h, runId, attempt: retry + 1, why }, now);
      r = yield [name, h, leaseId];
    }
    if (r.status !== 0) return stop(name, r.status ?? 1, r.stderr.trim() || tailOf(r.stdout) || `${name} failed`, tailOf(r.stdout));
    if (spot && name === 'smoke') {
      let task: unknown;
      try { task = (JSON.parse(tailOf(r.stdout)) as { task?: unknown }).task; } catch { /* fail closed */ }
      if (typeof task !== 'string' || !/^SPOT_TASK sha=[0-9a-f]{40} secs=[0-9]+ rc=0$/u.test(task)) {
        return stop('smoke', 1, 'real-task PASS receipt missing or invalid', tailOf(r.stdout));
      }
    }
    return passed(name, tailOf(r.stdout));
  }
  // 4. register — ready.json + BOARD.md + pregate pool + onboard ledger row (fail-closed: a throw leaves 'failed')
  let prepared = false;
  const write: OnboardRegister = (prepareOnly = false) => {
    if (!detection) return 'nothing was measured';
    let wroteBurstHost = false;
    let wroteOnboardLedger = false;
    let wroteReceipt = false;
    try {
      if (prepareOnly) {
        registryHealth(h, 'ready', `source tree verified · awaiting readiness ${runId}`);
        prepared = true;
        return null;
      }
      const tags = spot ? [] : declaredPolicyTags(h, deps.policyFile);
      (deps.markReady ?? markReady)(root, h, 'ready', `onboard ${runId} · ${steps.map(s => s.step).join(' → ')} ok · ${detection.os}/${detection.cpus}c/${detection.ramGiB}G`, now);
      // registerBurstHost expects a lease row; onboarding synthesizes one (pregate pool membership only — no lease
      // lifecycle: the graph never starts/stops an onboarded machine, so no row is added to leases.json).
      const synthetic: Lease = { id: leaseId, host: h, ttlMin: 24 * 60, budgetUsd: null, reason: input.reason.slice(0, 200) || `onboard ${runId}`, requester: input.requester, state: 'active', requestedAt: now.toISOString(), startedAt: now.toISOString(), endsAt: new Date(now.getTime() + 24 * 60 * 60_000).toISOString() };
      (deps.registerBurstHost ?? registerBurstHost)(root, synthetic, 2);
      wroteBurstHost = true;
      (deps.appendOnboardLedger ?? appendOnboardLedger)(root, { host: h, at: now.toISOString(), outcome: 'registered', requester: input.requester, reason: input.reason, detection });
      wroteOnboardLedger = true;
      (deps.receipt ?? receipt)(root, { kind: 'onboard-registered', host: h, runId, requester: input.requester, detection: { os: detection.os, cpus: detection.cpus, ramGiB: detection.ramGiB, container: detection.container, wsl: detection.wsl } }, now);
      wroteReceipt = true;
      // Write OP ledger last so any failure in markReady, pool registration, onboard ledger, or receipt never leaves OP ready alongside an incident.
      if (!spot) registryRow(h, tags, `onboard passed ${runId}`);
      if (spot && !prepared) registryHealth(h, 'ready', `source tree verified and onboard passed ${runId}`);
      return null;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (wroteReceipt && !deps.receipt) {
        try {
          const rPath = join(root, 'receipts.jsonl');
          withFileLockSync(`${rPath}.lock`, () => {
            if (!existsSync(rPath)) return;
            const lines = readFileSync(rPath, 'utf8').split('\n').filter(Boolean);
            let idx = -1;
            for (let i = lines.length - 1; i >= 0; i--) {
              try {
                const row = JSON.parse(lines[i]!) as { kind?: unknown; host?: unknown; runId?: unknown; at?: unknown };
                if (row.kind === 'onboard-registered' && row.host === h && row.runId === runId && row.at === now.toISOString()) {
                  idx = i;
                  break;
                }
              } catch { /* ignore malformed line */ }
            }
            if (idx >= 0) {
              const next = [...lines.slice(0, idx), ...lines.slice(idx + 1)];
              const tmp = `${rPath}.${process.pid}.tmp`;
              writeFileSync(tmp, next.length ? `${next.join('\n')}\n` : '', { mode: 0o600 });
              renameSync(tmp, rPath);
            }
          }, { breakDeadHolder: true });
        } catch { /* best-effort receipt cleanup */ }
      }
      if (wroteOnboardLedger && !deps.appendOnboardLedger) {
        try {
          withFileLockSync(`${onboardLedgerPath(root)}.lock`, () => {
            const rows = loadOnboardLedger(root);
            let idx = -1;
            for (let i = rows.length - 1; i >= 0; i--) {
              const r = rows[i];
              if (r && r.host === h && r.at === now.toISOString() && r.outcome === 'registered') { idx = i; break; }
            }
            if (idx >= 0) {
              const next = [...rows.slice(0, idx), ...rows.slice(idx + 1)];
              const tmp = `${onboardLedgerPath(root)}.${process.pid}.tmp`;
              writeFileSync(tmp, `${JSON.stringify(next, null, 1)}\n`, { mode: 0o600 });
              renameSync(tmp, onboardLedgerPath(root));
            }
          }, { breakDeadHolder: true });
        } catch { /* best-effort onboard-ledger cleanup */ }
      }
      if (wroteBurstHost && !deps.registerBurstHost) {
        try { unregisterBurstHost(root, h); } catch { /* best-effort pool cleanup */ }
      }
      return `ledger write failed: ${msg}`;
    }
  };
  function* register(): StepRun {
    if (!detection) return stop('register', 1, 'nothing was measured');
    // the spot caller publishes its world facts and runs `write` under its fleet lock (onboardHostAsync commitRegister)
    if (spot) { const r = yield { detection, register: write }; return r.status === 0 ? null : stop('register', 1, r.stderr); }
    const error = write();
    return error ? stop('register', 1, error) : null;
  }
  const done = (): OnboardOutcome => ({ outcome: 'registered', host: h, detection: detection!, receipt: { ready: true, board: true, pregatePool: true, catalog: true }, steps });
  const readmit = () => registryHealth(h, 'onboarding', `prepared, not measured yet ${runId}`);
  return { host: h, detect, sanitize, work, register, incident, done, readmit, detected: () => detection };
}

function* onboardSteps(root: string, host: string, input: { requester: string; reason: string }, now: Date,
  smokePr: string | undefined, deps: OnboardSafety = {}, spot = input.requester === 'guardian-spot'): Generator<StepAsk, OnboardOutcome, ActResult> {
  const p = preparation(root, host, input, now, smokePr, deps, spot);
  if (!HOST_RE.test(p.host)) return { outcome: 'incident', host, step: 'detect', rc: 2, reason: `host «${host}» is not a plain token (a-z0-9._-)` };
  for (const step of [p.detect, p.sanitize, () => p.work('catchup'), () => p.work('auth'), () => p.work('smoke'), p.register]) {
    const stopped = yield* step();
    if (stopped) return p.incident(stopped);
  }
  return p.done();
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
