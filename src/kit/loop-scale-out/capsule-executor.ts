import { missingScene } from '../jud-loop-e4/scene-missing.js';
// CAPSULE-EXECUTOR (0.4.4 P0) — remote execution body for leased scale-out capsules.
//
// S: JUDGE-/REVIEW-SCALE-OUT-WIRE plans, leases, persists, and raises L0 budget cards,
//    but leased capsules had no execution body running remote work and delivering signed receipts.
// C: Reuse existing remote doors strictly by work kind — NO new remote runner:
//    - judge-candidate / e4-run  -> land-graph pregate host path (RES/tools/pregate --light --host)
//    - security-review           -> `eln self review <pr> --json` (via guardian LLM supply plan; GLM forbidden) — `self review`
//                                   has no host option and the root `--remote <name>` is a nexus bookmark (only as a LEADING flag),
//                                   so the review runs on this host inside the review slot door; the lease host is accounting only
//    CAPSULE-DOOR-ARGV (대표 12-02 17:0x P0): 12-01 22:01Z → every review / cell-E4 capsule died «unknown option '--remote'» (0/200 ·
//    queue 78 · oldest 22 h) — the argv was compared to literals, never parsed. capsule-executor.argv.test.ts now feeds each
//    built argv to the real commander program (unknown command / option = fail).
//    - generic (long work)       -> `eln mission run --prompt <cell@head> --output-format json` hand (no host option)
//    Renew leases while running (D1), fence every sign through ScaleOutExecutor.commitLease (0 double-signs),
//    and persist durable receipts for judge-butler / review-loop consumption.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import type {
  CommitResult,
  LeasedCapsule,
  ScaleOutExecutor,
  ScaleSupplyLane,
  ScaleWorkKind,
} from './index.js';

const minuteMs = 60_000; // unit conversion (1 minute in ms)
const hostPattern = /^(?:[\w.-]+@)?[\w.-]+$/u;
const forbiddenProviderRe = /\b(?:glm|z-?ai|zhipu)\b/iu;

export type CapsuleDoorKind = 'land-graph-pregate' | 'self-review-remote' | 'mission-hand';

/** Guardian LLM supply lane spec (model / ACP flags attached when the guardian supplies a lane). */
export interface CapsuleSupplyLaneSpec {
  readonly lane: string;
  readonly engine: 'api' | 'acp' | 'cli';
  readonly model?: string;
  readonly acpBackend?: string;
  readonly acpModel?: string;
}

export interface CapsuleSupplyPlan {
  readonly lanes: readonly ScaleSupplyLane[];
  readonly specs?: Readonly<Record<string, CapsuleSupplyLaneSpec>>;
}

export type SupplyRouteResult =
  | { readonly ok: true; readonly lane?: string; readonly cliArgs: readonly string[]; readonly spec?: CapsuleSupplyLaneSpec }
  | { readonly ok: false; readonly reason: string };

/** Command invocation targeting an EXISTING remote door (zero new remote runner). */
export interface CapsuleDoorInvocation {
  readonly door: CapsuleDoorKind;
  readonly host: string;
  readonly workKind: ScaleWorkKind;
  readonly command: string;
  readonly args: readonly string[];
  readonly lane?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export interface CapsuleDoorOutcome {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly summary: string;
  readonly receiptPath?: string;
  readonly receiptSha256?: string;
  readonly verdict?: string;
  readonly reason?: string;
  /**
   * CAPSULE-OUTCOME-CLASS (12-06 · 140 judge «red» and ~18 review «fail» verdicts were counted as capsule failures and retried):
   * judged = the door finished its job and the answer is «no» (pregate RED · a pinned review verdict) — a result, never retried
   * at this head · infra = the host or a slot refused (no attempt spent) · permanent = the PR is no longer open (parked at once).
   * Absent on a failure = an ordinary failure (attempt counted).
   */
  readonly scenePath?: string;
  readonly outcomeClass?: 'judged' | 'infra' | 'permanent' | 'scene-missing';
}

export interface CapsuleDoorRunnerContext {
  readonly lease: LeasedCapsule;
  readonly invocation: CapsuleDoorInvocation;
  readonly signal: AbortSignal;
}

export interface CapsuleDoorRunner {
  run(ctx: CapsuleDoorRunnerContext): Promise<CapsuleDoorOutcome>;
}

/** Durable execution receipt written for every completed or fenced capsule. */
export interface CapsuleReceipt {
  readonly v: 1;
  readonly capsuleId: string;
  readonly workerId: string;
  readonly agentId: string;
  readonly shardKey: string;
  readonly generation: number;
  readonly host: string;
  readonly workKind: ScaleWorkKind;
  readonly door: CapsuleDoorKind;
  readonly lane?: string;
  readonly cell: string;
  readonly head: string;
  readonly pr?: number;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly renewals: number;
  readonly doorOutcome: CapsuleDoorOutcome;
  readonly committed: boolean;
  readonly signed: boolean;
  readonly commitReason?: string;
  readonly signedBy?: string;
}

/** Signer sink (judge-butler or review-loop) invoked strictly inside commitLease generation fencing. */
export interface CapsuleSignSink {
  readonly signerId: string;
  sign(lease: LeasedCapsule, receipt: Omit<CapsuleReceipt, 'committed' | 'signed' | 'commitReason' | 'signedBy'>): void;
}

export interface CapsuleDoorBuilderOpts {
  readonly pregateToolPath?: string;
  readonly elanousBin?: string;
  readonly releaseVersion?: string;
  readonly supplyPlan?: CapsuleSupplyPlan | null;
}

export function isValidRemoteHost(host: string): boolean {
  return host.length > 0 && !host.startsWith('-') && hostPattern.test(host);
}

/** Resolve guardian LLM supply lane flags fail-closed (never allows GLM/z-ai/zhipu or unhealthy lanes). */
export function resolveCapsuleSupplyRoute(
  lease: LeasedCapsule,
  supplyPlan?: CapsuleSupplyPlan | null,
): SupplyRouteResult {
  const lane = lease.lane;
  if (lane && forbiddenProviderRe.test(lane)) {
    return { ok: false, reason: `forbidden-provider: ${lane}` };
  }
  if (!supplyPlan) {
    return { ok: true, ...(lane ? { lane } : {}), cliArgs: [] };
  }
  if (lane) {
    const found = supplyPlan.lanes.find((l) => l.name === lane);
    if (!found) return { ok: false, reason: `supply-lane-unknown: ${lane}` };
    if (!found.healthy || found.cap <= 0) return { ok: false, reason: `supply-lane-unhealthy: ${lane}` };
    const spec = supplyPlan.specs?.[lane];
    if (spec) {
      const checkText = [spec.model, spec.acpBackend, spec.acpModel].filter(Boolean).join(' ');
      if (forbiddenProviderRe.test(checkText)) {
        return { ok: false, reason: `forbidden-provider: ${checkText}` };
      }
      const cliArgs: string[] = [];
      if (spec.engine === 'acp') {
        cliArgs.push('--acp');
        if (spec.acpBackend) cliArgs.push('--acp-backend', spec.acpBackend);
        if (spec.acpModel) cliArgs.push('--acp-model', spec.acpModel);
      } else if (spec.model) {
        cliArgs.push('--model', spec.model);
      }
      return { ok: true, lane, cliArgs, spec };
    }
    return { ok: true, lane, cliArgs: [] };
  }
  const healthy = supplyPlan.lanes.find((l) => l.healthy && l.cap > 0 && !forbiddenProviderRe.test(l.name));
  if (supplyPlan.lanes.length > 0 && !healthy) {
    return { ok: false, reason: 'supply-plan-no-healthy-lane' };
  }
  return { ok: true, ...(healthy ? { lane: healthy.name } : {}), cliArgs: [] };
}

/**
 * Build the invocation for an existing remote door strictly from `lease.item.kind`.
 * Never introduces a new remote runner.
 */
export function buildCapsuleDoorInvocation(
  lease: LeasedCapsule,
  opts: CapsuleDoorBuilderOpts = {},
): { readonly ok: true; readonly invocation: CapsuleDoorInvocation } | { readonly ok: false; readonly reason: string } {
  if (!isValidRemoteHost(lease.host)) {
    return { ok: false, reason: `invalid-remote-host: ${lease.host}` };
  }
  const supply = resolveCapsuleSupplyRoute(lease, opts.supplyPlan);
  if (!supply.ok) {
    return { ok: false, reason: supply.reason };
  }

  const elanousBin = opts.elanousBin ?? 'eln';
  const { item, host } = lease;
  const env: Record<string, string> = {
    ELANOUS_CAPSULE_ID: lease.capsuleId,
    ELANOUS_CAPSULE_GENERATION: String(lease.generation),
    ELANOUS_CAPSULE_SHARD: lease.shardKey,
    ...(supply.lane ? { ELANOUS_SUPPLY_LANE: supply.lane } : {}),
  };

  if (item.kind === 'judge-candidate' || item.kind === 'e4-run') {
    if (typeof item.pr === 'number' && Number.isSafeInteger(item.pr) && item.pr > 0) {
      const pregateCmd = opts.pregateToolPath ?? 'pregate';
      return {
        ok: true,
        invocation: {
          door: 'land-graph-pregate',
          host,
          workKind: item.kind,
          command: pregateCmd,
          args: [String(item.pr), '--light', '--host', host],
          ...(supply.lane ? { lane: supply.lane } : {}),
          env,
        },
      };
    }
    // Cell-level judge/E4 queue row without PR number uses the existing checklist evidence CLI door routed to host
    // (`evidence run --host <name>` = the GATE-DESK host preference · the run itself goes through the gate-remote door).
    const args = ['release', 'checklist', 'evidence', 'run', item.cell, '--host', host];
    if (opts.releaseVersion) args.push('--version', opts.releaseVersion);
    return {
      ok: true,
      invocation: {
        door: 'land-graph-pregate',
        host,
        workKind: item.kind,
        command: elanousBin,
        args,
        ...(supply.lane ? { lane: supply.lane } : {}),
        env,
      },
    };
  }

  if (item.kind === 'security-review') {
    if (typeof item.pr !== 'number' || !Number.isSafeInteger(item.pr) || item.pr <= 0) {
      return { ok: false, reason: `security-review-missing-pr: ${item.id}` };
    }
    return {
      ok: true,
      invocation: {
        door: 'self-review-remote',
        host,
        workKind: item.kind,
        command: elanousBin,
        args: ['self', 'review', String(item.pr), '--json', ...supply.cliArgs],
        ...(supply.lane ? { lane: supply.lane } : {}),
        env,
      },
    };
  }

  // generic / long work -> existing `eln mission run` hand door. `mission run` has no host / goal option (CAPSULE-DOOR-ARGV
  // sweep 12-02: `--host <h> --goal <g>` was an unknown option — no generic producer is live yet, so it never ran): the goal is
  // the prompt and the mission places its own agent; the lease host stays the accounting host.
  const missionArgs = [
    'mission',
    'run',
    '--prompt',
    `${item.cell}@${item.head.slice(0, 12)}`,
    '--output-format',
    'json',
    ...supply.cliArgs,
  ];
  return {
    ok: true,
    invocation: {
      door: 'mission-hand',
      host,
      workKind: item.kind,
      command: elanousBin,
      args: missionArgs,
      ...(supply.lane ? { lane: supply.lane } : {}),
      env,
    },
  };
}

export interface ExecuteCapsuleOpts {
  readonly executor: ScaleOutExecutor;
  readonly lease: LeasedCapsule;
  readonly runner: CapsuleDoorRunner;
  readonly signSink: CapsuleSignSink;
  readonly doorOpts?: CapsuleDoorBuilderOpts;
  readonly renewIntervalMs?: number;
  readonly ledgerPath?: string;
  readonly now?: () => number;
  readonly onRenew?: (lease: LeasedCapsule, count: number) => void;
}

/**
 * Execute ONE leased capsule remotely through its existing door:
 * - builds and validates the existing remote door invocation (including guardian LLM supply plan)
 * - renews the lease periodically while work is in flight (D1)
 * - on success, commits through `ScaleOutExecutor.commitLease` generation fencing so `signSink.sign`
 *   executes AT MOST ONCE per shard across all generations (0 double-signs)
 * - on failure, marks the capsule dead so `reapExpired` reassigns it cleanly
 */
export async function executeLeasedCapsule(opts: ExecuteCapsuleOpts): Promise<CapsuleReceipt> {
  const nowFn = opts.now ?? (() => Date.now());
  const startedAtMs = nowFn();
  const built = buildCapsuleDoorInvocation(opts.lease, opts.doorOpts);

  if (!built.ok) {
    const finishedAtMs = nowFn();
    opts.executor.failLease(opts.lease, finishedAtMs, built.reason);
    const receipt: CapsuleReceipt = {
      v: 1,
      capsuleId: opts.lease.capsuleId,
      workerId: opts.lease.workerId,
      agentId: opts.executor.agentId,
      shardKey: opts.lease.shardKey,
      generation: opts.lease.generation,
      host: opts.lease.host,
      workKind: opts.lease.item.kind,
      door: opts.lease.item.kind === 'security-review' ? 'self-review-remote' : opts.lease.item.kind === 'generic' ? 'mission-hand' : 'land-graph-pregate',
      ...(opts.lease.lane ? { lane: opts.lease.lane } : {}),
      cell: opts.lease.item.cell,
      head: opts.lease.item.head,
      ...(opts.lease.item.pr !== undefined ? { pr: opts.lease.item.pr } : {}),
      startedAt: new Date(startedAtMs).toISOString(),
      finishedAt: new Date(finishedAtMs).toISOString(),
      durationMs: Math.max(0, finishedAtMs - startedAtMs),
      renewals: 0,
      doorOutcome: { ok: false, exitCode: 2, summary: built.reason, reason: built.reason },
      committed: false,
      signed: false,
      commitReason: 'door-refused',
    };
    if (opts.ledgerPath) appendCapsuleReceipt(opts.ledgerPath, receipt);
    return receipt;
  }

  const controller = new AbortController();
  const halfTtlMs = Math.max(10, Math.floor((opts.executor.policy.leaseTtlMin * minuteMs) / 2));
  const renewEveryMs = opts.renewIntervalMs ?? halfTtlMs;
  let renewals = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const scheduleRenew = () => {
    if (stopped || renewEveryMs <= 0) return;
    timer = setTimeout(() => {
      if (stopped) return;
      const renewed = opts.executor.renewLease(opts.lease, nowFn());
      if (renewed) {
        renewals += 1;
        opts.onRenew?.(opts.lease, renewals);
        scheduleRenew();
      }
    }, renewEveryMs);
    if (typeof timer.unref === 'function') timer.unref();
  };
  scheduleRenew();

  let doorOutcome: CapsuleDoorOutcome;
  try {
    doorOutcome = await opts.runner.run({
      lease: opts.lease,
      invocation: built.invocation,
      signal: controller.signal,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    doorOutcome = { ok: false, exitCode: 1, summary: `door-error: ${msg}`, reason: msg };
  } finally {
    stopped = true;
    if (timer) clearTimeout(timer);
  }

  const finishedAtMs = nowFn();
  const baseReceipt: Omit<CapsuleReceipt, 'committed' | 'signed' | 'commitReason' | 'signedBy'> = {
    v: 1,
    capsuleId: opts.lease.capsuleId,
    workerId: opts.lease.workerId,
    agentId: opts.executor.agentId,
    shardKey: opts.lease.shardKey,
    generation: opts.lease.generation,
    host: opts.lease.host,
    workKind: opts.lease.item.kind,
    door: built.invocation.door,
    ...(built.invocation.lane ? { lane: built.invocation.lane } : {}),
    cell: opts.lease.item.cell,
    head: opts.lease.item.head,
    ...(opts.lease.item.pr !== undefined ? { pr: opts.lease.item.pr } : {}),
    startedAt: new Date(startedAtMs).toISOString(),
    finishedAt: new Date(finishedAtMs).toISOString(),
    durationMs: Math.max(0, finishedAtMs - startedAtMs),
    renewals,
    doorOutcome,
  };

  let receipt: CapsuleReceipt;
  if (!doorOutcome.ok && doorOutcome.outcomeClass === 'scene-missing') {
    const commit = opts.executor.commitLease(opts.lease, finishedAtMs, lease => opts.executor.holdScene(lease, doorOutcome.scenePath));
    receipt = { ...baseReceipt, committed: commit.ok, signed: false, commitReason: commit.ok ? 'scene-missing' : commit.reason };
  } else if (!doorOutcome.ok && doorOutcome.outcomeClass === 'judged') {
    // CAPSULE-OUTCOME-CLASS: a judged «no» is this head's result — the shard commits (never re-run at this head), nothing is signed
    const commitRes = opts.executor.commitLease(opts.lease, finishedAtMs);
    receipt = { ...baseReceipt, committed: commitRes.ok, signed: false, commitReason: commitRes.ok ? 'judged' : commitRes.reason };
  } else if (!doorOutcome.ok) {
    // SCALE-POISON-PARK: a door that answered «failed» gives the slot back now and the item goes behind a back-off (never the front)
    const cls = doorOutcome.outcomeClass === 'infra' || doorOutcome.outcomeClass === 'permanent' ? doorOutcome.outcomeClass : 'failed';
    opts.executor.failLease(opts.lease, finishedAtMs, (doorOutcome.summary || doorOutcome.reason || 'remote-door-failed').slice(0, 200), cls);
    receipt = { ...baseReceipt, committed: false, signed: false, commitReason: cls === 'failed' ? 'door-failed' : `door-${cls}` };
  } else {
    let signed = false;
    const commitRes: CommitResult = opts.executor.commitLease(opts.lease, finishedAtMs, (leased) => {
      opts.signSink.sign(leased, baseReceipt);
      signed = true;
    });
    receipt = commitRes.ok
      ? { ...baseReceipt, committed: true, signed, signedBy: opts.signSink.signerId }
      : { ...baseReceipt, committed: false, signed: false, commitReason: commitRes.reason };
  }

  if (opts.ledgerPath) appendCapsuleReceipt(opts.ledgerPath, receipt);
  return receipt;
}

export interface ExecuteBatchOpts {
  readonly executor: ScaleOutExecutor;
  readonly leases: readonly LeasedCapsule[];
  readonly runner: CapsuleDoorRunner;
  readonly signSink: CapsuleSignSink;
  readonly doorOpts?: CapsuleDoorBuilderOpts;
  readonly renewIntervalMs?: number;
  readonly ledgerPath?: string;
  readonly now?: () => number;
}

export interface CapsuleBatchResult {
  readonly receipts: readonly CapsuleReceipt[];
  readonly signed: number;
  readonly fenced: number;
  readonly failed: number;
  readonly peakConcurrent: number;
  readonly renewals: number;
}

/** Execute all leased capsules concurrently and aggregate signed / fenced / concurrency metrics. */
export async function executeLeasedCapsules(opts: ExecuteBatchOpts): Promise<CapsuleBatchResult> {
  if (opts.leases.length === 0) {
    return { receipts: [], signed: 0, fenced: 0, failed: 0, peakConcurrent: 0, renewals: 0 };
  }
  let inFlight = 0;
  let peakConcurrent = 0;

  const instrumentedRunner: CapsuleDoorRunner = {
    async run(ctx) {
      inFlight += 1;
      if (inFlight > peakConcurrent) peakConcurrent = inFlight;
      try {
        return await opts.runner.run(ctx);
      } finally {
        inFlight -= 1;
      }
    },
  };

  const receipts = await Promise.all(
    opts.leases.map((lease) =>
      executeLeasedCapsule({
        executor: opts.executor,
        lease,
        runner: instrumentedRunner,
        signSink: opts.signSink,
        ...(opts.doorOpts ? { doorOpts: opts.doorOpts } : {}),
        ...(opts.renewIntervalMs !== undefined ? { renewIntervalMs: opts.renewIntervalMs } : {}),
        ...(opts.ledgerPath ? { ledgerPath: opts.ledgerPath } : {}),
        ...(opts.now ? { now: opts.now } : {}),
      }),
    ),
  );

  let signed = 0;
  let fenced = 0;
  let failed = 0;
  let renewals = 0;
  for (const r of receipts) {
    renewals += r.renewals;
    if (r.signed) signed += 1;
    else if (r.commitReason === 'judged' || r.commitReason === 'scene-missing') continue; // a result, not a failure (CAPSULE-OUTCOME-CLASS)
    else if (r.doorOutcome.ok && !r.committed) fenced += 1;
    else failed += 1;
  }

  return { receipts, signed, fenced, failed, peakConcurrent, renewals };
}

/** Append one capsule receipt to the durable JSONL ledger. */
export function appendCapsuleReceipt(ledgerPath: string, receipt: CapsuleReceipt): void {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  appendFileSync(ledgerPath, `${JSON.stringify(receipt)}\n`, 'utf8');
}

/** Read recent capsule receipts from the durable JSONL ledger. */
export function readCapsuleReceipts(ledgerPath: string, limit = 200): CapsuleReceipt[] {
  if (!existsSync(ledgerPath)) return [];
  const lines = readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean);
  const out: CapsuleReceipt[] = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as Partial<CapsuleReceipt>;
      if (parsed.v === 1 && typeof parsed.capsuleId === 'string') out.push(parsed as CapsuleReceipt);
    } catch { /* skip malformed line */ }
  }
  return out.slice(-limit);
}

/** Live remote door runner — invokes the existing CLI / RES pregate binary without introducing any new remote runner. */
/**
 * CAPSULE-OUTCOME-CLASS — the class of a failed door from its own structured output (no new pattern list): a pregate door's last
 * JSON line through the fleet conductor's `pregateVerdict` (red → judged · merged/closed → permanent · requeue/timeout → infra), a
 * review door's pinned result JSON (reviewed ⊕ same PR@head ⊕ a verdict ⊕ no error → judged), and the fleet conductor's
 * `infra_failure` patterns (graphs/policies/fleet-conductor.yaml · `infraFailureOf`) for the rest. null policy → only the review rule.
 */
export function classifyDoorFailure(input: {
  readonly kind: ScaleWorkKind; readonly door: CapsuleDoorKind; readonly exitCode: number; readonly stdout: string; readonly tail: string;
  readonly review: Record<string, unknown> | null; readonly pr?: number; readonly head: string;
}, policy: import('../fleet-conductor/index.js').FleetConductorPolicy | null): CapsuleDoorOutcome['outcomeClass'] {
  if (input.kind === 'security-review') {
    const r = input.review;
    if (r && r.reviewed === true && String(r.pr) === String(input.pr) && r.headCommit === input.head && typeof r.verdict === 'string' && r.verdict && r.error === undefined) return 'judged';
  }
  if (!policy) return undefined;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fc = require('../fleet-conductor/index.js') as typeof import('../fleet-conductor/index.js');
  const measuredRed = input.kind === 'e4-run' && e4MeasuredRed(input.exitCode, `${input.stdout}\n${input.tail}`) && !policy.pregate.notOpen.test(input.tail);
  if (input.door === 'land-graph-pregate' && typeof input.pr === 'number' && !measuredRed) {
    const last = input.stdout.split('\n').map((l) => l.trim()).filter(Boolean).reverse().find((l) => l.includes('{') || /PREGATE_PR_NOT_OPEN/u.test(l)) ?? '';
    const notOpenLine = input.tail.split('\n').find((l) => policy.pregate.notOpen.test(l));
    const v = fc.pregateVerdict(input.exitCode, notOpenLine ?? last, policy).verdict;
    if (v === 'red') return 'judged';
    if (v === 'merged' || v === 'closed') return 'permanent';
    if (v === 'requeue' || v === 'timeout') return 'infra';
  }
  if (fc.infraFailureOf(input.tail, policy)) return 'infra';
  return measuredRed ? 'judged' : undefined;
}

/** JUDGE-E4-RED-JUDGED (12-21 live: judge capsule ratio 0.5 · breaker open · scene room 0): an E4 run whose criterion was MEASURED red
 *  (bun test ran and failed · SimKit wrote a receipt with no passing run) is this head's result, not a broken door — the same rule as a
 *  pregate RED. Only exit 1 with the runner's own measurement line · an infra error in the run is never a measurement. */
export function e4MeasuredRed(exitCode: number, text: string): boolean {
  if (exitCode !== 1 || /infra-error|인프라 오류/u.test(text)) return false;
  const bunRed = /Ran \d+ tests? across \d+ files?/u.test(text) && /^\s*[1-9]\d* fail\b/mu.test(text);
  const simRed = /✗ no passing run/u.test(text) && /simkit-receipt\.json/u.test(text);
  return bunRed || simRed;
}

/** The fleet conductor's policy (graphs/policies/fleet-conductor.yaml) · null = unreadable (fail-open: ordinary failures). */
export function liveFleetPolicy(): import('../fleet-conductor/index.js').FleetConductorPolicy | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const g = require('../fleet-conductor/graph-nodes.js') as typeof import('../fleet-conductor/graph-nodes.js');
    return g.loadFleetConductorPolicy();
  } catch { return null; }
}

export function createLiveCapsuleDoorRunner(opts: { readonly timeoutMs?: number; readonly cwd?: string; readonly env?: Readonly<Record<string, string>>; readonly fleetPolicy?: import('../fleet-conductor/index.js').FleetConductorPolicy | null } = {}): CapsuleDoorRunner {
  const timeoutMs = opts.timeoutMs ?? 10 * minuteMs;
  return {
    run({ invocation, lease, signal }) {
      return new Promise<CapsuleDoorOutcome>((resolve) => {
        const child = spawn(invocation.command, [...invocation.args], {
          cwd: opts.cwd,
          env: { ...process.env, ...(opts.env ?? {}), ...(invocation.env ?? {}) },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        let settled = false;
        const finish = (outcome: CapsuleDoorOutcome) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          resolve(outcome);
        };
        const onAbort = () => {
          try { child.kill('SIGTERM'); } catch { /* ignore */ }
          finish({ ok: false, exitCode: 130, summary: 'aborted', reason: 'aborted' });
        };
        signal.addEventListener('abort', onAbort, { once: true });
        const timer = setTimeout(() => {
          try { child.kill('SIGTERM'); } catch { /* ignore */ }
          finish({ ok: false, exitCode: 124, summary: `door-timeout (${timeoutMs}ms)`, reason: 'timeout' });
        }, timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();

        child.stdout?.on('data', (chunk: Buffer) => { stdout = `${stdout}${chunk.toString('utf8')}`.slice(-16_000); });
        child.stderr?.on('data', (chunk: Buffer) => { stderr = `${stderr}${chunk.toString('utf8')}`.slice(-8_000); });
        child.on('error', (err) => {
          finish({ ok: false, exitCode: 127, summary: err.message, reason: err.message });
        });
        child.on('close', (code) => {
          const exitCode = code ?? 1;
          const tail = `${stdout}\n${stderr}`.trim();
          const receiptMatch = /PREGATE_RECEIPT_KEPT\s+(\S+)/u.exec(tail);
          const shaMatch = /"receiptSha256"\s*:\s*"([0-9a-f]{12,64})"/u.exec(tail);
          const verdictMatch = /"verdict"\s*:\s*"([^"]+)"/u.exec(tail);
          let reviewValid = true;
          let review: Record<string, unknown> | null = null;
          if (lease.item.kind === 'security-review') {
            for (const line of stdout.split('\n').reverse()) {
              try {
                const parsed: unknown = JSON.parse(line);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) { review = parsed as Record<string, unknown>; break; }
              } catch { /* other output is not the JSON result */ }
            }
            reviewValid = review?.reviewed === true && String(review.pr) === String(lease.item.pr) && review.headCommit === lease.item.head;
          }
          const ok = exitCode === 0 && reviewValid;
          // Read the child diagnostic before the two-line summary discards Bun's filter.
          if (!ok && lease.item.pr === undefined && (lease.item.kind === 'e4-run' || lease.item.kind === 'judge-candidate')) {
            const missing = missingScene(tail);
            if (missing) return finish({ ok, exitCode, summary: missing.path ?? 'Missing proof scene',
              verdict: 'scene-missing', outcomeClass: 'scene-missing', ...(missing.path ? { scenePath: missing.path } : {}) });
          }
          const outcomeClass = ok ? undefined : classifyDoorFailure({ kind: lease.item.kind, door: invocation.door, exitCode, stdout, tail, review,
            ...(lease.item.pr !== undefined ? { pr: lease.item.pr } : {}), head: lease.item.head }, opts.fleetPolicy ?? null);
          finish({
            ok,
            ...(outcomeClass ? { outcomeClass } : {}),
            exitCode,
            summary: tail.split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 300) || `exit ${exitCode}`,
            ...(receiptMatch?.[1] ? { receiptPath: receiptMatch[1] } : {}),
            ...(shaMatch?.[1] ? { receiptSha256: shaMatch[1] } : {}),
            ...(verdictMatch?.[1] ? { verdict: verdictMatch[1] } : {}),
            ...(exitCode !== 0 ? { reason: `exit-${exitCode}` } : !reviewValid ? { reason: 'review-result-mismatch' } : {}),
          });
        });
      });
    },
  };
}

/** Live sign sink — persists signed capsule outcomes into `<stateRoot>/loop-agents/<agentId>/signed-capsules.jsonl` atomically. */
export function createFileCapsuleSignSink(opts: { readonly signerId: string; readonly stateRoot: string; readonly agentId: string }): CapsuleSignSink {
  const dir = join(opts.stateRoot, 'loop-agents', opts.agentId);
  const signedPath = join(dir, 'signed-capsules.jsonl');
  const latestPath = join(dir, 'last-signed-capsule.json');
  return {
    signerId: opts.signerId,
    sign(lease, receipt) {
      mkdirSync(dir, { recursive: true });
      const row = {
        at: receipt.finishedAt,
        signerId: opts.signerId,
        capsuleId: lease.capsuleId,
        shardKey: lease.shardKey,
        generation: lease.generation,
        host: lease.host,
        workKind: lease.item.kind,
        door: receipt.door,
        cell: lease.item.cell,
        head: lease.item.head,
        ...(lease.item.pr !== undefined ? { pr: lease.item.pr } : {}),
        ...(receipt.lane ? { lane: receipt.lane } : {}),
        ...(receipt.doorOutcome.receiptPath ? { receiptPath: receipt.doorOutcome.receiptPath } : {}),
        ...(receipt.doorOutcome.receiptSha256 ? { receiptSha256: receipt.doorOutcome.receiptSha256 } : {}),
        ...(receipt.doorOutcome.verdict ? { verdict: receipt.doorOutcome.verdict } : {}),
        summary: receipt.doorOutcome.summary,
      };
      appendFileSync(signedPath, `${JSON.stringify(row)}\n`, 'utf8');
      const tmp = `${latestPath}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify(row), 'utf8');
      renameSync(tmp, latestPath);
    },
  };
}
