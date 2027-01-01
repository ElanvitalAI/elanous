/** Scheduled dispatch, live admission and stage signals for release graph tick. */
import type { Command } from 'commander';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
/** The file the release agent wakes on: the executor tick's runs, written only when they differ (graphs/loop-agents/release-rocket/agent.yaml). */
export const RUNS_CHANGED_FILE = 'runs-changed.json';
import { join } from 'node:path';
import { readBoardRecord } from '../release-loop/current-board.js';
import { openNextSchedule, scheduleIncident } from '../release-loop/next-board-schedule.js';
import { readSchedule } from '../release-loop/feature-store.js';
import { deriveCadenceClock, loadReleaseCadencePolicy } from '../kit/release-cadence/index.js';
import { logDiagnostic } from '../mss/logging/diagnostic-sink.js';
import { opsNumber } from '../kit/ops-values/reader.js';
import { claimScheduledGraphAction } from '../release-loop/scheduled-graph-claim.js';
import { utcIso } from '../release-loop/release-schedule.js';
import { dispatchScheduledGraph } from '../release-loop/scheduled-graph-dispatch.js';
import {
  createRun, hasPendingRehearsalNotices, hasWouldRunSteps, listRuns, loadRun, partitionReleaseRuns, readLedger,
  releaseRunnableSince, tickRelease, type ExecDeps, type RunState,
} from '../release-loop/release-graph-exec.js';
import { releaseSignalOf, stageSignals } from '../kit/stage-slots/index.js';
import { liveReleaseSlots, readStageSignals, recordStageSignal, stageSignalsPath } from '../kit/stage-slots/live.js';
import { readStage } from '../kit/stage-ledger/index.js';
import { fail, out, readConfig, virtualClock, type ReleaseGraphCliDeps } from './release-graph-cli-runtime.js';

/** Partition active run entries into live (checked against `state.version`, so `<v>-rehearsal` inherits its release version's live mode) vs shadow. */
export function splitLiveReleaseRuns(
  entries: ReadonlyArray<{ version: string; state: RunState }>,
  modeOf: (version: string, state: RunState) => 'live' | 'shadow',
): { liveEntries: Array<{ version: string; state: RunState }>; shadowVersions: string[] } {
  const liveEntries: Array<{ version: string; state: RunState }> = [];
  const shadowVersions: string[] = [];
  for (const entry of entries) {
    if (modeOf(entry.state.version, entry.state) === 'live') liveEntries.push(entry);
    else shadowVersions.push(entry.version);
  }
  return { liveEntries, shadowVersions };
}

/** STAGE-SLOTS-BY-PRESSURE (`release` stage): emit one `release` signal row per real tick pass (fail-open). */
export function recordReleaseStageSignal(
  stateRoot: string,
  runs: ReadonlyArray<{ version: string; state: RunState }>,
  waiting: number,
  capOverride: number | null,
  nowMs: number,
  waitMinutes?: readonly number[],
): boolean {
  try {
    const sigPath = stageSignalsPath(stateRoot);
    const sinceMs = stageSignals(readStageSignals(sigPath), 'release').at(-1)?.at ?? nowMs - 5 * 60_000;
    let done = 0;
    let rehearsalRed = 0;
    let rollback = 0;
    for (const { version, state } of runs) {
      const ledgerRows = readLedger(stateRoot, version);
      const hasHardStop = ledgerRows.some((e) => e.kind === 'hard-stop');
      for (const ev of ledgerRows) {
        const atMs = Date.parse(ev.at);
        if (!Number.isFinite(atMs) || atMs <= sinceMs || atMs > nowMs) continue;
        if (ev.kind === 'finished' && ev.hardStop === null && state.kind !== 'rehearsal') done++;
        else if (ev.kind === 'rehearsal-receipt') {
          if (ev.ok === true) done++;
          else if (ev.ok === false && !hasHardStop) rehearsalRed++;
        } else if (ev.kind === 'hard-stop') {
          if (state.kind === 'rehearsal') rehearsalRed++;
          else rollback++;
        }
      }
    }
    try {
      for (const r of readStage(stateRoot, 'rail')) {
        const atMs = Date.parse(r.at);
        if (r.phase === 'result' && (r.path === 'rollback' || r.meta?.kind === 'rollback') && r.outcome !== 'refused' && Number.isFinite(atMs) && atMs > sinceMs && atMs <= nowMs) rollback++;
      }
    } catch { /* no rail ledger */ }
    const refused: Record<string, number> = {};
    if (rehearsalRed > 0) refused['rehearsal-red'] = rehearsalRed;
    if (rollback > 0) refused.rollback = rollback;
    const cap = capOverride ?? 1;
    const inflight = runs.filter(({ state }) => !state.done && (state.steps.cut?.status === 'done' || Object.values(state.steps).some(s => s.status === 'running'))).length;
    return recordStageSignal({ ...releaseSignalOf({ waiting, cap, done, refused, waitMinutes }, new Date(nowMs)), inflight }, { path: sigPath });
  } catch { return false; }
}

/** One scheduler step. All side effects are supplied by the caller for isolated tests. */
export async function scheduleGraphTick(input: {
  stateRoot: string; version?: string; d: Pick<ExecDeps, 'mode' | 'now' | 'post' | 'ledgerRoot' | 'graphConfigPath' | 'cutCommit'>;
  schedule: (version: string) => ReturnType<typeof readSchedule>;
}): Promise<string> {
  const { stateRoot, version, d } = input;
  if (!version || d.mode(version) !== 'live') return 'none';
  const now = d.now();
  const claimPath = join(stateRoot, 'release-graph', 'schedule-claims.sqlite');
  const incident = (reason?: string) => scheduleIncident({ path: claimPath, version, now, stateRoot,
    ledgerRoot: d.ledgerRoot ?? stateRoot, reason, post: body => d.post('OP', 'alert', body) });
  const hasRun = !!loadRun(stateRoot, version);
  // An existing run does not depend on the schedule store remaining available.
  let schedule: ReturnType<typeof readSchedule> = null;
  if (!hasRun) {
    try {
      schedule = input.schedule(version);
      // A kill between config rename and SQLite COMMIT leaves the durable publish receipt pending.
      // Finish that handoff under the same locks before dispatch, even on the cut tick itself.
      if (!schedule && d.graphConfigPath) {
        const ledgerRoot = d.ledgerRoot ?? stateRoot;
        const board = readBoardRecord(ledgerRoot);
        const previous = board?.current === version && board.previous;
        const run = previous && loadRun(stateRoot, previous);
        if (board && run && run.publishedSuccessor === version && run.steps.publish?.status === 'done'
          && run.steps['board-flip']?.status === 'pending') {
          const { setGraphVersion } = await import('../release-loop/release-graph-knob.js');
          setGraphVersion({ stateRoot, ledgerRoot, now, version, published: run.version, recovery: true, path: d.graphConfigPath,
            by: board.by, cause: board.cause });
          schedule = input.schedule(version);
        }
      }
    } catch (error) {
      incident(`no run, cannot read schedule: ${error instanceof Error ? error.message : String(error)}`);
      return 'red';
    }
  }
  try { openNextSchedule({ version, now, by: 'release-rocket', ledgerRoot: d.ledgerRoot ?? stateRoot, stateRoot, read: v => v === version && !hasRun ? schedule : input.schedule(v) }); }
  catch (error) { d.post('OP', 'alert', `🔴 release graph ${version}: the next release has no schedule, so hands find no work after the cut: ${error instanceof Error ? error.message : String(error)}`); }
  // A published predecessor authorizes quiet time for its successor, not an inferred run.
  // Anchor to the durable publish receipt: recomputing from each tick would hide a missed cut forever.
  if (!hasRun && (!schedule || schedule.version !== version)) {
    try {
      const predecessor = listRuns(stateRoot).map(v => loadRun(stateRoot, v)).find(r =>
        r?.kind !== 'rehearsal' && r?.publishedSuccessor === version && r.steps.publish?.status === 'done');
      const publishedAt = predecessor?.steps.publish?.endedAt;
      if (publishedAt && Number.isFinite(Date.parse(publishedAt))) {
        const clock = deriveCadenceClock(loadReleaseCadencePolicy(), new Date(publishedAt));
        if (now.getTime() < Date.parse(clock.cutAt)) {
          logDiagnostic('release-graph', 'awaiting-next-cut', { version, cutAt: clock.cutAt, publishedAt }, { level: 'info' });
          return 'info';
        }
      }
    } catch (error) {
      incident(`no run, cannot resolve release cadence: ${String(error)}`);
      return 'red';
    }
  }
  // An hour before the cut, say once which commit it would take, so that a broken main is repaired in time and not found at the cut.
  if (!hasRun && schedule && d.cutCommit) {
    const cutAt = utcIso(schedule.cutAt), left = Date.parse(cutAt) - now.getTime();
    if (left > 0 && left <= opsNumber('release-cadence.yaml#primary.cut_look_ahead_minutes', stateRoot) * 60_000) {
      try {
        await claimScheduledGraphAction({ path: claimPath, version, cutAt, phase: 'cut-look', run: async () => {
          const { formatLeftBehind } = await import('../release-loop/cut-commit.js');
          const from = d.cutCommit!(now, version);
          d.post('OP', 'wait' in from ? 'alert' : 'info', 'wait' in from ? `🔴 release graph ${version}: with main as it is, the cut at ${cutAt} would wait: ${from.wait}`
            : `release graph ${version}: the cut at ${cutAt} would take ${from.sha.slice(0, 12)}, ${from.behind} commits behind main. Its web screen and desktop program build.${from.named ? ` ${from.named.by} named it.` : ''}${from.passedOver ? ` Not the one that was named: ${from.passedOver}.` : ''}${formatLeftBehind(from)}`);
        } });
      } catch (error) { d.post('OP', 'alert', `🔴 release graph ${version}: the look before the cut failed: ${String(error).slice(0, 200)}`); }
    }
  }
  const outcome = await dispatchScheduledGraph({
    mode: 'live', version, now, hasRun, schedule, claimPath,
    red: async (_v, reason) => { incident(reason); },
    // RELEASE-CUT-TRIGGER-OWNER: this tick is the release manager's countdown executor (graphs/release-rocket · supervised by
    // loop:release-rocket) — a run it opens at the cut time is the release manager's, recorded as such.
    create: async (v, clock) => { createRun(stateRoot, { version: v, quick: true, clock, profile: 'quick-surgery', by: 'release-rocket' }, d.now()); },
  });
  if (outcome !== 'red') incident();
  // Creation remains due at cut. Report a late first observation even when this tick repaired it.
  if (!schedule || (outcome !== 'done' && outcome !== 'already-claimed')) return outcome;
  if (outcome === 'already-claimed' && loadRun(stateRoot, version)) return outcome;
  const cutAt = utcIso(schedule.cutAt);
  const graceMs = opsNumber('release-cadence.yaml#primary.no_run_grace_minutes', stateRoot) * 60_000;
  if (now.getTime() <= Date.parse(cutAt) + graceMs) return outcome;

  const reason = outcome === 'done'
    ? 'no run after cut grace period; created the missing run'
    : 'creation claim exists without a run after cut grace period; reconcile before retry';
  const alert = await claimScheduledGraphAction({
    path: claimPath, version, cutAt, phase: 'no-run-alert',
    run: async () => { d.post('OP', 'alert', `🔴 release graph ${version}: ${reason}`); },
  });
  return alert === 'done' ? 'red' : outcome;
}

export function registerGraphTick(
  graph: Command, deps: ReleaseGraphCliDeps, root: () => string, exec: (stateRoot: string) => ExecDeps,
): void {
  graph.command('tick').description('모든 런 한 틱(트리거 그래프 graphs/release-rocket/release-rocket.yaml 이 2분마다 부른다)')
    .option('--at <iso>', '가상 시각(그림자 전용)').option('--json')
    .action(async (o: { at?: string; json?: boolean }) => {
      try {
        const stateRoot = root();
        const d = exec(stateRoot);
        const config = deps.graphConfig ? deps.graphConfig() : (readConfig() as { release?: { graph?: { mode?: unknown; version?: unknown } } } | null)?.release?.graph;
        // Virtual-clock replays never create live runs or post live alerts.
        let scheduleOutcome = 'none';
        if (!o.at && config?.mode === 'live') {
          if (typeof config.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(config.version)) {
            d.post('OP', 'alert', `🔴 release graph: invalid configured live version ${String(config.version)}`);
            scheduleOutcome = 'red';
          } else scheduleOutcome = await scheduleGraphTick({ stateRoot, version: config.version, d, schedule: deps.schedule ?? (v => readSchedule(v)) });
        }
        const nowMs = d.now().getTime();
        const activeEntries: Array<{ version: string; state: RunState }> = [];
        for (const v of listRuns(stateRoot)) {
          const s = loadRun(stateRoot, v);
          const vd = virtualClock(d, v, o.at);
          // A finished run keeps ticking until publish + 4h so REL's later hand steps still land in the comparison table.
          if (!s) continue;
          const promotesShadow = vd.mode(s.version, s) === 'live' && hasWouldRunSteps(s);
          if (s.done && !promotesShadow && !hasPendingRehearsalNotices(stateRoot, v) && vd.now().getTime() > Date.parse(s.clock.publishAt) + 4 * 3600_000) continue;
          activeEntries.push({ version: v, state: s });
        }
        const liveMode = !o.at && config?.mode === 'live';
        const { liveEntries, shadowVersions } = liveMode
          ? splitLiveReleaseRuns(activeEntries, (v, state) => d.mode(v, state))
          : { liveEntries: [], shadowVersions: [] as string[] };
        const releaseSlots = !o.at ? liveReleaseSlots({ now: nowMs, stateRoot }) : null;
        const part = liveMode
          ? partitionReleaseRuns(liveEntries, releaseSlots?.cap ?? null, nowMs, d.planOptions)
          : { alwaysTick: [], admitted: activeEntries.map((e) => e.version), waiting: [] as string[] };
        const toTick = [...shadowVersions, ...part.alwaysTick, ...part.admitted];
        const results = [];
        for (const v of toTick) {
          results.push(await tickRelease(v, virtualClock(d, v, o.at)));
        }
        if (!o.at) {
          const signalNowMs = Math.max(nowMs, d.now().getTime());
          const signalEntries = liveMode ? liveEntries : activeEntries;
          const refreshed = signalEntries.map(({ version }) => ({ version, state: loadRun(stateRoot, version) })).filter((x): x is { version: string; state: RunState } => !!x.state);
          const waiting = new Set(part.waiting);
          const waitMinutes = liveEntries.filter(({ version }) => waiting.has(version)).flatMap(({ state }) => {
            const since = releaseRunnableSince(state, nowMs, d.planOptions);
            return since === null || since > nowMs ? [] : [(nowMs - since) / 60_000];
          });
          recordReleaseStageSignal(stateRoot, refreshed, part.waiting.length, releaseSlots?.cap ?? null, signalNowMs, waitMinutes);
        }
        mkdirSync(join(stateRoot, 'release-graph'), { recursive: true });
        // Goal file for the trigger registry (file-mtime): proves the tick ran this window.
        const runsNow = results.map(r => ({ version: r.version, mode: r.mode, events: r.events.length, done: r.done, hardStop: r.hardStop }));
        writeFileSync(join(stateRoot, 'release-graph', 'last-tick.json'), `${JSON.stringify({ at: d.now().toISOString(), runs: runsNow })}\n`);
        // RELEASE-AGENT-WOKEN-BY-CHANGE: last-tick.json is written at every tick (its time proves the tick ran, and the watchdog reads its age), so an
        // agent that wakes on it woke every two minutes for `runs: []` (456 of 456 rounds on 12-30). What the agent wakes on is this second file:
        // the same runs, written only when they differ from what is there.
        const changedFile = join(stateRoot, 'release-graph', RUNS_CHANGED_FILE), runsText = JSON.stringify(runsNow);
        let runsBefore: string | null = null;
        try { runsBefore = JSON.stringify((JSON.parse(readFileSync(changedFile, 'utf8')) as { runs?: unknown }).runs); } catch { /* not there yet, or unreadable: written now */ }
        if (runsBefore !== runsText) writeFileSync(changedFile, `${JSON.stringify({ at: d.now().toISOString(), runs: runsNow })}\n`);
        const beat = deps.heartbeat ?? (await import('../kit/heartbeat/index.js')).beatSafe;
        beat({ name: 'release-graph-tick', saw: results.length, everyMin: 5, last: d.now().toISOString() });
        out({ outcome: scheduleOutcome === 'red' ? 'red' : 'ok', ok: scheduleOutcome !== 'red', scheduleOutcome, runs: results.map(r => ({ version: r.version, mode: r.mode, events: r.events.map(e => `${e.kind}${e.step ? `:${e.step}` : ''}`), done: r.done, hardStop: r.hardStop })) }, o.json);
      } catch (e) { (deps.heartbeat ?? (await import('../kit/heartbeat/index.js')).beatSafe)({ name: 'release-graph-tick', saw: 0, everyMin: 5, err: e instanceof Error ? e.message : String(e) }); fail(e, o.json); }
    });
}
