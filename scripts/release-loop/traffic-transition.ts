import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { debug } from '../../src/debug/log.js';
import type { GraphContext } from './node-verdict.js';
import type { ReleaseLoopConfig } from '../../src/release-loop/release-settings.js';
import { resolvePortablePathLive } from '../../src/kit/host-paths/live.js';
import { defaultWorldPhasePolicyPath, loadWorldPhasePolicy, readWorldPhaseRows, recordWorldPhaseFact, releaseEventWorldPhase, releasePhaseRank,
  type WorldPhasePolicy } from '../../src/world-phase/index.js';

export type ReleaseTrafficEvent = 'cut-start' | 'gate-passed' | 'npm-published' | 'verify-complete' | 'failed';

export interface TrafficBeforeCut {
  global?: string;
  perCycle: Record<string, unknown>;
}

export interface TrafficFile {
  global?: string;
  seats: Record<string, Record<string, unknown>>;
  releaseLifecycle?: { runId: string; version: string; stage: 0 | 1 | 2 | 3; event: ReleaseTrafficEvent; startedAt?: string; updatedAt: string; beforeCut?: TrafficBeforeCut };
  [key: string]: unknown;
}

type ReleaseTrafficConfig = ReleaseLoopConfig & {
  trafficFile?: string;
};

const SEATS = ['OP', 'TC', 'MK', 'UX'] as const;
const STAGE: Record<ReleaseTrafficEvent, 0 | 1 | 2 | 3> = { 'cut-start': 0, 'gate-passed': 1, 'npm-published': 2, 'verify-complete': 2, failed: 3 };
const TRAFFIC_PER_CYCLE = { half: 3, full: 6 } as const;

export interface TrafficTransitionOptions {
  trafficFile?: string;
  lockTimeoutMs?: number;
  now?: () => Date;
  log?: (event: string, fields: Record<string, unknown>) => void;
  /** WORLD-PHASE-PRODUCER-MISSING PR2: where the event writes its world.phase window (absent = no write · trafficOptionsFromConfig
   *  fills it for the live graph). `root` = state root (fed-state/facts.jsonl under it) · `path` = the ledger file itself. */
  worldPhase?: { root?: string; path?: string; policyPath?: string };
}

function waitSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function acquireTrafficLock(path: string, timeoutMs = 10_000): () => void {
  const lock = `${path}.lock.d`;
  const deadline = Date.now() + timeoutMs;
  for (let attempt = 0; ; attempt += 1) {
    try {
      mkdirSync(lock);
      try { writeFileSync(`${lock}/pid`, `${process.pid}\n`, { flag: 'wx', mode: 0o600 }); }
      catch (error) { rmSync(lock, { recursive: true, force: true }); throw error; }
      return () => rmSync(lock, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        // A directory cannot be conditionally renamed by identity. Reclaiming after
        // checking its PID can therefore move a replacement owner's live lock.
        // Fail closed; OP can inspect and remove a stale lock after the warning mail.
        readFileSync(`${lock}/pid`, 'utf8');
        statSync(lock);
      } catch { /* Unknown or concurrently changing locks are left intact. */ }
      if (Date.now() >= deadline) throw new Error(`traffic lock timeout: ${lock}`);
      waitSync(100);
    }
  }
}

function readTrafficFile(path: string): TrafficFile {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('traffic file must contain a JSON object');
  const file = parsed as TrafficFile;
  if (!file.seats || typeof file.seats !== 'object' || Array.isArray(file.seats)
    || !SEATS.every((seat) => file.seats[seat] && typeof file.seats[seat] === 'object' && !Array.isArray(file.seats[seat]))) {
    throw new Error('traffic seats object missing');
  }
  return file;
}

function atomicWriteTrafficFile(path: string, file: TrafficFile): void {
  const temp = `${path}.tmp.${process.pid}.${Date.now()}`;
  const mode = statSync(path).mode & 0o777;
  try {
    writeFileSync(temp, `${JSON.stringify(file, null, 2)}\n`, { flag: 'wx', mode });
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function compareReleaseVersions(left: string, right: string): number {
  const parse = (value: string) => /^(\d+)\.(\d+)\.(\d+)(?:-(alpha|beta|rc)\.(\d+))?$/.exec(value);
  const a = parse(left), b = parse(right);
  if (!a || !b) return left.localeCompare(right);
  for (const index of [1, 2, 3]) {
    const delta = Number(a[index]) - Number(b[index]);
    if (delta) return Math.sign(delta);
  }
  if (!a[4] || !b[4]) return a[4] ? -1 : b[4] ? 1 : 0;
  const rank = { alpha: 0, beta: 1, rc: 2 } as const;
  const kind = rank[a[4] as keyof typeof rank] - rank[b[4] as keyof typeof rank];
  return kind || Math.sign(Number(a[5]) - Number(b[5]));
}

function isLaterRun(current: string | undefined, previous: string | undefined): boolean {
  return Boolean(current && previous && current > previous);
}

/** Apply one monotonic release graph event while preserving unrelated traffic policy fields. */
export async function applyReleaseTrafficEvent(
  context: GraphContext,
  event: ReleaseTrafficEvent,
  options: TrafficTransitionOptions,
): Promise<{ applied: boolean; stage: number; reason?: string; worldPhase?: string }> {
  if (!context.runId) throw new Error('release traffic event requires graph runId');
  const runId = context.runId;
  const version = context.input.version;
  const log = options.log ?? ((name, fields) => debug.log('release-loop.traffic', name, fields));
  try {
    return await applyReleaseTrafficEventChecked(context, event, options, runId, version, log);
  } catch (error) {
    // r1 delta ③: traffic unset · unreadable · lock timeout — the window still opens or closes by the event itself (fail toward
    // the event's phase: a failed cut closes rail like a missing fact does · a failed verify still reopens it).
    recordReleaseWorldPhaseUnverified(event, { version, runId, startedAt: context.startedAt }, options.worldPhase,
      error instanceof Error ? error.message : String(error), log);
    throw error;
  }
}

async function applyReleaseTrafficEventChecked(context: GraphContext, event: ReleaseTrafficEvent, options: TrafficTransitionOptions,
  runId: string, version: string, log: (event: string, fields: Record<string, unknown>) => void,
): Promise<{ applied: boolean; stage: number; reason?: string; worldPhase?: string }> {
  if (!options.trafficFile) throw new Error('traffic file path is not configured');
  const path = resolve(options.trafficFile);
  if (!existsSync(path)) throw new Error(`traffic file does not exist: ${path}`);
  const stage = STAGE[event];
  const stamp = (options.now ?? (() => new Date()))().toISOString();
  const rate = event === 'gate-passed' ? TRAFFIC_PER_CYCLE.half
    : event === 'npm-published' || event === 'verify-complete' ? TRAFFIC_PER_CYCLE.full : undefined;
  const release = () => {
    const unlock = acquireTrafficLock(path, options.lockTimeoutMs);
    try {
      // r1 delta ②: the phase is written under the same traffic lock that decided this run is current — two runs cannot cross.
      const decided = decide();
      return { ...decided, worldPhase: writeReleaseWorldPhase(event, releasePhaseRef({ version, runId, startedAt: context.startedAt }),
        decided.applied ? decided.idempotent ? 'replay' : 'applied' : 'ignored', decided.reason, options.worldPhase, log) };
    } finally { unlock(); }
  };
  const decide = () => {
    {
      const before = readTrafficFile(path);
      const prior = before.releaseLifecycle;
      if ((event === 'npm-published' || event === 'verify-complete') && context.outputs['npm-publish']?.outcome !== 'ok') {
        return { file: before, applied: false, idempotent: false, reason: 'npm-publish-unconfirmed' };
      }
      const sameRun = prior?.runId === runId;
      const newerVersion = !prior?.runId || compareReleaseVersions(version, prior.version) > 0;
      const sameVersionLaterRun = prior?.version === version && isLaterRun(context.startedAt, prior.startedAt);
      const resumedTrafficNode = sameRun && prior.stage === 3
        && (event === 'cut-start' && context.nodeId === 'traffic-cut-start'
          || event === 'gate-passed' && context.nodeId === 'traffic-gate-passed'
          || event === 'npm-published' && context.nodeId === 'traffic-npm-published'
          || event === 'verify-complete' && context.nodeId === 'traffic-verify-complete' && context.outputs['npm-publish']?.outcome === 'ok');
      if (sameRun && prior.stage === 3 && event !== 'failed' && !resumedTrafficNode) {
        return { file: before, applied: false, idempotent: false, reason: 'run-already-failed' };
      }
      if (sameRun && prior.stage >= stage && event !== 'failed' && !resumedTrafficNode) return { file: before, applied: true, idempotent: true };
      if (event === 'failed' && (!sameRun || prior?.stage === 2 || prior?.stage === 3 || !prior?.beforeCut)) {
        return { file: before, applied: false, idempotent: false,
          reason: !sameRun ? prior?.runId ? 'different-run-is-current' : 'before-cut-unmeasured'
            : prior?.stage === 2 ? 'published-keeps-full' : prior?.stage === 3 ? 'already-restored' : 'before-cut-unmeasured' };
      }
      const permitted = event === 'failed' ? sameRun
        : sameRun ? resumedTrafficNode || (stage === 0 ? prior.stage === 0 : stage > prior.stage)
        : newerVersion || (prior?.version === version && sameVersionLaterRun && (prior.stage < 2 || prior.stage === 3 || event === 'verify-complete'));
      if (!permitted) {
        return { file: before, applied: false, idempotent: false, reason: prior?.runId && prior.runId !== runId ? 'different-run-is-current' : 'event-out-of-order' };
      }
      if (event === 'cut-start' && prior && prior.stage < 2 && !prior.beforeCut) {
        return { file: before, applied: false, idempotent: false, reason: 'before-cut-unmeasured' };
      }
      const beforeCut = event === 'cut-start' ? {
        ...(prior?.stage !== undefined && prior.stage < 2 && prior.beforeCut
          ? prior.beforeCut
          : { ...(before.global === undefined ? {} : { global: before.global }),
            perCycle: Object.fromEntries(SEATS.map((seat) => [seat, before.seats[seat]?.perCycle])) }),
      } : prior?.beforeCut;
      const releaseLifecycle = { runId, version, stage, event, ...(context.startedAt ? { startedAt: context.startedAt } : {}),
        updatedAt: stamp, ...(beforeCut ? { beforeCut } : {}) };
      const after: TrafficFile = {
        ...before,
        ...(event === 'cut-start' ? { global: 'gate' }
          : event === 'gate-passed' ? { global: 'yellow' }
          : event === 'npm-published' || event === 'verify-complete' ? { global: 'green' }
          : beforeCut?.global === undefined ? {} : { global: beforeCut.global }),
        seats: Object.fromEntries(Object.entries(before.seats).map(([seat, value]) => [
          seat, SEATS.includes(seat as typeof SEATS[number])
            ? { ...value, ...(event === 'failed' ? { perCycle: beforeCut?.perCycle[seat] } : rate === undefined ? {} : { perCycle: rate }) }
            : value,
        ])),
        releaseLifecycle,
      };
      if (event === 'failed' && beforeCut?.global === undefined) delete after.global;
      if (event === 'failed') for (const seat of SEATS) if (beforeCut?.perCycle[seat] === undefined) delete after.seats[seat]?.perCycle;
      atomicWriteTrafficFile(path, after);
      return { file: after, applied: true, idempotent: false };
    }
  };
  const result = release();
  const reason = result.applied && result.idempotent ? 'already-applied' : result.reason;
  log(result.idempotent ? 'already-applied' : result.applied ? 'applied' : 'ignored', {
    runId, version, event, stage, reason, ...(rate === undefined ? {} : { perCycle: rate }),
    ...(event === 'cut-start' ? { global: 'gate' } : event === 'gate-passed' ? { global: 'yellow' }
      : event === 'npm-published' || event === 'verify-complete' ? { global: 'green' } : {}),
  });
  const worldPhase = result.worldPhase;
  return { applied: result.applied, stage: result.file.releaseLifecycle?.stage ?? 0, ...(reason ? { reason } : {}), ...(worldPhase ? { worldPhase } : {}) };
}

const RELEASE_PHASE_WRITER = 'graph:release-loop';

/**
 * WORLD-PHASE-PRODUCER-MISSING PR2 (0.4.16 P0): the release window is a world.phase fact, not only a traffic file — graph:rail
 * reads world.phase and must stay closed from the cut to the end of verify, then open again.
 * 세 얼굴: 관측 = `eln fed phase show` (writer graph:release-loop · ref = <version>@<runId>@<startedAt>) / 판단 근거 = world-phase.yaml
 * `release_events` (event → phase · `default` = default_phase) / 수복과 인계 = `failed` returns to default_phase even when the
 * traffic file keeps full traffic after publish; a window phase left behind names its writer and time in the rail refusal ·
 * who may move the window = run order (r8 · writeReleaseWorldPhase).
 * Fail-open: a ledger fault never changes the traffic result (one log line). Returns the phase written, if any.
 */
type ReleasePhaseMode = 'applied' | 'replay' | 'ignored' | 'unverified';

/** r8: one release run as the world.phase ledger names it — `<version>@<runId>@<startedAt>` (the run's start time, absent on a
 *  context without one) · a bare `<version>` row was written before refs carried the run. */
interface ReleasePhaseRun { readonly id: string; readonly version: string; readonly runId?: string; readonly startedAt?: string }

function releasePhaseRef(run: { version: string; runId: string; startedAt?: string }): string {
  return run.startedAt ? `${run.version}@${run.runId}@${run.startedAt}` : `${run.version}@${run.runId}`;
}

function parseReleasePhaseRef(ref: string | undefined): ReleasePhaseRun | undefined {
  if (!ref) return undefined;
  const [version, runId, startedAt] = ref.split('@');
  if (!version) return undefined;
  return { id: runId ? `${version}@${runId}` : version, version, ...(runId ? { runId } : {}), ...(startedAt ? { startedAt } : {}) };
}

/** r8 run order — the monotonic key every run carries in its ref: release version first, then the run's start time (a same-version
 *  retry starts later). `same` = this run (a bare-version row counts as every run of that version) · `unordered` = two different
 *  runs nothing orders (same version, a start time missing). */
type ReleaseRunOrder = 'same' | 'newer' | 'older' | 'unordered';
const RELEASE_VERSION_KEY = /^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/;

function releaseRunOrder(run: ReleasePhaseRun, other: ReleasePhaseRun): ReleaseRunOrder {
  if (run.id === other.id || ((!run.runId || !other.runId) && run.version === other.version)) return 'same';
  if (RELEASE_VERSION_KEY.test(run.version) && RELEASE_VERSION_KEY.test(other.version)) {
    const byVersion = compareReleaseVersions(run.version, other.version);
    if (byVersion) return byVersion > 0 ? 'newer' : 'older';
  }
  if (run.startedAt && other.startedAt && run.startedAt !== other.startedAt) return run.startedAt > other.startedAt ? 'newer' : 'older';
  return 'unordered';
}

/** r8–r9: the window owner = the newest release run that closed rail and has not yet ended its own window — folded over the
 *  ledger's release rows: a closing row takes the window unless its run is older than the live owner (a newer run supersedes an
 *  older live window) · an opening row by the owner (or a newer run) ends the window: no owner, so the next close of any run —
 *  an older-version hotfix too — takes it (r9 review: an ended newer window must not stay owner forever). Run order is compared
 *  only against the live owner. */
function releaseWindowOwner(rows: ReturnType<typeof readWorldPhaseRows>, policy: WorldPhasePolicy): ReleasePhaseRun | undefined {
  let owner: ReleasePhaseRun | undefined;
  for (const row of rows) {
    if (row.writer !== RELEASE_PHASE_WRITER) continue;
    const run = parseReleasePhaseRef(row.ref);
    if (!run) continue;
    const order = owner ? releaseRunOrder(run, owner) : 'none';
    if (!policy.phases[row.phase].rail) { if (order !== 'older') owner = run; }
    else if (order === 'same' || order === 'newer') owner = undefined;
  }
  return owner;
}

/** Traffic ignored the event because it did not happen (publish not confirmed · the run already failed): no phase. Any other ignored
 *  event (another run is current in traffic · out of order · unmeasured) still happened — the release graph goes on after a
 *  warning-only traffic node — so the run order decides it (r9: an older-version hotfix cut after the newer run ended closes rail). */
const TRAFFIC_EVENT_NOT_HAPPENED = new Set(['npm-publish-unconfirmed', 'run-already-failed']);

/** r1 delta ③: traffic could not be decided (unset · unreadable · lock timeout) — write the event's own phase by the run order
 *  (r8), and say why in the log. Fail-open like every phase write. Exported for the node's «traffic file unset» path. */
export function recordReleaseWorldPhaseUnverified(event: ReleaseTrafficEvent, run: { version: string; runId: string; startedAt?: string },
  target: TrafficTransitionOptions['worldPhase'], why: string,
  log: (event: string, fields: Record<string, unknown>) => void = (name, fields) => debug.log('release-loop.traffic', name, fields)): string | undefined {
  const phase = writeReleaseWorldPhase(event, releasePhaseRef(run), 'unverified', undefined, target, log);
  if (phase) log('world-phase-traffic-unverified', { event, version: run.version, runId: run.runId, phase, why });
  return phase;
}

/**
 * r8–r9 (review r5–r7: blocking one crossing let the engine find the mirror one) — who may move the window is decided by run order
 * against the live owner, not by the last row or by whether traffic confirmed the event:
 *   close (cut · publish) — the live owner or a newer run writes (a newer run takes the window even unverified) · an older run than
 *     the live owner writes nothing · an unordered run writes only over an open rail · no live owner (no fact = unknown, only OP
 *     rows, or the owner ended its window) writes and takes the window.
 *   open (verify · failed → default) — only the owner run writes, and that ends its window · a run traffic confirmed as current may
 *     also open when no run owns the window or it is newer than the owner (its own cut wrote no row) · never an older or unordered run.
 * Invariant: while a newer run's cut is in progress no event of an older run opens rail — verified or not.
 */
function writeReleaseWorldPhase(event: ReleaseTrafficEvent, ref: string, mode: ReleasePhaseMode, reason: string | undefined,
  target: TrafficTransitionOptions['worldPhase'], log: (event: string, fields: Record<string, unknown>) => void): string | undefined {
  if (!target) return undefined;
  if (mode === 'ignored' && reason !== undefined && TRAFFIC_EVENT_NOT_HAPPENED.has(reason)) return undefined;
  try {
    const policyPath = target.policyPath ?? defaultWorldPhasePolicyPath();
    const phase = releaseEventWorldPhase(event, policyPath);
    if (!phase) return undefined;
    const ledger = { ...(target.root ? { root: target.root } : {}), ...(target.path ? { path: target.path } : {}) };
    const policy = loadWorldPhasePolicy(policyPath);
    const rows = readWorldPhaseRows(ledger);
    const last = rows.at(-1);
    const run = parseReleasePhaseRef(ref);
    if (!run) return undefined;
    const lastRun = last?.writer === RELEASE_PHASE_WRITER ? parseReleasePhaseRef(last.ref) : undefined;
    // Same phase from the same release run: nothing to add. Same phase from another writer / run is written — the row records which
    // run now owns the window.
    const ownLast = lastRun !== undefined && releaseRunOrder(run, lastRun) === 'same';
    if (ownLast && last?.phase === phase) return undefined;
    const owner = releaseWindowOwner(rows, policy);
    const order = owner ? releaseRunOrder(run, owner) : 'none';
    const closes = !policy.phases[phase].rail;
    const lastCloses = last !== undefined && !policy.phases[last.phase].rail;
    if (closes && (order === 'older' || (order === 'unordered' && lastCloses))) {
      log('world-phase-close-kept', { event, ref, phase, mode, order, owner: owner?.id ?? 'none', current: last?.phase ?? 'unknown' });
      return undefined;
    }
    const trafficCurrent = mode === 'applied' || mode === 'replay'
      || (mode === 'ignored' && reason !== 'different-run-is-current' && reason !== 'event-out-of-order');
    if (!closes && order !== 'same' && !(trafficCurrent && (order === 'none' || order === 'newer'))) {
      log('world-phase-open-refused', { event, ref, phase, mode, order, owner: owner?.id ?? 'none', current: last?.phase ?? 'unknown' });
      return undefined;
    }
    // r1: a replayed event of this run (traffic «already-applied» on --resume / retry) never moves its phase back — verify done
    // (default) then a replayed cut-start or npm-published would close rail again. A real transition (resume after a restore) writes.
    // Only a replay the traffic file confirmed («already-applied») keeps the run order. Unverified (traffic could not decide) may be a
    // resumed / retried cut as well as a replay — it writes its event's phase: a cut fails closed (r4 delta: a resumed cut-start
    // with unreadable traffic must close rail), a verify / failed still reopens it.
    if (mode === 'replay' && ownLast && last && releasePhaseRank(last.phase, policyPath) > releasePhaseRank(phase, policyPath)) {
      log('world-phase-replay-kept', { event, ref, phase: last.phase, replayed: phase });
      return undefined;
    }
    const written = recordWorldPhaseFact({ phase, source: RELEASE_PHASE_WRITER, ref, ...ledger });
    if (!written.ok) { log('world-phase-write-failed', { event, ref, phase, path: written.path }); return undefined; }
    log('world-phase-written', { event, ref, phase, from: last?.phase ?? 'unknown', order, owner: owner?.id ?? 'none' });
    return phase;
  } catch (error) {
    log('world-phase-write-failed', { event, ref, error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

export function trafficOptionsFromConfig(env: NodeJS.ProcessEnv = process.env, rawConfig: ReleaseLoopConfig = {}): TrafficTransitionOptions {
  const config = rawConfig as ReleaseTrafficConfig;
  const envTrafficFile = env.ELANOUS_RELEASE_TRAFFIC_FILE?.trim();
  const configTrafficFile = typeof config.trafficFile === 'string' ? config.trafficFile.trim() : undefined;
  const trafficFile = envTrafficFile || configTrafficFile;
  // HOST-PATH-LITERALS-TO-CFG: config may hold `${hq.root}/seat-state/OP/traffic.json` (or a restored other-host literal).
  return trafficFile ? { trafficFile: resolvePortablePathLive(trafficFile, env) } : {};
}

/** WORLD-PHASE-PRODUCER-MISSING PR2: where the live release graph's traffic events write their window phase — this universe's
 *  ledger (ELANOUS_STATE_DIR when set) · ELANOUS_RELEASE_WORLD_PHASE=0 turns the write off (undefined = no write). */
export function releaseWorldPhaseTarget(env: NodeJS.ProcessEnv = process.env): TrafficTransitionOptions['worldPhase'] {
  if (env.ELANOUS_RELEASE_WORLD_PHASE?.trim() === '0') return undefined;
  const stateDir = env.ELANOUS_STATE_DIR?.trim();
  return stateDir ? { root: stateDir } : {};
}
