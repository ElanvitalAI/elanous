import { mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { resultFingerprint } from '../../../loops/trigger-memo.js';
import { finishLaunch } from '../../../loops/trigger-launch.js';
import { listFires, openTriggerRegistry, parseTriggerRegistryPolicy, registerTrigger, tickTriggers, triggerDeclDefaults,
  triggerRegistryPolicyPath, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

type Mode = 'predicate' | 'max-wait' | 'cron' | 'legacy-policy' | 'legacy-row' | 'predicate-failure';
const MINUTE = 60_000;
const stateChangeEveryMin = 2;

/** beforeTick: a test hook run before each minute's tick (graph edits, legacy rows) — the tick path itself is unchanged. */
export type MemoBeforeTick = (minute: number, world: { graphPath: string; db: ReturnType<typeof openTriggerRegistry>; graphMtime: Date }) => void;

export async function exerciseMemoFires(root: string, mode: Mode, durationMin: number, useShippedPolicy = false, beforeTick?: MemoBeforeTick, override?: TriggerDecl) {
  const stateRoot = join(root, 'state');
  const file = override?.file ?? 'graphs/triggers/sim-memo.yaml';
  mkdirSync(join(root, 'graphs/triggers'), { recursive: true });
  const start = Date.parse('2026-12-07T00:00:00Z');
  const graphId = basename(file, '.yaml');
  writeFileSync(join(root, file), `graph_id: ${graphId}\n`);
  utimesSync(join(root, file), new Date(start - MINUTE), new Date(start - MINUTE));
  const db = openTriggerRegistry(stateRoot, root);
  const stateFile = join(root, 'synthetic-state');
  const goalFile = join(root, 'goal');
  const policy = triggerDeclDefaults().memo;
  const memoPolicy = useShippedPolicy ? undefined : parseTriggerRegistryPolicy(
    readFileSync(triggerRegistryPolicyPath(), 'utf8').replace(/^  k: \d+$/m, '  k: 3')
      .replace(/^  skip_condition_fires: false$/m, `  skip_condition_fires: ${mode === 'legacy-policy'}`)).memo;
  const recipeNode = 'recipe';
  const fingerprint = resultFingerprint({ path: [recipeNode], nodes: [
    { nodeId: recipeNode, ok: true, exit: 0, executed: true, output: '{"outcome":"ok"}' },
  ] }, policy?.ignoreFields ?? new Set());
  const failed = mode === 'legacy-row' || mode === 'predicate-failure';
  const decl: TriggerDecl = {
    graphId, file, owner: 'SIM-OWNER', timeZone: 'UTC',
    ...(mode === 'cron' ? { cron: '*/2 * * * *' } : { condition: {
      predicate: { kind: 'state-changed', parts: [{ file: stateFile }] },
      cooldownMin: stateChangeEveryMin, maxWaitMin: stateChangeEveryMin, onMaxWait: 'fire',
    } }),
    goal: { kind: 'file-mtime', path: goalFile }, goalDeadlineMin: 5,
    maxAttempts: 2, backoffSec: [3600], cutoverAfter: 0, staleAfterMin: 10,
    ...(override ? { ...override, cron: '*/2 * * * *', timeZone: 'UTC', goal: { kind: 'file-mtime', path: goalFile } } : {}),
  };
  let clock = start;
  const now = () => new Date(clock);
  const deps: TriggerTickDeps = {
    now, vars: { stateRoot, seatState: root }, memoPolicy,
    runGraph: async () => { throw new Error('expected detached launch'); },
    postCard: async () => 'sim-card', scheduleAction: async () => {},
    probes: { now, mtimeMs: path => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? null,
      watch: async () => null, readJson: () => null, readLines: () => [], cells: async () => [],
      idleSeats: async () => [], landedCount: async () => 0, handsUpCount: async () => 0,
      publishedVersions: async () => [], installedVersion: async () => null },
    launcher: {
      root, timeouts: { defaultSec: 120, perGraph: {}, lagWarnSec: 60, deferSec: 30, hqMax: 12 },
      start: async launch => {
        writeFileSync(goalFile, 'done');
        utimesSync(goalFile, now(), now());
        finishLaunch(db, launch.runId, failed ? 'failed' : 'done', now().toISOString(), null, fingerprint);
        // Recreate an in-flight fire row written before causes were recorded.
        if (mode === 'legacy-row' && clock === start + 4 * MINUTE) {
          db.query('UPDATE graph_trigger_fires SET cause = NULL WHERE run_id = ?').run(launch.runId);
        }
        return { pid: 1, pidStartedAt: now().toISOString() };
      },
      alive: () => false, stop: () => 'stopped',
    },
  };
  const changes: string[] = [];
  const ticks: Awaited<ReturnType<typeof tickTriggers>> = [];
  try {
    registerTrigger(db, decl, { now: now(), packageRoot: root });
    for (let minute = 0; minute <= durationMin; minute++) {
      clock = start + minute * MINUTE;
      if (minute === 0 || (mode !== 'max-wait' && mode !== 'cron' && minute % stateChangeEveryMin === 0)) {
        writeFileSync(stateFile, String(minute));
        utimesSync(stateFile, now(), now());
        changes.push(now().toISOString());
      }
      beforeTick?.(minute, { graphPath: join(root, file), db, graphMtime: new Date(start - MINUTE) });
      ticks.push(...await tickTriggers(db, deps));
    }
    const fired = ticks.filter(event => event.event === 'fired');
    return { fired, skipped: ticks.filter(event => event.event === 'memo-skipped'),
      alarms: ticks.filter(event => event.event === 'outcome-alarm'),
      rows: listFires(db, decl.graphId), changes };
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'LOOP-MEMO-SKIP-CONDITION-FIRES',
  title: 'Predicate fires bypass repeated-output memo',
  async run(ctx) {
    const run = (mode: Mode, duration: number, shipped = false) =>
      exerciseMemoFires(join(ctx.universeRoot, mode), mode, duration, shipped);
    const changing = await run('predicate', 30, true);
    const unchanged = await run('max-wait', 6);
    const optIn = await run('legacy-policy', 6);
    const legacy = await run('legacy-row', 4);
    const delays = changing.fired.map((fire, i) => Date.parse(fire.window ?? '') - Date.parse(changing.changes[i] ?? ''));
    const actual = {
      fired: changing.fired.length, skips: changing.skipped.length,
      withinCooldown: delays.every(delay => delay >= 0 && delay <= stateChangeEveryMin * MINUTE),
      causesRecorded: changing.rows.every(row => row.cause === 'predicate'),
      unchanged: unchanged.skipped.map(event => event.cause),
      optIn: optIn.skipped.map(event => event.cause),
      legacyAlarms: legacy.alarms.map(event => event.cause),
    };
    ctx.recorder.event('loop.memo-condition-fires', { ...actual, delays });
    const ok = actual.fired === 16 && actual.skips === 0 && actual.withinCooldown && actual.causesRecorded
      && actual.unchanged.join(',') === 'max-wait' && actual.optIn.join(',') === 'predicate' && actual.legacyAlarms.join(',') === 'max-wait';
    return ok ? { ok: true } : { ok: false, reason: 'Unexpected memo or firing behavior', diff: JSON.stringify(actual) };
  },
}];
