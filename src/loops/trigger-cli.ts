/**
 * `eln loop trigger …` — the operator surface of the graph trigger registry (src/loops/trigger-registry.ts).
 *
 *   register <graph.yaml…> [--update]   declare → registry row (single registration; conflicting re-register refused)
 *   list / fires [id]                    registry rows (stage · shadow count · last run) and per-window fires
 *   tick [--only id]                     one pass: fire due windows · goal checks · retries · cards · cutover
 *   install [--yes]                      one crontab entry for `loop trigger tick` through the schedule CRUD
 *   promote <id> [--reason …]            shadow → live now: legacy marker/schedule off first, then live
 *   rollback|demote <id> [--yes]         live → shadow, legacy path re-enabled first
 *   retry <id> --window <iso>            re-arm an exception window
 */
import type { Command } from 'commander';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { availableParallelism, cpus, loadavg } from 'node:os';
import { writeStdoutJson } from '../cli/stdout-json.js';
import { seatStateRoot } from './seat-state-root.js';
import { effectiveInstanceRoot } from '../instance/resolve.js';
import { appendLoopLog } from './loop-log.js';
import { beatSafe } from '../kit/heartbeat/index.js';
import { defaultConditionProbes, type ConditionProbes } from './trigger-conditions.js';
import { liveOutcomeProbes } from './outcome-alarms.js';
import { enterMailDoor } from '../kit/mail-door/index.js';
import { clockTooFast } from './trigger-lateness.js';
import { loadTriggerHealthPolicy } from './trigger-memo.js';
import { triggerCadenceMs, changeTrigger, listDueRetryWait, listFires, listOutcomes, listTriggers, openTriggerRegistry, promoteTrigger, readTriggerDecl, registerTrigger, retireTrigger, reviveTrigger, retryWindow, rollbackTrigger, detectorOwnerRefusal,
  conditionAnswers, memoCaps, shippedTriggerFiles, refillable, tickTriggers, triggerDeclSha, triggerRegistryPolicyPath, triggerSourceIdentity, type TriggerLauncher, type TriggerRow, type TriggerTickDeps } from './trigger-registry.js';
import { classifyReserve, loadRunTimeoutPolicy, pinnedGraphPath, triggerGroupSummary, pinRoot, stopActiveGraphNode, stopLaunch } from './trigger-launch.js';
import { lastTriggerTickBeat, loadTriggerPulsePolicy, tickIsStale } from './trigger-pulse.js';
import { triggerTickSchedule } from './schedule-due.js';
import { memoSkipCounts } from './trigger-ledger-read.js';
import { incident } from './trigger-accountability.js';
import { appendTriggerEvent, triggerEventLedgerPath } from './trigger-events.js';
import { installPrefixOf } from '../version/stale-install.js';
import { debug } from '../debug/log.js';
import { acquireLockAsync } from '../storage/file-lock.js';
import { stepBudget, type StepBudget } from './step-budget.js';
import { currentTriggerRoot } from './trigger-install-paths.js';
import { scheduledGraphPath, scheduledRunsRoot } from './scheduled-runs-root.js';
import { spawnSync } from 'node:child_process';
import type { Database } from 'bun:sqlite';
import { psProcessStartMs, START_TOLERANCE_MS } from '../process/ps-start.js';
import { acquireTickLock, pruneTriggerLedger, registryJournalMode, tickGuardPolicy, type TickLockProcess, type TickLockResult } from './trigger-tick-guard.js';
import { readTriggerHeaderYaml } from './trigger-declaration.js';
import { tickLoadPolicy } from './tick-load.js';
import { spawnTick, tickProbe, stopTick } from './tick-process.js';
import { readIsolation, recordChild, rowIsolatePolicy } from './trigger-row-isolate.js';
import { dropRetry } from './trigger-retry-aside.js';
import type { RowIsolateDeps } from './trigger-registry.js';
import type { CronPortBundle } from './cron-port.js';

export const TRIGGER_DECLARATION_DRIFT_LOG = 'trigger-declaration-drift';
/** RAIL-TRIGGER-REGISTER-AUTOPSY-SUB ③: the install pass's counts — `{stateRoot}/loops/<this>` (the rail done-mark attaches it). */
export const TRIGGER_REGISTER_SUMMARY = 'trigger-register-last.json';
/** tmp → rename in the same directory (a reader sees the old or the new file, never a half-written one) · throws on failure. */
function writeJsonAtomic(path: string, body: unknown): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o755 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(body)}\n`);
  renameSync(tmp, path);
}
/** Marker on the one crontab line that drives every registered trigger. */
export const TRIGGER_TICK_LOOP_ID = 'graph-trigger-tick';
export const TRIGGER_TICK_MARKER = `elanous-loop=${TRIGGER_TICK_LOOP_ID}`;
/** Source: condition triggers (retro «by :15», idle ≥ 10 min) need a few-minute evaluation grain; every 2 min keeps
 *  edge latency ≤ 2 min with one short bun start per tick and no resident daemon (대표 11-25 condition triggers). */
export const TRIGGER_TICK_CRON = `*/${triggerTickSchedule.periodMin} * * * *`;

type InstallNowFields = Record<string, string | number | boolean>;

const INSTALL_NOW_MESSAGE = /(?:\binstall\s+now\b|\bnow\s+install\b|지금\s*설치)/iu;

/** Convert an authenticated chat/Telegram install-now message into the rail event consumed by landing. */
export function prepareInstallNowEvent(root: string, topic: string, fields: InstallNowFields): { topic: string; fields: InstallNowFields } | null {
  const text = [fields.message, fields.text, fields.why].find(value => typeof value === 'string') as string | undefined;
  if (!text || !INSTALL_NOW_MESSAGE.test(text)) return { topic, fields };
  const source = String(fields.source ?? fields.channel ?? '').toLowerCase();
  const actor = String(fields.actor ?? '').toUpperCase();
  const verified = fields.verified === true || fields.ceo_verified === true || fields.identity_verified === true;
  const isCeo = actor === 'CEO' && verified && (source === 'chat' || source === 'telegram');
  if (topic === 'rail.now' && !isCeo) throw new Error('rail.now refused: install-now message is not a verified CEO chat or Telegram message');
  if (!isCeo) return { topic, fields };
  const { verifiedGreenMain } = require('./rail-landing.js') as typeof import('./rail-landing.js');
  const expectedSha = verifiedGreenMain(root);
  if (!expectedSha) return null;
  return {
    topic: 'rail.now',
    fields: { ...fields, actor: 'CEO', ceo_verified: true, source, why: 'install now', expected_sha: expectedSha },
  };
}

async function output(value: unknown, json: boolean): Promise<void> {
  if (json) await writeStdoutJson(JSON.stringify(value) + '\n');
  else console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));
}

function handle(action: () => Promise<void> | void): Promise<void> {
  return Promise.resolve().then(action).catch(error => {
    console.error(`loop trigger: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}

/** OPS-WORK register door: a graph with an `ops:` header that lints red (owner not a liaison actor · arg without supervisor …) is
 *  refused like an owner-less detector. Null = it may register (or the liaison map does not load — fail-open, the header still parsed). */
export function opsHeaderRefusal(path: string, file: string): string | null {
  const kit = require('../kit/ops-work/index.js') as typeof import('../kit/ops-work/index.js');
  const { readGraphFile } = require('../graph-v2/graph-document.js') as typeof import('../graph-v2/graph-document.js');
  const doc = readGraphFile(path) as Record<string, unknown>;
  if (!doc || doc.ops === undefined) return null;
  const actors = kit.liaisonActorKinds();
  if (!actors) return null;
  const red = kit.lintOpsHeader(file, doc, actors, kit.loadOpsWorkPolicy(), new Date().toISOString().slice(0, 10)).filter(f => f.level === 'red');
  return red.length ? `ops header: ${red.map(f => f.message).join(' · ')}` : null;
}

/** `list --owner <A>`: registered rows whose ops owner (else ARG supervisor · else owner seat) is A ⊕ declared ops graphs of A
 *  that are not registered yet (stage «declared» — the ledger row exists only after `register`). */
export function opsWorkListing(rows: readonly TriggerRow[], root: string, owner: string): Array<Record<string, unknown>> {
  const kit = require('../kit/ops-work/index.js') as typeof import('../kit/ops-work/index.js');
  const me = owner.trim().toUpperCase();
  const ownerOf = (r: TriggerRow) => (r.ops?.owner ?? r.supervisor?.toUpperCase() ?? r.owner.toUpperCase());
  const registered = rows.filter(r => ownerOf(r) === me).map(r => ({ graphId: r.graphId, stage: r.stage, trigger: r.cron ?? 'condition',
    purpose: r.ops?.purpose ?? null, replaces: r.ops?.replaces ?? [], expires: r.ops?.expires ?? null, supervisor: r.ops?.supervisor ?? null, lastStatus: r.lastStatus }));
  const ids = new Set(rows.map(r => r.graphId));
  const declared = kit.listOpsWork(root, [join(seatStateRoot(), 'OPS', 'triggers')]).filter(e => e.header.owner === me && !ids.has(e.graphId))
    .map(e => ({ graphId: e.graphId, stage: 'declared', trigger: null, purpose: e.header.purpose, replaces: e.header.replaces, expires: e.header.expires ?? null,
      supervisor: e.header.supervisor ?? null, file: e.file }));
  return [...registered, ...declared];
}

/**
 * KPI-OWNERS register door: where a declaration's owner agent lives — graphs/loop-agents beside the declaration (repo ·
 * install · plugin package), else this package's own graphs/loop-agents. HOST-SCHEDULE-APPLY: the ops folder
 * {seatState}/OPS/triggers (every moved crontab line) has no loop-agents beside it; its owner (loop:guardian) is the package's.
 */
export function ownerAgentsDir(root: string, file: string): string {
  const beside = join(dirname(resolve(root, file)), '..', 'loop-agents');
  return existsSync(beside) ? beside : join(root, 'graphs', 'loop-agents');
}

export { seatStateRoot };

function quote(value: string): string {
  if (/[\r\n%\0]/.test(value)) throw new Error('invalid cron command path');
  return /^[\w./@+-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/** The single crontab line; `--config-dir` is carried so a test universe tick stays in its universe.
 *  No shell-opened log (JUD #117698): the tick appends its own result to loop-logs through the guarded open. */
export function triggerTickCommand(root: string, stateRoot: string, bun = process.execPath, configDir?: string): string {
  const seatState = process.env.ELANOUS_SEAT_STATE ? `ELANOUS_SEAT_STATE=${quote(process.env.ELANOUS_SEAT_STATE)} ` : '';
  // HOST-SCHEDULE-INTERNAL: the crontab line is the safety net — it ticks only when the daemon's beat went quiet.
  const ifStale = loadTriggerPulsePolicy().crontabIfStaleSec;
  return `cd ${quote(currentTriggerRoot(root))} && ${seatState}${quote(bun)} bin/elanous.mjs${configDir ? ` --config-dir ${quote(configDir)}` : ''} loop trigger tick --state-root ${quote(stateRoot)} --if-stale ${ifStale} --json >/dev/null 2>&1 # ${TRIGGER_TICK_MARKER}`;
}

export interface TriggerCliDeps {
  railInstallLag?: TriggerTickDeps['railInstallLag'];
  runLiveness?: TriggerTickDeps['runLiveness'];
  feedTransport?: import('./feed-watch.providers.js').FeedTransport;
  root?: string;
  stateRoot?: string;
  configDir?: string;
  scheduleManage?: (args: Record<string, unknown>) => Promise<unknown>;
  runGraph?: TriggerTickDeps['runGraph'];
  postCard?: TriggerTickDeps['postCard'];
  now?: () => Date;
  /** Offline devices for the scheduled product storyboard. */
  productStoryboardDevices?: import('./scheduled-product-storyboard.js').ProductStoryboardDevices;
  probes?: ConditionProbes;
  /** Test seam for `loops.trigger.cutoverAfter`; default reads the user config (fail-soft). */
  cutoverAfterOverride?: () => number | undefined;
  /** Seam: the loop-tabs reconcile after register/promote/rollback. Default = reconcileLoopTabs, skipped under `bun test` (NODE_ENV=test). */
  reconcileTabs?: (root: string, stateRoot: string) => Promise<void>;
  /** OP-ORGAN-TAB-HQ-ONLY seam: is this host the active HQ (default = organHqHere · the world ledger). */
  hqHere?: boolean;
  /** Seam: the `els` child of `loop trigger tabs` (ls · tab close · new). Default = spawnElanousSync(['side', …]). */
  els?: LoopTabsEls;
  /** OUTCOME-DONE-ALARMS seam. Default = the live probes (land ledger · release schedules · BULLETIN-NOW.md), skipped under `bun test`. */
  outcomes?: TriggerTickDeps['outcomes'];
  /** HOST-SCHEDULE-INTERNAL seam: the HQ lease gate (null = none). Default = liveHqTickGate, skipped under `bun test`. */
  hqGate?: TriggerTickDeps['hqGate'] | null;
  /** TRIGGER-TICK-NONBLOCKING seam: the detached launcher (null = await runGraph in the tick). Default = liveLauncher unless a
   *  `runGraph` is injected (unit sims keep their in-process runner). */
  launcher?: TriggerLauncher | null;
  /** TRIGGER-TICK-LOCK-SPIRAL seam: process facts for the full-pass tick lock. Default = ps start time ⊕ command ⊕ SIGTERM. */
  tickLockProcess?: TickLockProcess;
  /** TRIGGER-ROW-ISOLATE seam (null = off · unit sims keep every row in-process). Default = liveRowIsolate outside `bun test`. */
  isolate?: RowIsolateDeps | null;
}

/** TRIGGER-ROW-ISOLATE: the live process boundary — detached `eln loop trigger tick --only <id>` from the pinned install,
 *  exact-PID liveness and process-group stop (the same probes the launch ledger uses). Off under `bun test`. */
export function liveRowIsolate(root: string, stateRoot: string): RowIsolateDeps | undefined {
  if (process.env.NODE_ENV === 'test') return undefined;
  const pinned = pinRoot(currentTriggerRoot(root)) ?? root;
  return {
    policy: rowIsolatePolicy(),
    launch: graphId => spawnTick(pinned, stateRoot, ['tick', '--only', graphId, '--json']),
    alive: tickProbe(),
    stop: stopTick,
  };
}

/** TRIGGER-TICK-LOCK-SPIRAL: live process facts for the tick lock (exact PID: start time and command re-read from ps). */
export function liveTickLockProcess(): TickLockProcess {
  return {
    startMs: pid => psProcessStartMs(pid),
    command: pid => {
      const r = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 5_000 });
      return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
    },
    // 12-08 measured: a tick blocked inside SQLite's busy loop never runs its SIGTERM handler — TERM, wait, then KILL the same
    // verified process (start time unchanged), never a pattern.
    kill: (pid, expectedStartMs) => {
      const same = () => { const now = psProcessStartMs(pid); return now !== null && Math.abs(now - expectedStartMs) <= START_TOLERANCE_MS; };
      if (!same()) throw new Error(`pid ${pid} is no longer the recorded tick (start time changed or gone)`);
      process.kill(pid, 'SIGTERM');
      const until = Date.now() + tickGuardPolicy().stopGraceSec * 1000; // trigger-registry.yaml tick_guard.stop_grace_sec
      while (Date.now() < until) {
        if (!same()) return;
        Bun.sleepSync(200);
      }
      if (same()) process.kill(pid, 'SIGKILL');
    },
    toleranceMs: START_TOLERANCE_MS,
  };
}

function selfStartIso(proc: TickLockProcess): string | null {
  try { const ms = proc.startMs(process.pid); return ms === null ? null : new Date(ms).toISOString(); } catch { return null; }
}

/**
 * TRIGGER-TICK-NONBLOCKING: the live launcher — the package root pinned ONCE for this tick (realpath: an install's `current`
 * → versions/<sha>), detached `eln loop trigger run-launch <runId>` children from that pinned bin, exact-PID liveness and stop.
 */
export function liveLauncher(root: string, stateRoot: string, groupDeps?: import('./tick-own-group.js').OwnGroupDeps): TriggerLauncher {
  const pinned = pinRoot(currentTriggerRoot(root));
  const runs = scheduledRunsRoot(stateRoot, pinned);
  // Only ticks collecting a previously launched process need the process probe.
  const processProbe = () => require('../harness/harness-stop.js') as typeof import('../harness/harness-stop.js');
  return {
    root: pinned,
    ...(pinned && runs && runs !== pinned ? { graphPath: (file: string) => scheduledGraphPath(pinned, runs, file) } : {}),
    timeouts: loadRunTimeoutPolicy(pinned && pinned !== root && installPrefixOf(pinned) ? triggerRegistryPolicyPath(pinned) : undefined),
    start: async launch => {
      // The resident runner is the installed build's own, so a run that goes to the previous build never uses it.
      const from = runs && !(pinned && launch.graphPath.startsWith(`${pinned}/`)) ? runs : pinned;
      try {
        const { offerTick } = require('./resident-tick.js') as typeof import('./resident-tick.js');
        const warm = from && from === pinned && offerTick(pinned, stateRoot, launch);
        if (warm) return warm;
      } catch (error) { console.warn('resident tick handoff unavailable', error); }
      return spawnTick(from ?? root, stateRoot, ['run-launch', launch.runId],
        tickLoadPolicy(undefined, { stateRoot }).stages.get(launch.graphId)?.ownCpuGroup ? launch.graphId : undefined, groupDeps);
    },
    // TRIGGER-LAUNCH-CAP: this host's load1 ⊕ cores for the per-tick shed (run_concurrency.per_tick.shed)
    load: () => ({ load1: loadavg()[0] ?? null, ncpu: availableParallelism?.() ?? cpus().length }),
    alive: tickProbe(),
    stop: (pid, startedAt, ctx) => {
      const { psProcessStartMs, START_TOLERANCE_MS } = processProbe();
      if (process.platform === 'win32') return stopTick(pid, startedAt);
      const result = stopLaunch(pid, startedAt, psProcessStartMs, START_TOLERANCE_MS, undefined, ctx ? { stateRoot, ...ctx } : undefined);
      return ctx?.timedOut ? result + ' · ' + stopTick(pid, startedAt) : result;
    },
    stopActiveNode: (graphId, runId) => {
      const { psProcessStartMs, START_TOLERANCE_MS } = processProbe();
      const res = stopActiveGraphNode(stateRoot, graphId, runId, psProcessStartMs, START_TOLERANCE_MS);
      return res.signaled ? res.detail : null;
    },
    ledgerStatus: (graphId, runId) => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { readGraphRun } = require('../graph-runner/runner.js') as typeof import('../graph-runner/runner.js');
        return readGraphRun(graphId, runId, stateRoot).status;
      } catch { return null; }
    },
  };
}

/** OUTCOME-DONE-ALARMS: the live outcome probes for land-graph · release-rocket · op-bulletin. */
export function liveOutcomes(stateRoot: string, seatState: string): NonNullable<TriggerTickDeps['outcomes']> {
  return liveOutcomeProbes({ stateRoot, seatState, releases: () => {
    const { listSchedules } = require('../release-loop/release-schedule.js') as typeof import('../release-loop/release-schedule.js');
    const { releasedVersion } = require('../release-loop/feature-store.js') as typeof import('../release-loop/feature-store.js');
    return { released: releasedVersion(), schedules: listSchedules() };
  } });
}

/** `loops.trigger.cutoverAfter` from the user config; unreadable or unset → undefined (declarations decide). */
export function configCutoverAfter(): number | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const m = require('../user-config.js') as typeof import('../user-config.js');
    const v = (m.getUserConfig() as { loops?: { trigger?: { cutoverAfter?: unknown } } }).loops?.trigger?.cutoverAfter;
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;
  } catch { return undefined; }
}

async function scheduleManage(deps: TriggerCliDeps, args: Record<string, unknown>): Promise<unknown> {
  if (deps.scheduleManage) return deps.scheduleManage(args);
  const { dispatchScheduleManage } = await import('../domains/schedule-manage-tool.js');
  return dispatchScheduleManage(args);
}

/** Report declarations missing from the registry without changing it or stopping the tick. */
export function triggerRegistrationAnomalies(root: string, rows: readonly Pick<TriggerRow, 'graphId' | 'declSha'>[]): Array<{ file: string; graphId?: string; error?: string }> {
  const registered = new Map(rows.map(row => [row.graphId, row.declSha]));
  let files: string[];
  try { files = shippedTriggerFiles(root); }
  catch (error) { return [{ file: 'graphs/triggers', error: error instanceof Error ? error.message : String(error) }]; }
  return files.flatMap<{ file: string; graphId?: string; error?: string }>(file => {
    try {
      const decl = readTriggerDecl(file, root, readTriggerHeaderYaml(resolve(root, file)));
      const unowned = detectorOwnerRefusal(decl, ownerAgentsDir(root, file));
      if (unowned) return [{ file, graphId: decl.graphId, error: unowned }];
      if (!registered.has(decl.graphId)) return [{ file, graphId: decl.graphId }];
      return registered.get(decl.graphId) === triggerDeclSha(decl) ? [] : [{ file, graphId: decl.graphId, error: 'registered declaration differs from source' }];
    } catch (error) {
      return [{ file, error: error instanceof Error ? error.message : String(error) }];
    }
  });
}

export function tickDeps(deps: TriggerCliDeps, root: string, stateRoot: string): TriggerTickDeps {
  const load = tickLoadPolicy(undefined, { stateRoot });
  let cutoverRead = false;
  let cutoverAfter: number | undefined;
  return {
    tickLimit: load.max,
    tickThink: {
      ceiling: load.ceiling,
      report: row => appendLoopLog(TRIGGER_TICK_LOOP_ID, JSON.stringify(row) + '\n', stateRoot),
    },
    tickStages: load.stages,
    tickShort: load.short,
    watchFacts: (now, registeredAt) => (require('./guardian-facts-watch.js') as typeof import('./guardian-facts-watch.js')).watchFacts(stateRoot, now, registeredAt),
    saturation: load.saturation && { ...load.saturation, subject: TRIGGER_TICK_LOOP_ID },
    council: load.council,
    ...(deps.isolate === null ? {} : { isolate: deps.isolate ?? liveRowIsolate(root, stateRoot) }),
    now: deps.now ?? (() => new Date()),
    ...(deps.railInstallLag ? { railInstallLag: deps.railInstallLag } : {}),
    ...(deps.runLiveness ? { runLiveness: deps.runLiveness } : {}),
    vars: { seatState: seatStateRoot(), stateRoot },
    probes: deps.probes ?? defaultConditionProbes(),
    cutoverAfterOverride: () => {
      if (!cutoverRead) { cutoverAfter = (deps.cutoverAfterOverride ?? configCutoverAfter)(); cutoverRead = true; }
      return cutoverAfter;
    },
    ...((): Pick<TriggerTickDeps, 'outcomes'> => {
      const outcomes = deps.outcomes ?? (process.env.NODE_ENV === 'test' ? undefined : liveOutcomes(stateRoot, seatStateRoot()));
      return outcomes ? { outcomes } : {};
    })(),
    ...((): Pick<TriggerTickDeps, 'hqGate'> => {
      if (deps.hqGate === null) return {};
      if (deps.hqGate) return { hqGate: deps.hqGate };
      return process.env.NODE_ENV === 'test' ? {} : { hqGate: async () => (await import('../hq/tick-gate.js')).liveHqTickGate() };
    })(),
    ...((): Pick<TriggerTickDeps, 'launcher'> => {
      if (deps.launcher === null || (deps.launcher === undefined && deps.runGraph)) return {};
      return { launcher: deps.launcher ?? liveLauncher(root, stateRoot) };
    })(),
    runGraph: deps.runGraph ?? (async (decl, input, runId) => {
      const { runGraph } = await import('../graph-runner/runner.js');
      const state = await runGraph(resolve(root, decl.file), { input, runId, quiet: true, deps: { root: stateRoot, startedBy: 'trigger' } });
      return { status: state.status, runId: state.runId, ...(state.status === 'done' ? {} : { error: state.reason ?? `ended at ${state.path.at(-1) ?? '?'}` }) };
    }),
    postCard: deps.postCard ?? (async (owner, body) => {
      const { openMsgStore } = await import('../msg/msg-store.js');
      const store = openMsgStore(join(stateRoot, 'msg', 'messages.db'));
      try {
        // LAND-TICK-FAIL-REASON-VISIBLE r2 (OP 12-15 05:1x): every graph-trigger card is a request the owner must answer — intent
        // request (an intent-less request is absorbed as info at COS) ⊕ needsAck (an unanswered alarm escalates through the ack net).
        const posted = store.post({ from: 'graph-trigger', to: owner, kind: 'request', intent: 'request', needsAck: true, body } as Parameters<typeof store.post>[0]);
        return `msg#${posted.id}`;
      } finally { store.close(); }
    }),
    ...(deps.postCard ? {} : { answerCards: (cards: readonly string[]): string[] => {
      const { openMsgStore } = require('../msg/msg-store.js') as typeof import('../msg/msg-store.js');
      const store = openMsgStore(join(stateRoot, 'msg', 'messages.db'));
      try {
        return [...new Set(cards)].filter(card => {
          try {
            const id = Number(/^msg#(\d+)$/.exec(card)?.[1]); const letter = id ? store.getMessage(id) : null;
            if (letter?.from !== 'GRAPH-TRIGGER') return false;
            if (store.explicitAck(letter.to, id) !== 'done') store.ackMessage(letter.to, id, 'done');
            return store.explicitAck(letter.to, id) === 'done';
          } catch { return false; } // this one stays due; the others are still closed
        });
      } finally { store.close(); }
    }, fileFailure: (e: Parameters<NonNullable<TriggerTickDeps['fileFailure']>>[0]): void => {
      const { recordFailure } = require('../kit/failure-inbox/index.js') as typeof import('../kit/failure-inbox/index.js');
      recordFailure(`Trigger ${e.graphId} fails every run: ${e.cause.split('\n')[0]}`, { kind: 'loop', ref: `trigger:${e.graphId}`, signature: 'trigger-health',
        by: e.owner, evidence: JSON.stringify({ since: e.firstAt, owner: e.owner, cause: e.cause }) }, stateRoot, Date.now());
    } }),
    scheduleAction: async (action, id) => {
      const result = await scheduleManage(deps, { action, id });
      if (result && typeof result === 'object' && 'error' in result) throw new Error(String((result as { error: unknown }).error));
    },
  };
}

export interface LoopTabsResult {
  open: { ws: string; kind: 'loops' | 'triggers'; count: number; space: string }[];
  close: { tab: string; id: string }[];
  /** LOOP-TABS-RENAME-NOT-REOPEN: list tabs whose count changed are renamed in place (tab id invariant). */
  rename?: { tab: string; kind: 'loops' | 'triggers'; count: number; title: string }[];
  done: string[];
  /** LOOP-AGENT-SPACE: the loop agent view tabs `els loop open` recorded (<stateRoot>/els/loop-view-tabs.json) — reopened when gone. */
  views?: { open: { agent: string; ws: string; title: string }[]; close: { tab: string; agent: string }[] };
}
export type LoopTabsEls = (args: string[]) => { status: number | null; stdout: string; stderr: string };

/** OP-ORGAN-TAB-HQ-ONLY: this host is the active HQ — the HQ the lease ⊕ federation.yaml name (src/hq/declaration.ts · the source
 *  rail and the guardian pulse read) equals this machine's HQ name. Nothing declared or unreadable → false (no organ tab opened). */
export function organHqHere(): boolean {
  try {
    const hq = (require('../hq/declaration.js') as typeof import('../hq/declaration.js')).declaredHqHost();
    return !!hq && hq === (require('../hq/hq.js') as typeof import('../hq/hq.js')).hqLocalHostName();
  } catch { return false; }
}

/**
 * SIDETAB-LOOP-AGENTS-UNDER-SPACE · FU: the loop-tabs reconciler. Reads the registry and the org map, lists els tabs, and keeps
 * ONE «↻ loops (N)» tab per space (it runs `loop trigger loops <space>` — a read-only list, Enter opens one loop's watch in
 * the same tab · 대표 11-26 11:1x). Per-loop «↻ <id>» tabs it opened before and stale list tabs are closed. Children carry this universe's
 * stamp (spawnElanousSync), so a test universe never reaches the production els server. Idempotent.
 */
export async function reconcileLoopTabs(root: string, stateRoot: string, opts: { dryRun?: boolean; els?: LoopTabsEls; policyPath?: string; /** OP-ELAN-VIEW-FU: the organ-view pack (null = no organ views · sims) */ organViewPolicyPath?: string | null; /** OP-ORGAN-TAB-HQ-ONLY: is this host the active HQ (default = the world ledger · organHqHere) */ /** LIST-TABS-REST-UNSEEN: did a key ever reach this program's terminal? */ terminalUsed?: (pid: number) => boolean; budget?: StepBudget; hqHere?: boolean } = {}): Promise<LoopTabsResult> {
  const { spawnElanousSync } = await import('../instance/spawn-elanous.js');
  const { loadOrgMap } = await import('../org/org-map.js');
  const { loadLoopTabsPolicy, loopTabsPolicyPath, loopTabsTarget, loopsBySeat, loopsListTitle, planLoopTabs, triggersListTitle } = await import('../els/loop-agents.js');
  // LOOP-TABS-IN-SUP — the space comes from graphs/policies/loop-tabs.yaml (read before any els change: a bad pack changes nothing).
  const policy = loadLoopTabsPolicy(opts.policyPath ?? loopTabsPolicyPath(root));
  const budget = opts.budget ?? stepBudget(policy.passBudgetMs);
  const db = openTriggerRegistry(stateRoot, root);
  const agents = (() => { try { return listTriggers(db).map((row) => ({ id: row.graphId, owner: row.owner, stage: row.stage, lastStatus: row.lastStatus, lastAt: row.lastAt })); } finally { db.close(); } })();
  const bySeat = loopsBySeat(agents, loadOrgMap().org.duties);
  const bin = join(root, 'bin', 'elanous.mjs');
  const els: LoopTabsEls = opts.els ?? ((args: string[]) => spawnElanousSync(['side', ...args], { bin, stateDir: stateRoot, encoding: 'utf8', timeout: budget.timeout(20_000) }) as { status: number | null; stdout: string; stderr: string });
  // Every change asks the clock first, so a pass out of time starts nothing more; what it left is named for the next one.
  const change = (args: string[]) => (budget.left() <= 0 ? { status: null, stdout: '', stderr: 'left for the next pass (out of time)' } : els(args));
  const why = (r: { stderr: string }): string => r.stderr?.trim() || 'no answer in time';
  const listed = els(['ls']);
  let panes: { tab: string; title: string; workspace: string; address?: string; state?: string }[] = [];
  let workspaces: { id?: string; name?: string }[] = [];
  let rawPanes: { tab?: string; title?: string; workspace?: string; address?: string; command?: string[]; state?: string; reach?: string; cwd?: string; pid?: number; viewerCount?: number; personKeyAt?: number }[] = [];
  try {
    const view = JSON.parse(listed.stdout) as { panes?: typeof rawPanes; workspaces?: { id?: string; name?: string }[] };
    rawPanes = view.panes ?? [];
    panes = rawPanes.filter((one) => one.tab && one.title && one.workspace).map((one) => ({ tab: one.tab!, title: one.title!, workspace: one.workspace!, ...(one.address ? { address: one.address } : {}), ...(one.state ? { state: one.state } : {}) }));
    workspaces = view.workspaces ?? [];
  } catch { throw new Error(`els ls unreadable (is the els server running?): ${listed.stderr?.trim() ?? ''}`); }
  // LOOP-VIEW-NO-GARBAGE (대표 12-04 09:53): the same plan keeps ONE view per agent on THIS install — a duplicate, or a view an
  // older rail left on another install's bin/elanous.mjs, is closed and reopened here (this runs 3 s after every els serve start).
  // LOOP-AGENT-SPACE (대표 11-30 08:2x): the loop agent view tabs come back after a restart — independent of the list tab's pack
  // (a missing SUP space below must not keep COS's view tab closed). Agents whose agent.yaml is gone are skipped, never opened.
  const lv = await import('../loop-agent/v3/loop-view.js');
  const { readAgents } = await import('../kit/supervisor-index/owners.js');
  // OP-ELAN-VIEW-FU (crown 12-09 14:3x «els 재시작 때 OP 탭 자동 복원 · 탭을 열기 전에도 OP 그룹 맨 위에 OP 줄»): the organ views
  // (graphs/policies/organ-view.yaml) are known too, and an `auto_open` organ is declared even before anyone opened it.
  const ov = await import('../loop-agent/v3/organ-view.js');
  let organs: import('../loop-agent/v3/organ-view.js').OrganViewDecl[] = [];
  try { if (opts.organViewPolicyPath !== null) organs = ov.loadOrganViewPolicy(opts.organViewPolicyPath ?? ov.organViewPolicyPath(root)); } catch (error) { process.stderr.write(`loop tabs: organ-view policy refused — ${error instanceof Error ? error.message : String(error)}\n`); }
  const agentDecls = readAgents(root);
  // LEAD-NAMES-CANONICAL (대표 12-21 08:3x): a loop view tab is titled by liaison-map's lead name (TRAIN-MANAGER → LAND · TC → «⭐ TC»)
  const { elsLoopTabTitle, formerTitles } = await import('../loop-agent/organ-id.js');
  const tabTitle = (address: string): string => { try { return elsLoopTabTitle(address); } catch { return address; } };
  const known = new Map(agentDecls.map((a) => [a.id, tabTitle(a.address)]));
  for (const d of organs) known.set(ov.organViewTarget(d), ov.organTabTitle(d));
  // RNR-LEDGER-SYNC-TC-SPACE (대표 12-19 07:5x · 08:3x «중복된 원장은 제거»): where a view goes is DERIVED, never read from the cache —
  // a loop agent = its membership (liaison-map up → that coordinator's space · agent.yaml space only as an exception · src/kit/
  // supervisor-index/owners.ts loopMembership) · an organ = organ-view.yaml space. The cache names only which views are open (12-19:
  // its 12-09 «ws» rows kept dsp · brd · bottleneck-doctor in OP and train-manager · run-doctor · gate-desk in SUP at every rail).
  const { loopMembership } = await import('../kit/supervisor-index/owners.js');
  const memberSpace = new Map(loopMembership(agentDecls, loadOrgMap().org).map((m) => [m.id, m.space]));
  const organSpace = new Map(organs.map((d) => [ov.organViewTarget(d), d.space]));
  const decls = lv.placeLoopViewTabs(lv.readLoopViewTabs(stateRoot), (agent) => organSpace.get(agent) ?? memberSpace.get(agent));
  // OP-ORGAN-TAB-HQ-ONLY (12-09 #44657 defect: every els host opened its own «OP» organ tab showing its empty local state): an
  // auto_open organ tab lives on the active HQ host only — decided from the HQ lease ⊕ federation.yaml (organHqHere · no host name
  // literal). Organ tabs are planned against THIS host's panes (a federated listing also carries the other hosts' panes — a remote
  // one must neither stand in for the HQ's tab nor be closed from here). On a host that is not the HQ, an organ tab nobody recorded
  // with `els loop open` (= the janitor opened it) is closed; a recorded one is kept.
  const hqHere = opts.hqHere ?? organHqHere();
  const localPanes = rawPanes.filter((p) => p.reach === undefined || p.reach === 'local');
  const organTargets = new Set(organs.map((d) => ov.organViewTarget(d)));
  const organDecls = decls.filter((t) => organTargets.has(t.agent));
  if (hqHere) for (const d of organs) if (d.autoOpen && !organDecls.some((t) => t.agent === ov.organViewTarget(d))) organDecls.push({ agent: ov.organViewTarget(d), ws: d.space });
  // RNR-LEDGER-SYNC-TC-SPACE (read failure → zero writes): with liaison-map unreadable — or `actors` absent · {} · [] — the derivation would fall back to each L0
  // seat's space and MOVE every TC child — no loop view is touched then (organ views keep their own organ-view.yaml space).
  const { parse: parseYaml } = await import('yaml');
  const liaisonReadable = (() => { try { const j = parseYaml(readFileSync(join(root, 'graphs', 'policies', 'liaison-map.yaml'), 'utf8')) as { actors?: unknown } | null; const a = j?.actors; return !!a && typeof a === 'object' && !Array.isArray(a) && Object.keys(a).length > 0; } catch { return false; } })();
  if (!liaisonReadable) process.stderr.write('loop tabs: graphs/policies/liaison-map.yaml unreadable or actors missing/empty/not a map — loop view tabs left as they are (membership cannot be derived)\n');
  // HEAL-LOOP-BODY: opt-in loop views appear on HQ without a manual cache write; membership remains derived.
  if (hqHere && liaisonReadable) {
    const auto = parseYaml(readFileSync(opts.policyPath ?? loopTabsPolicyPath(root), 'utf8'))?.tabs?.auto_open ?? [];
    if (!Array.isArray(auto) || auto.some((id: unknown) => typeof id !== 'string' || !known.has(id)))
      throw Error('loop tabs: auto_open must name installed agents');
    for (const agent of auto) if (!decls.some(t => t.agent === agent)) {
      // Only into a space els has: a missing space opens nothing (the list tab's named error covers it).
      const ws = memberSpace.get(agent); if (ws && workspaces.some((w) => w.name === ws || w.id === ws)) decls.push({ agent, ws });
    }
  }
  const loopViews = liaisonReadable ? lv.planLoopViewTabs(decls.filter((t) => !organTargets.has(t.agent)), { panes: rawPanes, workspaces }, known, { currentBin: bin }) : { open: [], close: [] };
  const organViews = lv.planLoopViewTabs(organDecls, { panes: localPanes, workspaces }, known, { currentBin: bin });
  if (!hqHere) {
    for (const d of organs) {
      const target = ov.organViewTarget(d);
      if (!d.autoOpen || organDecls.some((t) => t.agent === target)) continue;
      // An exited pane still occupies a tab, including when the old HQ's view process died before handoff.
      for (const p of localPanes) if (p.tab && lv.loopViewPaneAgent(p.command) === target && !organViews.close.some((c) => c.tab === p.tab)) organViews.close.push({ tab: p.tab, agent: target });
    }
  }
  const views = { open: [...loopViews.open, ...organViews.open], close: [...loopViews.close, ...organViews.close] };
  const organCwd = new Map(organs.map((d) => [ov.organViewTarget(d), d.gitCwd && existsSync(d.gitCwd) ? d.gitCwd : root]));
  const viewDone: string[] = [];
  const left: string[] = [];
  if (!opts.dryRun) {
    // LOOP-TABS-KEEP-LIVE-TABS: one agent at a time, close then open. A close that failed (at load 90 most timed out) opens nothing
    // beside the tab that is still there — on 12-25 that left nine screens twice — and a pass out of time starts no further agent.
    for (const agent of new Set([...views.close, ...views.open].map((v) => v.agent))) {
      if (budget.left() <= 0) { left.push(`view ${agent}`); continue; }
      let closed = true;
      for (const one of views.close.filter((v) => v.agent === agent)) {
        const r = change(['tab', 'close', '--yes', one.tab]);
        closed &&= r.status === 0;
        viewDone.push(`close view ${agent} ${r.status === 0 ? 'ok' : why(r)}`);
      }
      const one = views.open.find((v) => v.agent === agent);
      if (!one) continue;
      if (!closed) { left.push(`view ${agent} (its old tab did not close)`); continue; }
      const r = change(['new', '--ws', one.ws, '--cwd', organCwd.get(one.agent) ?? root, '--title', one.title, '--', process.execPath, bin, 'loop', 'view', one.agent, '--state-root', stateRoot]);
      viewDone.push(`open view ${one.title} in ${one.ws} ${r.status === 0 ? 'ok' : why(r)}`);
    }
    // a kept organ tab still titled the old way («★ OP 엘란(기관)») takes the organ's plain name in place (tab id unchanged)
    // LEAD-NAMES-CANONICAL: a kept loop view tab still titled by its old address takes the lead name in place (tab id unchanged · no close)
    for (const a of agentDecls) {
      const title = known.get(a.id);
      const kept = title ? localPanes.find((p) => p.state !== 'exited' && lv.loopViewPaneAgent(p.command) === a.id && p.tab && p.title && p.title.trim() !== title && (() => { try { return formerTitles(a.address).includes(p.title!.trim()); } catch { return p.title!.trim() === a.address; } })() && !views.close.some((c) => c.tab === p.tab)) : undefined;
      if (kept && title) { const r = change(['rename', 'tab', kept.tab!, title]); viewDone.push(`rename view ${a.id} → ${title} ${r.status === 0 ? 'ok' : why(r)}`); }
    }
    for (const d of organs) {
      const target = ov.organViewTarget(d); const title = ov.organTabTitle(d);
      const kept = localPanes.find((p) => p.state !== 'exited' && lv.loopViewPaneAgent(p.command) === target && p.tab && p.title && p.title.trim() !== title && !views.close.some((c) => c.tab === p.tab));
      if (kept) { const r = change(['rename', 'tab', kept.tab!, title]); viewDone.push(`rename view ${target} → ${title} ${r.status === 0 ? 'ok' : why(r)}`); }
    }
  }
  // The declared space must exist before anything closes — a missing space throws (named) and no tab changes.
  // CEO 12-01 «트리거와 루프는 구분»: «↻ loops (N)» counts the loop agents (agent.yaml) · «⏱ triggers (M)» the live triggers.
  const triggers = [...bySeat.values()].reduce((n, rows) => n + rows.length, 0);
  const { terminalUsed, untouchedOldLists } = await import('./list-tab.js');
  const oldLists = (rows: typeof rawPanes) => untouchedOldLists(rows, root, opts.terminalUsed ?? terminalUsed);
  let renew = oldLists(rawPanes);
  // Asked again just before one is closed: somebody may have come since the listing at the top of this pass.
  if (renew.size && !opts.dryRun) { try { renew = oldLists((JSON.parse(els(['ls']).stdout) as { panes?: typeof rawPanes }).panes ?? []); } catch { renew = new Set(); } }
  const plan = planLoopTabs({ loops: readAgents(root).length, triggers }, panes, loopTabsTarget(policy.space, workspaces), renew);
  const done: string[] = [];
  if (!opts.dryRun) {
    let closed = true;
    for (const one of plan.close) { const r = change(['tab', 'close', '--yes', one.tab]); closed &&= r.status === 0; done.push(`close ${one.id} ${r.status === 0 ? 'ok' : why(r)}`); }
    for (const one of plan.rename ?? []) {
      const r = change(['rename', 'tab', one.tab, one.title]);
      done.push(`rename ${one.kind} (${one.count}) tab ${one.tab} ${r.status === 0 ? 'ok' : why(r)}`);
    }
    for (const one of plan.open) {
      if (!closed) { left.push(`${one.kind} (an old tab did not close)`); continue; }
      const title = one.kind === 'loops' ? loopsListTitle(one.count) : triggersListTitle(one.count);
      const r = change(['new', '--ws', one.ws, '--cwd', root, '--title', title, '--', process.execPath, bin, 'loop', 'trigger', one.kind, one.space, '--state-root', stateRoot]);
      done.push(`open ${one.kind} (${one.count}) in ${one.space} ${r.status === 0 ? 'ok' : why(r)}`);
    }
  }
  return { ...plan, done: [...viewDone, ...done, ...left.map((one) => `left for the next pass: ${one}`)], ...(views.open.length || views.close.length ? { views } : {}) };
}

/** LOOP-TABS-KEEP-LIVE-TABS: the pass runs on its own. Screens to look at must not hold the install that asked (12-25: 12 min of `trigger-register`). */
export async function startLoopTabsPass(root: string, stateRoot: string): Promise<number | undefined> {
  try {
    const { spawnElanous } = await import('../instance/spawn-elanous.js');
    const child = spawnElanous(['loop', 'trigger', 'tabs', '--state-root', stateRoot], { bin: join(root, 'bin', 'elanous.mjs'), stateDir: stateRoot, stdio: 'ignore', detached: true });
    child.on('error', (error) => { debug.log('loops.loop-tabs', 'start-failed', { error: String(error).slice(0, 200) }, { level: 'warn' }); });
    child.unref();
    return child.pid;
  } catch (error) { process.stderr.write(`loop tabs: ${error instanceof Error ? error.message : String(error)}\n`); return undefined; }
}

/** After a registry change: start a reconcile pass, never failing or holding the command. */
async function reconcileLoopTabsQuietly(root: string, stateRoot: string): Promise<void> {
  if (process.env.NODE_ENV === 'test') return;   // unit runs never spawn an els child
  await startLoopTabsPass(root, stateRoot);
}

/** LOOP-LIST-BY-SUPERVISOR: render the SUP supervisor-tree screen from the real trigger registry + repo ownership declarations. */
export async function renderSupervisorLoopsScreen(opts: {
  readonly root: string;
  readonly stateRoot: string;
  readonly expanded: ReadonlySet<string>;
  readonly selected: number;
  readonly width: number;
  readonly height: number;
  readonly colour: boolean;
}): Promise<{ text: string; rows: import('../els/supervisor-list.js').SupervisorListRow[]; selected: number; summary: import('../els/supervisor-list.js').SupervisorTreeSummary }> {
  const { accountability, readAgents } = await import('../kit/supervisor-index/owners.js');
  const { buildSupervisorTree, supervisorListFailure, supervisorListLines } = await import('../els/supervisor-list.js');
  try {
    const db = openTriggerRegistry(opts.stateRoot);
    let agents: import('../els/loop-agents.js').LoopAgent[];
    try {
      const rows = listTriggers(db);
      const outcomes = listOutcomes(db);
      agents = rows.map((row) => {
        const outcome = outcomes.get(row.graphId);
        return {
          id: row.graphId,
          owner: row.owner,
          stage: row.stage,
          lastStatus: row.lastStatus,
          lastAt: row.lastAt,
          ...(row.cron ? { cron: row.cron } : {}),
          ...(row.timeZone ? { timeZone: row.timeZone } : {}),
          ...(outcome ? { outcome: { summary: outcome.summary, bad: outcome.bad } } : {}),
        };
      });
    } finally {
      db.close();
    }
    const { rows, summary } = buildSupervisorTree(agents, readAgents(opts.root), accountability(opts.root), opts.expanded);
    const nextSelected = rows.length ? Math.max(0, Math.min(opts.selected, rows.length - 1)) : 0;
    const capacity = Math.max(1, opts.height - 4);
    const start = Math.max(0, nextSelected - capacity + 1);
    const lines = supervisorListLines(rows.slice(start, start + capacity), nextSelected - start, opts.width, opts.colour, summary);
    return { text: `${lines.join('\n')}\n`, rows, selected: nextSelected, summary };
  } catch (error) {
    const { rows, summary } = supervisorListFailure(error);
    const lines = supervisorListLines(rows, 0, opts.width, opts.colour, summary);
    return { text: `${lines.join('\n')}\n`, rows, selected: 0, summary };
  }
}

/** TRIGGER-SLOT-REFILL: a slot that empties between two passes goes to the loop that waits longest, not to the next pass. A loop that did
 *  not start when it was offered a slot is left to the next pass. Ends at once when nothing waits. */
export async function refillSlots(db: Database, tick: TriggerTickDeps, stateRoot: string, began: number,
  clock = { now: () => Date.now(), sleep: (ms: number): Promise<unknown> => Bun.sleep(ms) }, policy = tickLoadPolicy(undefined, { stateRoot }).refill): Promise<string[]> {
  const started: string[] = []; const offered = new Set<string>();
  const waiting = () => (db.query('SELECT graph FROM tick_waits').all() as { graph: string }[]).some(w => !offered.has(w.graph));
  const until = began + policy.untilSec * 1000;
  if (clock.now() >= until || !db.query("SELECT 1 FROM sqlite_master WHERE name = 'tick_waits'").get()) return started;
  while (waiting() && clock.now() + policy.pollSec * 1000 < until) {
    await clock.sleep(policy.pollSec * 1000);
    const rows = refillable(db, tick, offered);
    if (!rows.length) continue;
    for (const id of rows) offered.add(id);
    const events = await tickTriggers(db, tick, { rows });
    started.push(...events.filter(e => e.event === 'launched' || e.event === 'row-isolate-launched').map(e => e.graphId));
    appendLoopLog(TRIGGER_TICK_LOOP_ID, `${JSON.stringify({ at: new Date(clock.now()).toISOString(), refill: rows, events })}\n`, stateRoot);
  }
  return started;
}

export function registerTriggerCommands(loop: Command, deps: TriggerCliDeps = {}): void {
  const trigger = loop.command('trigger').description('Graph trigger registry — one SSOT for cron-fired graphs (dedupe · goal · retry · shadow→live)');
  const roots = (opts: { stateRoot?: string }) => {
    // Do not use cronRepoRoot: it can substitute an unrelated checkout for the running package.
    return { root: currentTriggerRoot(resolve(deps.root ?? resolve(import.meta.dir, '../..'))), stateRoot: resolve(opts.stateRoot ?? deps.stateRoot ?? effectiveInstanceRoot()) };
  };
  for (const field of ['owner', 'group'] as const) {
    trigger.command(`set-${field} <id> <value>`).requiredOption('--by <seat>').requiredOption('--why <text>')
      .option('--state-root <dir>').option('--json').action((id, value, opts) => handle(async () => {
        const db = openTriggerRegistry(roots(opts).stateRoot);
        try { await output(changeTrigger(db, id, field, value, opts.by, opts.why), !!opts.json); }
        finally { db.close(); }
      }));
  }
  trigger.command('register [files...]').description('Register graph trigger declarations (batch --update includes embedded graph declarations)')
    .option('--update', 'Replace a changed declaration').option('--state-root <dir>').option('--json')
    .action((files: string[], opts: { update?: boolean; stateRoot?: string; json?: boolean }) => handle(async () => {
      const { root, stateRoot } = roots(opts);
      // LOOP-AGENTS-AS-PLUGINS P3: with no files, installed plugins' loop-agent shims register too (a rail re-register keeps them)
      // (a shim the package itself ships under graphs/triggers/ is the package's — never registered twice)
      const installPass = !files.length && !!opts.update;
      // RAIL-TRIGGER-REGISTER-AUTOPSY-SUB r1d: the summary is a run-stamped marker, written atomically BEFORE anything can fail
      // ({runId, state: running, rejectedSince carried}) and replaced at the end ({state: done, counts}). A pass that dies in between
      // leaves «running» for its own run (the done-mark reads incomplete) — never the last pass's counts — and rejectedSince survives.
      const summaryPath = join(stateRoot, 'loops', TRIGGER_REGISTER_SUMMARY);
      const runId = process.env.OPS_RUN?.trim() || null;
      let carriedSince: string | null = null;
      const writeSummary = (body: Record<string, unknown>): void => {
        try { writeJsonAtomic(summaryPath, body); }
        catch (error) { console.error(`trigger register: summary write failed (${summaryPath}): ${error instanceof Error ? error.message : String(error)}`); process.exitCode = 1; }
      };
      if (installPass) {
        try {
          const prev = JSON.parse(readFileSync(summaryPath, 'utf8')) as { state?: string; rejected?: number; rejectedSince?: string | null };
          if ((prev.rejected ?? 0) > 0 || prev.state === 'running') carriedSince = prev.rejectedSince ?? null;
        } catch { /* first pass */ }
        // r1e: no start marker = no pass — an earlier `done` of this same run could otherwise be attached as this attempt's counts
        try { writeJsonAtomic(summaryPath, { runId, state: 'running', at: (deps.now?.() ?? new Date()).toISOString(), rejectedSince: carriedSince, driftLog: TRIGGER_DECLARATION_DRIFT_LOG }); }
        catch (error) {
          // r1f: also drop the old summary (a same-run `done` from an earlier visit must not be attached) — a failed unlink keeps the first error
          try { unlinkSync(summaryPath); } catch { /* the original error is what we report */ }
          throw new Error(`trigger register: start marker write failed (${summaryPath}) — pass not run: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      const db = openTriggerRegistry(stateRoot, root);
      try {
        const known = new Map(listTriggers(db).map(row => [row.graphId, row]));
        const knownByPath = new Map([...known.values()].map(row => [pinnedGraphPath(root, row.file), row]));
        const shipped = files.length ? [] : shippedTriggerFiles(root, installPass ? new Set(knownByPath.keys()) : undefined);
        const pluginShims = files.length ? [] : (require('../plugins/install/loop-agents.js') as typeof import('../plugins/install/loop-agents.js')).installedLoopAgentShims(stateRoot)
          .filter(f => !shipped.some(s => dirname(s) === join('graphs', 'triggers') && basename(s) === basename(f)));
        const refused: Array<{ file: string; graphId: string; declaredSha: string | null; registrySha: string | null; refused: string }> = [];
        const stale: Array<{ file: string; graphId: string; skipped: string }> = [];
        const audit: Array<{ file: string; graphId: string; declaredSha: string; registrySha: string; why: string }> = [];
        const results = (files.length ? files : [...shipped, ...pluginShims]).flatMap(file => {
          const path = resolve(root, file);
          let graphId: string | undefined;
          let declaredSha: string | null = null;
          try {
            const { readDefinitionYaml } = require('../definitions/yaml.js') as typeof import('../definitions/yaml.js');
            const source = readDefinitionYaml(path);
            ({ graphId, declaredSha } = triggerSourceIdentity(source));
            const decl = readTriggerDecl(file, root, source);
            graphId = decl.graphId;
            declaredSha = triggerDeclSha(decl);
            const registered = known.get(graphId);
            const unchanged = registered?.declSha === declaredSha;
            const why = detectorOwnerRefusal(decl, ownerAgentsDir(root, file)) ?? opsHeaderRefusal(path, file);
            if (why) throw new Error(why);
            if (!opts.update && registered && !unchanged) {
              stale.push({ file, graphId, skipped: 'registered declaration differs — re-register with --update' });
              return [];
            }
            let result: ReturnType<typeof registerTrigger>;
            try {
              result = installPass && unchanged && registered
                ? { created: false, updated: false, row: registered, retired: [] }
                : registerTrigger(db, decl, { update: !!opts.update, packageRoot: root });
            } catch (error) {
              audit.push({ file, graphId: decl.graphId, declaredSha, registrySha: registered?.declSha ?? '', why: error instanceof Error ? error.message : String(error) });
              throw error;
            }
            const { created, updated, row, retired } = result;
            known.set(graphId, row);
            const stretch = created || updated ? loadTriggerHealthPolicy().late?.stretch : undefined;
            const tooFast = stretch && row.cron ? clockTooFast(db, row.graphId, triggerCadenceMs(row, 0, deps.now?.() ?? new Date()), stretch) : null;
            return [{ ...(tooFast ? { tooFast } : {}), graphId: row.graphId, created, updated, stage: row.stage, trigger: row.cron ?? 'condition', owner: row.owner, supervisor: decl.supervisor, ...(retired.length ? { retired } : {}) }];
          } catch (error) {
            const prior = (graphId ? known.get(graphId) : undefined) ?? knownByPath.get(path);
            refused.push({ file, graphId: graphId ?? prior?.graphId ?? basename(file, '.yaml'), declaredSha,
              registrySha: prior?.declSha ?? null, refused: error instanceof Error ? error.message : String(error) });
            return [];
          }
        });
        if (installPass) {
          const { reconcileHostScheduleTriggers } = require('./host-schedule-migrate.js') as typeof import('./host-schedule-migrate.js');
          const reconciled = reconcileHostScheduleTriggers(db, [...known.values()], { root, ...(deps.now ? { now: deps.now() } : {}) });
          for (const u of reconciled.updated) {
            known.set(u.graphId, u.row);
            results.push({ graphId: u.graphId, created: false, updated: true, stage: u.row.stage, trigger: u.row.cron ?? 'condition', owner: u.row.owner, supervisor: u.supervisor });
          }
          refused.push(...reconciled.refused);
        }
        if (installPass) {
          // RAIL-TRIGGER-REGISTER-AUTOPSY-SUB ③: the pass leaves its counts (the rail's done-mark attaches them to rail.done) —
          // «rejected M» stays visible on every rail, and `rejectedSince` carries the first pass of an unbroken M>0 streak.
          const at = (deps.now?.() ?? new Date()).toISOString();
          // runId = the rail graph run that called this pass (ops-step OPS_RUN) — the done-mark attaches only its own run's counts
          writeSummary({ runId, state: 'done', at, registered: results.length, rejected: refused.length, rejectedRegistered: refused.filter(r => r.registrySha !== null).length,
            rejectedSince: refused.length ? (carriedSince ?? at) : null, driftLog: TRIGGER_DECLARATION_DRIFT_LOG });
        }
        if (installPass && refused.length) {
          const at = (deps.now?.() ?? new Date()).toISOString();
          appendLoopLog(TRIGGER_DECLARATION_DRIFT_LOG, refused.map(({ refused: why, ...drift }) =>
            JSON.stringify({ at, ...drift, why }) + '\n').join(''), stateRoot);
        }
        if (installPass) {
          // TRIGGER-GROUP-SPLIT: a declaration refused for a full list is a watch that silently does not run — one card until it is gone
          const full = refused.filter(r => r.refused.startsWith('TriggerGroupFull'));
          await incident(db, 'register-group-full', full.length ? `Not running — the trigger list is full: ${full.map(r => `${r.graphId} (${r.refused.split(':')[1]!.trim()})`).join(', ')}. `
            + 'Add a list under run_concurrency.start_rate.group_budget.subgroups in graphs/policies/trigger-registry.yaml.' : null, tickDeps(deps, root, stateRoot).postCard)
            .catch(error => debug.log('loops.trigger-registry', 'group-full-card-failed', { error: String(error).slice(0, 200) }));
        }
        const issues = installPass ? (await import('./trigger-install-check.js')).verifyTriggerInstall(root, listTriggers(db)) : [];
        if (issues.length) debug.log('loops.trigger-registry', 'install-path-drift', { issues }, { level: 'warn' });
        await output([...results, ...stale, ...refused, ...issues, ...audit], !!opts.json);
        for (const issue of issues) console.error(`${issue.kind} ${issue.id}: ${issue.reason} (${issue.path})`);
        if (issues.length) process.exitCode = 1;
        for (const s of stale) console.error(`skipped ${s.file} (${s.graphId}): ${s.skipped}`);
        for (const row of audit) console.error(`audit ${row.file} (${row.graphId}): declared ${row.declaredSha} · registry ${row.registrySha || 'none'} · ${row.why}`);
        for (const r of refused) console.error(`refused ${r.file}: ${r.refused}`);
        // RAIL-TRIGGER-REGISTER-AUTOPSY-SUB: in the install pass (rail re-register) a declaration that was never registered and still
        // does not validate is drift (the drift log above) — the pass fails only when a REGISTERED trigger's declaration is refused
        // (that would leave a live loop on a stale row). Named files and the plain batch keep «any refusal = exit 1».
        if (installPass ? refused.some(r => r.registrySha !== null) : refused.length) process.exitCode = 1;
      } finally { db.close(); }
      await (deps.reconcileTabs ?? reconcileLoopTabsQuietly)(root, stateRoot);
    }));
  trigger.command('list').option('--state-root <dir>').option('--json')
    .option('--owner <actor>', 'OPS-WORK: only this area owner\'s ops work (ops.owner) — registered rows ⊕ declared-but-unregistered ops graphs')
    .option('--groups', 'TRIGGER-GROUPS-OWNER-BUDGET: one row per start group — owners · members · running · waiting · failed · budget')
    .action((opts: { stateRoot?: string; json?: boolean; owner?: string; groups?: boolean }) => handle(async () => {
      const db = openTriggerRegistry(roots(opts).stateRoot);
      try {
        if (opts.owner) { await output(opsWorkListing(listTriggers(db), roots(opts).root, opts.owner), !!opts.json); return; }
        if (opts.groups) {
          // the budget as the tick sees it: the pack ⊕ GUARDIAN knob overrides (classifyReserve resolves the knobs)
          let groups;
          try { groups = classifyReserve(loadRunTimeoutPolicy(), [], roots(opts).stateRoot).startRate?.groups; } catch (error) { groups = undefined; console.error(`group budget unread (budget and size shown as unknown): ${error instanceof Error ? error.message : String(error)}`); }
          const summary = triggerGroupSummary(listTriggers(db), groups);
          if (!groups || summary.some(g => g.oversized)) process.exitCode = 1;
          if (opts.json) { await output(summary, true); return; }
          console.log('group\towners\tmembers\trunning\twaiting\tfailed\tbudget/window\tsize');
          for (const g of summary) console.log([g.group, g.owners.join(','), g.count, g.running, g.waiting, g.failed, g.budget ?? '—', !groups ? 'unknown' : g.oversized ? `over ${groups.sizeWarn} — split (loop.group)` : 'ok'].join('\t'));
          return;
        }
        const now = deps.now?.() ?? new Date();
        const since = new Date(now.getTime() - 3_600_000).toISOString();
        const byGraph = memoSkipCounts(db, since);
        const answers = conditionAnswers(db);
        const rows = listTriggers(db).map(row => ({ ...row, ...(answers.has(row.graphId) ? { answer: answers.get(row.graphId) } : {}), memo: memoCaps(row, now).caps, skippedPerHour: byGraph.get(row.graphId) ?? 0 }));
        if (opts.json) { await output(rows, true); return; }
        console.log('graph\tstage\ttrigger\towner\tshadow ok\tlast window\tlast status\tlegacy\tlane\tmemo policy max skip (ms)\tmemo effective max skip (ms)\tskipped/h');
        for (const r of rows) console.log([r.graphId, r.stage, r.cron ?? `condition (cooldown ${r.condition?.cooldownMin}m)`, r.owner, `${r.shadowSuccesses}/${r.cutoverAfter}`, r.lastWindow ?? '—', r.lastStatus ?? '—', r.legacy ? `${r.legacy.kind}:${'id' in r.legacy ? r.legacy.id : r.legacy.path}` : '—', r.lane ?? 'think', r.memo.policyMaxSkipMs ?? '—', r.memo.effectiveMaxSkipMs, r.skippedPerHour].join('\t'));
      } finally { db.close(); }
    }));
  trigger.command('fires [id]').option('--limit <n>', 'Rows', '20').option('--state-root <dir>').option('--json')
    .action((id: string | undefined, opts: { limit: string; stateRoot?: string; json?: boolean }) => handle(async () => {
      const db = openTriggerRegistry(roots(opts).stateRoot);
      try { await output(listFires(db, id, Number(opts.limit) || 20), !!opts.json); } finally { db.close(); }
    }));
  // SIDETAB-LOOP-AGENTS-UNDER-SPACE (대표 11-26 07:5x): a loop agent is a read-only els tab running this view. The pane
  // re-reads the registry only when its file changes (mtime of the db and its -wal), at most every 2 s — no polling els.
  trigger.command('watch <id>').description('Live read-only view of one loop agent (its els tab): header and fire timeline')
    .option('--once', 'Print one screen and exit').option('--state-root <dir>')
    .action((id: string, opts: { once?: boolean; stateRoot?: string }) => handle(async () => {
      const { readFileSync, statSync } = await import('node:fs');
      const { loopTabLines, runNodesOf, LOOP_STEP_FIRES } = await import('../els/loop-agents.js');
      const { root, stateRoot } = roots(opts);
      const path = join(stateRoot, 'graph-trigger-registry.db');
      // Graph node steps: the run state file of each of the newest fires (graph-runs/<graph>/<runId>.json) — its mtime joins
      // the stamp, so a node finishing redraws the tab without any polling of els.
      const runDir = join(stateRoot, 'graph-runs', id.replace(/[^A-Za-z0-9._-]/g, '_'));
      const runFile = (runId: string): string => join(runDir, `${runId.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
      let watchedRuns: string[] = [];
      const mtime = (one: string): string => { try { return String(statSync(one).mtimeMs); } catch { return '-'; } };
      const stamp = (): string => [path, `${path}-wal`, runDir, ...watchedRuns.map(runFile)].map(mtime).join('|');
      const screen = (): string => {
        const db = openTriggerRegistry(stateRoot, root);
        try {
          const row = listTriggers(db).find((one) => one.graphId === id);
          const width = process.stdout.columns || 100;
          if (!row) return `↻ ${id} · not registered\n`;
          const agent = { id, owner: row.owner, stage: row.stage, lastStatus: row.lastStatus, lastAt: row.lastAt, ...(row.cron ? { cron: row.cron } : {}), ...(row.timeZone ? { timeZone: row.timeZone } : {}) };
          const height = process.stdout.rows || 30;
          // the header stays on screen: the newest fires fill what is left (a fire can take three lines)
          const fires = listFires(db, id, height);
          watchedRuns = fires.slice(0, LOOP_STEP_FIRES).flatMap((fire) => fire.runId ? [fire.runId] : []);
          const runs = new Map(watchedRuns.map((runId) => { let text = ''; try { text = readFileSync(runFile(runId), 'utf8'); } catch { /* not written yet */ } return [runId, runNodesOf(text)] as const; }));
          return loopTabLines(agent, fires, Date.now(), width, !opts.once, runs).slice(0, Math.max(5, height - 1)).join('\n') + '\n';
        } finally { db.close(); }
      };
      if (opts.once) { process.stdout.write(screen()); return; }
      let last = '';
      let minute = -1;
      for (;;) {
        const now = stamp();
        const tick = Math.floor(Date.now() / 60_000);
        if (now !== last || tick !== minute) { last = now; minute = tick; process.stdout.write(`\u001b[H\u001b[2J${screen()}`); }
        await new Promise((done) => setTimeout(done, 2_000));
      }
    }));
  // 대표 11-26 11:1x «루프 탭이 너무 많다» · CEO 12-01 17:4x «트리거와 루프는 구분 · 스크롤 · 페이지»: the declared space holds two read-only
  // list tabs — «↻ loops (N)» (supervisor tree in SUP via renderSupervisorLoopsScreen; else loop agents) and «⏱ triggers (M)»
  // (live triggers · Enter opens `loop trigger watch <id>`). Both scroll / page / filter; Ctrl-C in the opened view comes back here.
  const listTab = (kind: 'loops' | 'triggers') => (space: string, opts: { once?: boolean; stateRoot?: string; height?: string }) => handle(async () => {
    const { statSync } = await import('node:fs');
    const { loadOrgMap } = await import('../org/org-map.js');
    const la = await import('../els/loop-agents.js');
    const ls = await import('../els/list-scroll.js');
    const lv = await import('../loop-agent/v3/loop-view.js');
    const { readAgents } = await import('../kit/supervisor-index/owners.js');
    const { cardsRoot } = await import('../loop-agent/card.js');
    const { readUnreadCount } = await import('../msg/msg-store.js');
    const { spawnElanous } = await import('../instance/spawn-elanous.js');
    const { root, stateRoot } = roots(opts);
    const path = join(stateRoot, 'graph-trigger-registry.db');
    const seat = space.trim().toUpperCase();
    // LOOP-TABS-IN-SUP — the declared loop-tab space lists every live loop; any other space = the ones homed there.
    let declared: string | undefined;
    try { declared = la.loadLoopTabsPolicy(la.loopTabsPolicyPath(root)).space; } catch { declared = undefined; }
    const everyLoop = la.isDeclaredLoopTabSpace(space, declared);
    const supervisorTreeMode = kind === 'loops' && everyLoop;
    const expanded = new Set<string>();
    let visibleRows: import('../els/supervisor-list.js').SupervisorListRow[] = [];
    let selected = 0;
    let state = ls.initialListState;
    let ids: string[] = [];
    const size = (): { width: number; height: number } => ({ width: process.stdout.columns || 100, height: Number(opts.height) || process.stdout.rows || 30 });
    const screen = async (colour: boolean): Promise<string> => {
      const { width, height } = size();
      if (supervisorTreeMode) {
        const rendered = await renderSupervisorLoopsScreen({ root, stateRoot, expanded, selected, width, height, colour });
        visibleRows = rendered.rows;
        selected = rendered.selected;
        ids = [];
        return rendered.text;
      }
      const db = openTriggerRegistry(stateRoot, root);
      try {
        const rows = listTriggers(db);
        const outcomes = listOutcomes(db);
        const triggers = rows.map((row) => { const outcome = outcomes.get(row.graphId); return { id: row.graphId, owner: row.owner, stage: row.stage, lastStatus: row.lastStatus, lastAt: row.lastAt, ...(row.cron ? { cron: row.cron } : {}), ...(row.timeZone ? { timeZone: row.timeZone } : {}),
          ...(outcome ? { outcome: { summary: outcome.summary, bad: outcome.bad } } : {}) }; });
        const grouped = la.loopsBySeat(triggers, loadOrgMap().org.duties);
        const live = [...grouped.values()].flat();
        const agentCount = readAgents(root).length;
        const totals = { loopAgents: agentCount, triggers: live.length, fromCron: live.filter((one) => la.isPortedFromCron(one.id)).length, exceptions: live.filter((one) => la.loopTone(one) === 'error').length };
        let shown: import('../els/loop-agents.js').ListScreen;
        if (kind === 'triggers') {
          const mine = everyLoop ? live : grouped.get(seat) ?? [];
          const supervisorOf = new Map(rows.map((row) => [row.graphId, row.supervisor]));
          const entries = mine.map((agent) => {
            const fires = listFires(db, agent.id, 50);
            const supervisor = supervisorOf.get(agent.id);
            return { agent, fireAtMs: fires.map((fire) => Date.parse(fire.dispatchedAt ?? fire.window)).filter(Number.isFinite), last: { error: fires[0]?.error ?? null, card: fires[0]?.card ?? null }, ...(supervisor ? { supervisor } : {}) };
          });
          shown = la.triggersListLines(seat, entries, totals, state, Date.now(), width, height, colour);
        } else {
          const unread = (addresses: readonly string[]): number | null => { let n = 0; for (const a of addresses) { const c = readUnreadCount(a); if (c === null) return null; n += c; } return n; };
          const agents = lv.loopElsRows({ cardsRoot: cardsRoot(root), stateRoot, now: new Date(), policy: lv.loadLoopViewPolicy(lv.loopViewPolicyPath(root)), org: loadOrgMap().org, listing: { panes: [], workspaces: [] }, unread })
            .filter((row) => everyLoop || row.workspace.toUpperCase() === seat);
          const byId = new Map(rows.map((row) => [row.graphId, row]));
          const entries = agents.map((row) => {
            const wake = byId.get(`${row.agent}-agent`) ?? byId.get(row.agent);
            const error = wake && la.needsAttention(wake.lastStatus) ? listFires(db, wake.graphId, 1)[0]?.error ?? null : null;
            return { id: row.agent, address: row.address, state: row.state, level: row.level, lastTickAt: row.lastTickAt, unread: row.unread, ...(wake && wake.stage !== 'retired' ? { wake: { id: wake.graphId, status: wake.lastStatus, error } } : {}) };
          });
          shown = la.loopAgentsListLines(seat, entries, totals, state, Date.now(), width, height, colour);
        }
        state = shown.state;
        ids = shown.ids;
        return shown.lines.slice(0, Math.max(ls.LIST_HEAD_LINES + 1, height - 1)).join('\n') + '\n';
      } finally { db.close(); }
    };
    if (opts.once || !process.stdin.isTTY) {
      process.stdout.write(await screen(!opts.once));
      if (opts.once) return;
    }
    const mtime = (one: string): string => { try { return String(statSync(one).mtimeMs); } catch { return '-'; } };
    const stamp = (): string => [path, `${path}-wal`].map(mtime).join('|');
    let last = '';
    let minute = -1;
    let child: import('node:child_process').ChildProcess | undefined;
    // SGR mouse reporting on (the wheel scrolls) — off again before a child view runs and on exit
    const MOUSE_ON = '\u001b[?1000h\u001b[?1006h', MOUSE_OFF = '\u001b[?1000l\u001b[?1006l';
    const draw = async (): Promise<void> => { last = stamp(); minute = Math.floor(Date.now() / 60_000); process.stdout.write(`\u001b[H\u001b[2J${await screen(true)}`); };
    const quit = (): never => { process.stdout.write(MOUSE_OFF); process.exit(130); };
    // Ctrl-C while a child view runs ends only the view (the terminal signals the whole group); here it ends the list.
    process.on('SIGINT', () => { if (!child) quit(); });
    const stdin = process.stdin;
    if (stdin.isTTY) {
      stdin.setRawMode(true);
      stdin.resume();
      process.stdout.write(MOUSE_ON);
      stdin.on('data', (chunk: Buffer) => {
        if (child) return;
        if (supervisorTreeMode) {
          const key = chunk.toString('utf8');
          if (key === '\u0003') quit();
          if (key === '\u001b[A' || key === 'k') { selected = Math.max(0, selected - 1); void draw(); return; }
          if (key === '\u001b[B' || key === 'j') { selected = Math.min(Math.max(0, visibleRows.length - 1), selected + 1); void draw(); return; }
          if ((key === '\u001b[C' || key === 'l') && visibleRows[selected]?.expandable) {
            expanded.add(visibleRows[selected]!.key);
            void draw(); return;
          }
          if (key === '\u001b[D' || key === 'h') {
            const cur = visibleRows[selected];
            if (cur?.expandable && expanded.has(cur.key)) { expanded.delete(cur.key); void draw(); return; }
            if (cur?.parentKey && expanded.has(cur.parentKey)) {
              const parentIdx = visibleRows.findIndex((r) => r.key === cur.parentKey);
              expanded.delete(cur.parentKey);
              if (parentIdx >= 0) selected = parentIdx;
              void draw(); return;
            }
          }
          if ((key === '\r' || key === '\n' || key === ' ') && visibleRows[selected]?.expandable) {
            const group = visibleRows[selected]!.key;
            if (expanded.has(group)) expanded.delete(group); else expanded.add(group);
            void draw(); return;
          }
          const watchId = visibleRows[selected]?.watch;
          if ((key === '\r' || key === '\n') && watchId) {
            stdin.setRawMode(false);
            stdin.pause();
            process.stdout.write(`${MOUSE_OFF}\u001b[H\u001b[2J`);
            child = spawnElanous(['loop', 'trigger', 'watch', watchId, '--state-root', stateRoot], { bin: join(root, 'bin', 'elanous.mjs'), stateDir: stateRoot, stdio: 'inherit' });
            const back = (): void => { child = undefined; stdin.setRawMode(true); stdin.resume(); process.stdout.write(MOUSE_ON); void draw(); };
            child.on('exit', back);
            child.on('error', back);
          }
          return;
        }
        let open: string | undefined;
        for (const key of ls.splitKeys(chunk.toString('utf8'))) {
          const next = ls.listKey(state, key, ids.length, ls.listPageRows(size().height));
          if (next.action === 'quit') quit();
          state = next.state;
          if (next.action === 'open') open = ids[state.cursor];
        }
        if (!open) { void draw(); return; }
        stdin.setRawMode(false);
        stdin.pause();
        process.stdout.write(`${MOUSE_OFF}\u001b[H\u001b[2J`);
        // the child carries this universe's stamp (spawnElanous), like the reconciler's els children
        const args = kind === 'loops' ? ['loop', 'view', open, '--state-root', stateRoot] : ['loop', 'trigger', 'watch', open, '--state-root', stateRoot];
        child = spawnElanous(args, { bin: join(root, 'bin', 'elanous.mjs'), stateDir: stateRoot, stdio: 'inherit' });
        const back = (): void => { child = undefined; stdin.setRawMode(true); stdin.resume(); process.stdout.write(MOUSE_ON); void draw(); };
        child.on('exit', back);
        child.on('error', back);
      });
    }
    const { screenVisibility } = await import('../loop-agent/v3/loop-view-cli.js');
    const { drawWhileSeen } = await import('./list-tab.js');
    const visibility = screenVisibility();
    await drawWhileSeen({ ...(visibility ? { visibility } : {}),
      draw: async () => { if (!child) await draw(); },
      changed: () => !child && (stamp() !== last || Math.floor(Date.now() / 60_000) !== minute) });
  });
  trigger.command('loops <space>').description('Read-only list of the loop agents (agent.yaml) — the «↻ loops (N)» els tab: scroll · page · / search · e exceptions · Enter opens the agent\'s view')
    .option('--once', 'Print one screen and exit').option('--height <rows>', 'Screen height (default: the terminal)').option('--state-root <dir>')
    .action(listTab('loops'));
  trigger.command('triggers <space>').description('Read-only list of the live triggers and schedules (graph triggers ⊕ crontab lines ported to triggers) — the «⏱ triggers (M)» els tab: scroll · page · / search · e exceptions · Enter opens the trigger\'s watch')
    .option('--once', 'Print one screen and exit').option('--height <rows>', 'Screen height (default: the terminal)').option('--state-root <dir>')
    .action(listTab('triggers'));
  // The loop-tabs reconciler: ONE «↻ loops (N)» tab per space with registered triggers (REL/RES → OP when their supervision
  // duty moved); per-loop tabs it opened before and stale list tabs closed. Idempotent; also runs after register/promote/
  // rollback and at els start.
  trigger.command('tabs').description('Reconcile loop-agent els tabs with the registry (one read-only «↻ loops (N)» tab in the declared space · graphs/policies/loop-tabs.yaml)')
    .option('--dry-run').option('--state-root <dir>').option('--json')
    .action((opts: { dryRun?: boolean; stateRoot?: string; json?: boolean }) => handle(async () => {
      const { root, stateRoot } = roots(opts);
      // One pass at a time: an els start and an install both ask, and two passes over one listing open every screen twice.
      const lock = opts.dryRun ? undefined : await (async () => {
        const path = join(stateRoot, 'els', 'loop-tabs.lock');
        mkdirSync(dirname(path), { recursive: true });
        try { return await acquireLockAsync(path, { breakDeadHolder: true, maxTries: 3 }); } // not-policy: tries that clear a dead holder's lock, not a wait
        catch { return null; }
      })();
      if (lock === null) { debug.log('loops.loop-tabs', 'pass-skipped', { why: 'another pass is running' }); console.log('loop tabs: another pass is running'); return; }
      try {
      const result = await reconcileLoopTabs(root, stateRoot, { dryRun: !!opts.dryRun, ...(deps.els ? { els: deps.els } : {}), ...(deps.hqHere !== undefined ? { hqHere: deps.hqHere } : {}) });
      debug.log('loops.loop-tabs', 'pass', { dryRun: !!opts.dryRun, done: result.done });
      if (opts.json) { await output(result, true); return; }
      for (const one of result.open) console.log(`open\t${one.space}\t${one.kind === 'loops' ? '↻ loops' : '⏱ triggers'} (${one.count})`);
      for (const one of result.rename ?? []) console.log(`rename\t${one.tab}\t${one.title}`);
      for (const one of result.close) console.log(`close\t${one.tab}\t${one.id === 'triggers' ? '⏱ triggers' : `↻ ${one.id}`}`);
      for (const one of result.views?.open ?? []) console.log(`open\t${one.ws}\t${one.title} (loop view ${one.agent})`);
      for (const one of result.views?.close ?? []) console.log(`close\t${one.tab}\tloop view ${one.agent}`);
      for (const line of result.done) console.log(line);
      if (!result.open.length && !result.close.length && !(result.rename?.length) && !result.views) console.log('loop tabs in sync');
      } catch (error) { debug.log('loops.loop-tabs', 'pass-failed', { error: String(error).slice(0, 300) }, { level: 'warn' }); throw error; // its stderr goes nowhere when an install started it
      } finally { lock?.release(); }
    }));
  trigger.command('tick').description('One pass over every registered trigger (nexus beat · crontab safety net)')
    .option('--only <id>').option('--state-root <dir>').option('--json')
    .option('--if-stale <sec>', 'Safety-net mode: run only when no full pass beat for this many seconds (the daemon beat stopped)')
    .action((opts: { only?: string; stateRoot?: string; json?: boolean; ifStale?: string }) => handle(async () => {
      // OP-SILENCE-TURN-MAIL — everything this tick posts (in-process nodes · cmd children) is an automatic door, never a turn.
      enterMailDoor('trigger-tick');
      const { root, stateRoot } = roots(opts);
      const at = (deps.now?.() ?? new Date()).toISOString();
      if (opts.ifStale !== undefined && !opts.only) {
        const sec = Number(opts.ifStale);
        if (!Number.isFinite(sec) || sec <= 0) throw new Error('--if-stale must be a positive number of seconds');
        const last = lastTriggerTickBeat(stateRoot);
        if (!tickIsStale(last, new Date(at), sec)) {
          // LOOP-RETRY-WAIT-STUCK: never skip a tick as fresh when a live trigger has a due retry-wait row.
          const checkDb = openTriggerRegistry(stateRoot, root);
          const dueRetries = (() => { try { return listDueRetryWait(checkDb, new Date(at)).length; } finally { checkDb.close(); } })();
          if (dueRetries === 0) {
            await output({ at, skipped: 'fresh', lastBeat: last, ifStaleSec: sec }, !!opts.json);
            return;
          }
        }
      }
      // TRIGGER-TICK-LOCK-SPIRAL: one full pass per state root at a time — an overlapping tick skips (one loop-log line); a holder
      // past tick_guard.lock_stale_sec is the antigen loops.trigger-tick.stale and gets its exact-PID first aid.
      const guard = tickGuardPolicy();
      let lock: TickLockResult | null = null;
      if (!opts.only) {
        const proc = deps.tickLockProcess ?? liveTickLockProcess();
        const now = new Date(at);
        lock = acquireTickLock(stateRoot, { now, policy: guard, proc,
          self: { pid: process.pid, pidStartedAt: selfStartIso(proc), at },
          // The immune kit loads only when a stale holder is actually found — an idle tick stays light (TRIGGER-TICK-RUNNER-CHAIN-CUT).
          firstAid: (holder, ageSec, stillHolding) => (require('./trigger-tick-immune.js') as typeof import('./trigger-tick-immune.js'))
            .staleTickFirstAid({ stateRoot, now, proc })(holder, ageSec, stillHolding) });
        if (!lock.acquired) {
          const skipped = { at, skipped: 'overlap', why: lock.why, holder: lock.holder, holderAgeSec: Math.round(lock.ageSec) };
          appendLoopLog(TRIGGER_TICK_LOOP_ID, `${JSON.stringify(skipped)}\n`, stateRoot);
          await output(skipped, !!opts.json);
          return;
        }
        if (lock.took) appendLoopLog(TRIGGER_TICK_LOOP_ID, `${JSON.stringify({ at, staleLock: lock.took })}\n`, stateRoot);
      }
      let db: Database;
      try { db = openTriggerRegistry(stateRoot, root); }
      catch (error) { if (lock?.acquired) lock.release(); throw error; }
      try {
        // TRIGGER-TICK-NONBLOCKING: read declarations from the root pinned at tick start (a rail swap mid-tick changes nothing).
        const tick = tickDeps(deps, root, stateRoot);
        // TRIGGER-ROW-ISOLATE: an isolated row's own-process pass registers itself (pid ⊕ start) before working — a parent that
        // died between spawn and its own record cannot make the next full pass start a second child.
        if (opts.only && tick.isolate) {
          try {
            const proc = deps.tickLockProcess ?? liveTickLockProcess();
            const mine = readIsolation(db).get(opts.only);
            // Only claim the record when no OTHER live child holds it (an operator's manual --only beside the child keeps the
            // child's ownership — the full pass must keep tracking that child).
            const other = mine?.childPid != null && mine.childPid !== process.pid && mine.childStartedAt
              && tick.isolate.alive(mine.childPid, mine.childStartedAt);
            if (mine?.isolated && !other) recordChild(db, opts.only, process.pid, selfStartIso(proc), at);
          } catch { /* the parent's record stands */ }
        }
        const graphRoot = tick.launcher?.root ?? pinRoot(root) ?? root;
        // The full tick audits all declarations; an isolated row must not repeat that unbounded work.
        // Null is intentionally distinct from an empty audit result: this pass did not perform the audit.
        const anomalies = opts.only ? null : triggerRegistrationAnomalies(graphRoot, listTriggers(db));
        const began = Date.now();
        const events = await tickTriggers(db, tick, opts.only ? { only: opts.only } : {});
        if (!opts.only && existsSync(join(root, 'graphs/policies/atelier-storyboard.yaml'))) {
          try {
            const { productPhotoFolder } = await import('./product-photo-trigger.js');
            if (productPhotoFolder(join(root, 'graphs/policies/atelier-storyboard.yaml'))) {
              if (deps.productStoryboardDevices) {
                // Offline devices cannot cross a process boundary. The same worker lock still applies.
                const { runProductStoryboardWorker } = await import('./scheduled-product-storyboard.js');
                void runProductStoryboardWorker(root, stateRoot, { ...deps.productStoryboardDevices, now: deps.now })
                  .catch(error => appendLoopLog(TRIGGER_TICK_LOOP_ID, `${JSON.stringify({ at, productPhotoError: String(error) })}\n`, stateRoot));
              } else {
                // Waits only for the child to start, never for a film: the pass goes on to its heartbeat and slot refill.
                await spawnTick(pinRoot(root) ?? root, stateRoot, ['product-storyboards']);
              }
            }
          } catch (error) {
            appendLoopLog(TRIGGER_TICK_LOOP_ID, `${JSON.stringify({ at, productPhotoError: error instanceof Error ? error.message : String(error) })}\n`, stateRoot);
          }
        }
        // Retention after a full pass only (the lock holder is the one writer doing it) — a failed prune never fails the tick.
        let pruned: unknown;
        if (!opts.only) {
          try { pruned = pruneTriggerLedger(db, new Date(), guard); }
          catch (error) { pruned = { error: error instanceof Error ? error.message : String(error) }; }
        }
        // TRIGGER-TICK-LOCK-SPIRAL: a full pass names a non-WAL registry (a long-lived reader blocked the switch) on its line.
        const journal = opts.only ? undefined : registryJournalMode(db);
        // Finish the regular tick before feed graph execution. Feed receipts and dispatch leases dedupe overlapping polls.
        const report = { at, events, anomalies, ...(opts.only ? { anomalyAudit: 'deferred to full tick' } : {}), ...(pruned ? { pruned } : {}), ...(journal && journal !== 'wal' ? { journal } : {}) };
        appendLoopLog(TRIGGER_TICK_LOOP_ID, `${JSON.stringify(report)}\n`, stateRoot);
        if (!opts.only) beatSafe({ name: 'trigger-tick', saw: events.length, everyMin: 2, last: at, ...(anomalies?.length ? { err: `${anomalies.length} unregistered, stale or invalid trigger declaration(s)` } : {}) });
        if (!opts.only) (require('../kit/watchdog-plane/index.js') as typeof import('../kit/watchdog-plane/index.js')).recordCoreLoopBeatSafe('trigger-tick', { stateRoot, at, saw: events.length, ...(anomalies?.length ? { err: `${anomalies.length} unregistered, stale or invalid trigger declaration(s)` } : {}) });
        if (!opts.only) {
          try { await refillSlots(db, tick, stateRoot, began); }
          catch (error) { appendLoopLog(TRIGGER_TICK_LOOP_ID, `${JSON.stringify({ at: new Date().toISOString(), refillError: error instanceof Error ? error.message : String(error) })}\n`, stateRoot); }
        }
        if (lock?.acquired) lock.release();
        let feedReport = {};
        if (!opts.only && existsSync(join(graphRoot, 'graphs', 'feed-watches'))) {
          try {
            const { tickFeedWatches } = await import('./feed-watch.js');
            const feeds = await tickFeedWatches({
              graphRoot, registryRoot: stateRoot, stateRoot,
              ...(deps.feedTransport ? { transport: deps.feedTransport } : {}),
            });
            feedReport = { feeds };
          } catch (error) {
            feedReport = { feedError: error instanceof Error ? error.message : String(error) };
          }
          appendLoopLog(TRIGGER_TICK_LOOP_ID, `${JSON.stringify({ at, ...feedReport })}\n`, stateRoot);
        }
        await output({ at, events, anomalies, ...(opts.only ? { anomalyAudit: 'deferred to full tick' } : {}), ...feedReport }, !!opts.json);
      } catch (error) {
        appendLoopLog(TRIGGER_TICK_LOOP_ID, `${JSON.stringify({ at, error: error instanceof Error ? error.message : String(error) })}\n`, stateRoot);
        if (!opts.only) beatSafe({ name: 'trigger-tick', saw: 0, everyMin: 2, last: at, err: error instanceof Error ? error.message : String(error) });
        if (!opts.only) (require('../kit/watchdog-plane/index.js') as typeof import('../kit/watchdog-plane/index.js')).recordCoreLoopBeatSafe('trigger-tick', { stateRoot, at, saw: 0, err: error instanceof Error ? error.message : String(error) });
        throw error;
      } finally { db.close(); if (lock?.acquired) lock.release(); }
    }));
  trigger.command('product-storyboards').description('Detached scheduled product storyboard worker')
    .option('--state-root <dir>')
    .action((opts: { stateRoot?: string }) => handle(async () => {
      enterMailDoor('trigger-tick');
      const { root, stateRoot } = roots(opts);
      const { runProductStoryboardWorker } = await import('./scheduled-product-storyboard.js');
      await runProductStoryboardWorker(root, stateRoot);
    }));
  trigger.command('run-launch <runId>').description('Detached runner of one launched trigger run (started by the tick · reports on the launch row)')
    .option('--state-root <dir>')
    .action((runId: string, opts: { stateRoot?: string }) => handle(async () => {
      enterMailDoor('trigger-tick');
      const { root, stateRoot } = roots(opts);
      const db = openTriggerRegistry(stateRoot, root);
      try {
        const { serveTicks } = await import('./resident-tick.js');
        await serveTicks(db, stateRoot, runId, (id, result, count) => {
          appendLoopLog(TRIGGER_TICK_LOOP_ID, `${JSON.stringify({ at: new Date().toISOString(), runLaunch: id, pid: process.pid, count, ...result })}\n`, stateRoot);
          if (result.status !== 'done') process.exitCode = 1;
        });
      } finally { db.close(); }
    }));
  trigger.command('emit <topic>').description('Event door: append one event and tick the triggers that wait for it at once')
    .option('--data <kv...>', 'Event fields key=value (numbers and true/false are typed)').option('--state-root <dir>').option('--json')
    .action((topic: string, opts: { data?: string[]; stateRoot?: string; json?: boolean }) => handle(async () => {
      enterMailDoor('trigger-tick');
      const { root, stateRoot } = roots(opts);
      const now = deps.now?.() ?? new Date();
      const fields: Record<string, string | number | boolean> = {};
      for (const kv of opts.data ?? []) {
        const i = kv.indexOf('=');
        if (i <= 0) throw new Error(`--data ${kv}: expected key=value`);
        const v = kv.slice(i + 1);
        const key = kv.slice(0, i);
        // Preserve text, including whitespace and all-digit commit hashes, until rail validation.
        fields[key] = topic === 'rail.now' && ['why', 'actor', 'caller', 'hosts', 'expected_sha', 'urgent_sha', 'recovery_key'].includes(key) ? v
          : v === 'true' ? true : v === 'false' ? false : v !== '' && Number.isFinite(Number(v)) ? Number(v) : v;
      }
      const prepared = prepareInstallNowEvent(root, topic, fields);
      if (!prepared) {
        await output({ event: null, ticked: [], events: [] }, !!opts.json);
        return;
      }
      const ledger = triggerEventLedgerPath(stateRoot);
      const db = openTriggerRegistry(stateRoot, root);
      try {
        const { triggersForEvent, expandTemplate } = await import('./trigger-registry.js');
        const expand = (text: string) => expandTemplate(text, { stateRoot, seatState: seatStateRoot() }, now.toISOString());
        const waitingCaller = topic === 'rail.now' && (fields.caller === 'release-graph-exec' || fields.caller === 'hand-response-node');
        if (waitingCaller && !triggersForEvent(listTriggers(db).filter(trigger => trigger.stage === 'live'), ledger, { ...prepared.fields, topic: prepared.topic }, expand).includes('rail'))
          throw new Error('rail request not registered or not live');
        const row = appendTriggerEvent(ledger, prepared.topic, prepared.fields, now);
        const ids = triggersForEvent(listTriggers(db), ledger, row, expand);
        const events = [];
        for (const id of ids) events.push(...await tickTriggers(db, tickDeps(deps, root, stateRoot), { only: id }));
        appendLoopLog(TRIGGER_TICK_LOOP_ID, `${JSON.stringify({ at: now.toISOString(), emit: row, ticked: ids, events })}\n`, stateRoot);
        if (topic === 'rail.now' && (fields.caller === 'release-graph-exec' || fields.caller === 'hand-response-node')) {
          if (!ids.includes('rail')) throw new Error('rail request not registered');
          const { readLaunch } = await import('./trigger-launch.js');
          // Rail has 15- and 30-minute retry backoffs, and an install can itself take 30 minutes.
          // Leave room for cooldown and all three attempts before reporting a still-pending request.
          const deadline = Date.now() + 4 * 60 * 60_000;
          const names = ['why', 'actor', 'hosts', 'expected_sha', 'urgent_sha', 'recovery_key'];
          for (;;) {
            // The predicate records the selected event's timestamp in reason. Match its forwarded
            // fields too: another request in the same millisecond must not answer this caller.
            const candidates = db.query<{ run_id: string | null; status: string; error: string | null; event_input: string }, [string]>(
              "SELECT run_id, status, error, event_input FROM graph_trigger_fires WHERE graph_id = 'rail' AND cause = 'predicate' AND instr(reason, ?) > 0 ORDER BY updated_at DESC"
            ).all(` at ${row.at}`);
            const fire = candidates.find(candidate => {
              const input = JSON.parse(candidate.event_input ?? '{}') as Record<string, unknown>;
              return names.every(name => input[name] === row[name]);
            });
            if (fire?.run_id) {
              const launch = readLaunch(db, fire.run_id);
              if (launch?.status === 'done') break;
              if (!launch && deps.runGraph && fire.status === 'dispatched') break;
            }
            if (fire && ['exception', 'stale-skipped', 'expired'].includes(fire.status))
              throw new Error(`rail request failed: ${fire.error ?? fire.status}`);
            if (Date.now() >= deadline) throw new Error('rail request timed out; the event may still be pending');
            // Avoid busy-polling while cooldown, retries, or the current install can make progress.
            await new Promise(resolve => setTimeout(resolve, 1000));
            // The immediate tick may have been held by cooldown, load or a concurrent run.
            // Re-enter the registry door; its claims prevent duplicate dispatch.
            await tickTriggers(db, tickDeps(deps, root, stateRoot), { only: 'rail' });
          }
        }
        await output({ event: row, ticked: ids, events }, !!opts.json);
      } finally { db.close(); }
    }));
  trigger.command('install').description('Install the one tick crontab entry through the schedule CRUD (idempotent)')
    .option('--yes', 'Apply (otherwise preview)').option('--state-root <dir>').option('--json')
    .action((opts: { yes?: boolean; stateRoot?: string; json?: boolean }) => handle(async () => {
      const { root, stateRoot } = roots(opts);
      const listed = await scheduleManage(deps, { action: 'list' }) as { error?: unknown; schedules?: Array<{ id: string; enabled?: number | boolean; command?: string | null; command_full?: string | null; raw?: string | null }> };
      if (listed && typeof listed === 'object' && 'error' in listed && listed.error) throw new Error(String(listed.error));
      const { ticksRegistryOf } = await import('../kit/judge-queue/presence.js');
      // `command` is truncated to 120 chars in the list view — read `command_full` first, and match by command + state root under any mark.
      const existing = (listed.schedules ?? []).filter(row => ticksRegistryOf(row, stateRoot, TRIGGER_TICK_MARKER));
      const { getElanousConfigDirOverride } = await import('../elanous-config-dir.js');
      const configDir = deps.configDir ?? getElanousConfigDirOverride();
      const command = triggerTickCommand(root, stateRoot, process.execPath, configDir);
      if (existing.length) {
        const lines = existing.map(row => row.raw || row.command_full || row.command || row.id);
        await output({ installed: false, reason: 'already installed (single registration)', ids: existing.map(row => row.id), lines }, !!opts.json);
        return;
      }
      if (!opts.yes) { await output({ dryRun: true, create: { cron: TRIGGER_TICK_CRON, command }, note: 'Apply with --yes (crontab backup).' }, !!opts.json); return; }
      const result = await scheduleManage(deps, { action: 'create', cron: TRIGGER_TICK_CRON, command });
      if (result && typeof result === 'object' && 'error' in result) throw new Error(String((result as { error: unknown }).error));
      await output({ installed: true, cron: TRIGGER_TICK_CRON, command, result }, !!opts.json);
    }));
  trigger.command('promote <id>').description('Promote shadow → live now (legacy off first, then live) — no shadow wait')
    .option('--reason <text>').option('--state-root <dir>').option('--json')
    .action((id: string, opts: { reason?: string; stateRoot?: string; json?: boolean }) => handle(async () => {
      const { root, stateRoot } = roots(opts);
      const db = openTriggerRegistry(stateRoot, root);
      try {
        const { row, events } = await promoteTrigger(db, id, tickDeps(deps, root, stateRoot), opts.reason);
        appendLoopLog(TRIGGER_TICK_LOOP_ID, `${JSON.stringify({ at: (deps.now?.() ?? new Date()).toISOString(), promote: id, events })}\n`, stateRoot);
        await output({ graphId: row.graphId, stage: row.stage, events }, !!opts.json);
      } finally { db.close(); }
      await (deps.reconcileTabs ?? reconcileLoopTabsQuietly)(root, stateRoot);
    }));
  trigger.command('rollback <id>').alias('demote').option('--yes').option('--state-root <dir>').option('--json')
    .action((id: string, opts: { yes?: boolean; stateRoot?: string; json?: boolean }) => handle(async () => {
      const { root, stateRoot } = roots(opts);
      if (!opts.yes) { await output({ dryRun: true, id, note: 'Re-enables the legacy path, then sets the trigger back to shadow. Apply with --yes.' }, !!opts.json); return; }
      const db = openTriggerRegistry(stateRoot, root);
      try { await output(await rollbackTrigger(db, id, tickDeps(deps, root, stateRoot)), !!opts.json); } finally { db.close(); }
      await (deps.reconcileTabs ?? reconcileLoopTabsQuietly)(root, stateRoot);
    }));
  trigger.command('retire <id>').description('Retire one trigger (never ticked again) — the undo of a moved crontab line (HOST-SCHEDULE-APPLY)')
    .option('--yes').option('--state-root <dir>').option('--json')
    .action((id: string, opts: { yes?: boolean; stateRoot?: string; json?: boolean }) => handle(async () => {
      const { root, stateRoot } = roots(opts);
      if (!opts.yes) { await output({ dryRun: true, id, note: 'Sets the trigger to retired (no more ticks). Apply with --yes.' }, !!opts.json); return; }
      const db = openTriggerRegistry(stateRoot, root);
      try { await output(retireTrigger(db, id, deps.now?.() ?? new Date()), !!opts.json); } finally { db.close(); }
      await (deps.reconcileTabs ?? reconcileLoopTabsQuietly)(root, stateRoot);
    }));
  trigger.command('revive <id>').description('Revive one retired trigger (retired → live · the undo of retire · TRIGGER-REVIVE-DOOR)')
    .option('--yes').option('--state-root <dir>').option('--json')
    .action((id: string, opts: { yes?: boolean; stateRoot?: string; json?: boolean }) => handle(async () => {
      const { root, stateRoot } = roots(opts);
      if (!opts.yes) { await output({ dryRun: true, id, note: 'Sets a retired trigger back to live (ticked again · its fires kept). Apply with --yes.' }, !!opts.json); return; }
      const db = openTriggerRegistry(stateRoot, root);
      try { await output(reviveTrigger(db, id, deps.now?.() ?? new Date()), !!opts.json); } finally { db.close(); }
      await (deps.reconcileTabs ?? reconcileLoopTabsQuietly)(root, stateRoot);
    }));
  trigger.command('retry <id>').requiredOption('--window <iso>').option('--state-root <dir>').option('--json')
    .action((id: string, opts: { window: string; stateRoot?: string; json?: boolean }) => handle(async () => {
      const db = openTriggerRegistry(roots(opts).stateRoot);
      try {
        const ok = retryWindow(db, id, opts.window, deps.now?.() ?? new Date());
        if (!ok) throw new Error(`no exception window ${opts.window} for ${id}`);
        await output({ rearmed: true, id, window: opts.window }, !!opts.json);
      } finally { db.close(); }
    }));

  trigger.command('drop-retry <id>').description('Take back one waiting retry with who and why (a running or finished window is refused)')
    .requiredOption('--window <iso>').requiredOption('--by <seat>').requiredOption('--why <text>')
    .option('--yes').option('--state-root <dir>').option('--json')
    .action((id: string, opts: { window: string; by: string; why: string; yes?: boolean; stateRoot?: string; json?: boolean }) => handle(async () => {
      const { root, stateRoot } = roots(opts);
      const db = openTriggerRegistry(stateRoot, root);
      try { await output(dropRetry(db, id, opts.window, opts.by, opts.why, deps.now?.() ?? new Date(), !!opts.yes), !!opts.json); } finally { db.close(); }
    }));
  const port = trigger.command('port')
    .description('Inventory and port legacy crons (schedule-job · crontab-line · loop-cron · session-cron) to condition-trigger graphs');

  const parseBundle = (bundles: readonly CronPortBundle[], raw?: string): CronPortBundle | 'all' => {
    if (!raw || raw === 'all') return 'all';
    if ((bundles as readonly string[]).includes(raw)) return raw as CronPortBundle;
    throw new Error(`unknown bundle '${raw}' (expected all | ${bundles.join(' | ')})`);
  };

  port.command('inventory')
    .description('List all 4 cron surfaces and their port/keep/retire classification')
    .option('--bundle <bundle>', 'Filter bundle (all | schedule-job | crontab-line | loop-cron | session-cron)', 'all')
    .option('--include-disabled', 'Include disabled schedule rows and terminal scheduled tasks')
    .option('--state-root <dir>')
    .option('--json')
    .action((opts: { bundle?: string; includeDisabled?: boolean; stateRoot?: string; json?: boolean }) => handle(async () => {
      const { root, stateRoot } = roots(opts);
      const { CRON_PORT_BUNDLES, inventoryCronSources } = await import('./cron-port.js');
      const { openSchedulesDb } = await import('../domains/schedule-registry.js');
      const { execFileSync } = await import('node:child_process');
      let crontabText = '';
      try { crontabText = execFileSync('crontab', ['-l'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
      catch { crontabText = ''; }
      const triggerDb = openTriggerRegistry(stateRoot, root);
      const scheduleDb = openSchedulesDb();
      try {
        const inv = inventoryCronSources({
          root,
          scheduleDb,
          triggerDb,
          crontabText,
          bundle: parseBundle(CRON_PORT_BUNDLES, opts.bundle),
          includeDisabled: !!opts.includeDisabled,
        });
        if (opts.json) { await output(inv, true); return; }
        console.log('bundle\taction\tsourceId\ttargetGraphId\tcron\treason');
        for (const row of inv.entries) {
          console.log([row.bundle, row.action, row.sourceId, row.targetGraphId, row.cron ?? '—', row.reason].join('\t'));
        }
        console.log(`total=${inv.summary.total} remainingLegacyPaths=${inv.summary.remainingLegacyPaths} remainingLegacyCrontab=${inv.summary.remainingLegacyCrontab}`);
      } finally {
        scheduleDb.close();
        triggerDb.close();
      }
    }));

  port.command('apply')
    .description('Port eligible legacy crons to condition-trigger graphs and remove legacy paths (dry-run unless --yes)')
    .option('--bundle <bundle>', 'Filter bundle (all | schedule-job | crontab-line | loop-cron | session-cron)', 'all')
    .option('--id <sourceId>', 'Port only one entry matching sourceId or targetGraphId')
    .option('--yes', 'Apply changes and remove legacy paths (default: dry-run)')
    .option('--state-root <dir>')
    .option('--json')
    .action((opts: { bundle?: string; id?: string; yes?: boolean; stateRoot?: string; json?: boolean }) => handle(async () => {
      const { root, stateRoot } = roots(opts);
      const { CRON_PORT_BUNDLES, inventoryCronSources, portCronEntries } = await import('./cron-port.js');
      const { openSchedulesDb } = await import('../domains/schedule-registry.js');
      const triggerDb = openTriggerRegistry(stateRoot, root);
      const scheduleDb = openSchedulesDb();
      try {
        const inv = inventoryCronSources({
          root,
          scheduleDb,
          triggerDb,
          bundle: parseBundle(CRON_PORT_BUNDLES, opts.bundle),
        });
        const selected = opts.id
          ? inv.entries.filter(e => e.sourceId === opts.id || e.targetGraphId === opts.id)
          : inv.entries;
        const result = await portCronEntries({
          root,
          stateRoot,
          triggerDb,
          scheduleDb,
          entries: selected,
          dryRun: !opts.yes,
          now: deps.now,
        });
        await output(result, !!opts.json);
      } finally {
        scheduleDb.close();
        triggerDb.close();
      }
    }));

  port.command('rollback <graphId>')
    .description('Roll back a ported trigger (re-enable legacy first, then demote trigger to shadow)')
    .option('--yes', 'Apply rollback (default: dry-run)')
    .option('--state-root <dir>')
    .option('--json')
    .action((graphId: string, opts: { yes?: boolean; stateRoot?: string; json?: boolean }) => handle(async () => {
      const { root, stateRoot } = roots(opts);
      if (!opts.yes) {
        await output({ dryRun: true, graphId, note: 'Re-enables legacy path first, then demotes trigger to shadow. Apply with --yes.' }, !!opts.json);
        return;
      }
      const { rollbackCronPort } = await import('./cron-port.js');
      const { openSchedulesDb } = await import('../domains/schedule-registry.js');
      const triggerDb = openTriggerRegistry(stateRoot, root);
      const scheduleDb = openSchedulesDb();
      try {
        const receipt = await rollbackCronPort({ stateRoot, triggerDb, scheduleDb, graphId, now: deps.now });
        await output(receipt, !!opts.json);
      } finally {
        scheduleDb.close();
        triggerDb.close();
      }
    }));
}
