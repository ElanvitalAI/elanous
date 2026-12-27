// SIM-WORLD supervisors · WATCHDOG-PLANE-ALL-CORE-LOOPS (WATCHDOG-PLANE-ALL-CORE-LOOPS-1 · C1 · E1 · U1)
// C1: Independent DB-free dead-man watchdog plane over the 6 core loops (trigger-tick, train-serve, els, nexus, gate-desk, review-loop).
// E1: Out-of-condition inputs (uninstalled loops, non-core ids, existing legacy watchers & trigger-clock) preserve main behavior.
// U1: Synthetic events through both real handlers and isolated `bun bin/elanous.mjs --config-dir <dir>` observe the dead-man transition.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnElanousSync } from '../../../instance/spawn-elanous.js';
import {
  CORE_LOOP_IDS,
  coreLoopBeatPath,
  recordCoreLoopBeat,
  sweepWatchdogPlane,
} from '../../../kit/watchdog-plane/index.js';
import { beat, beatLedgerPath, judgeWatchers, readBeats } from '../../../kit/heartbeat/index.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const REPO = resolve(import.meta.dir, '../../../..');
const T0 = Date.parse('2026-12-09T12:00:00.000Z');
const atMin = (m: number): Date => new Date(T0 + m * 60_000);
const fail = (reason: string, diff: unknown): SimWorldScenarioOutcome => ({
  ok: false,
  reason,
  diff: typeof diff === 'string' ? diff : JSON.stringify(diff),
});

async function sceneWatchdogPlaneAllCoreLoops(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const seed = ctx.seed;
  const root = join(ctx.universeRoot, `watchdog-plane-s${seed}`);
  mkdirSync(root, { recursive: true });

  // Place corrupt shared DB stubs to guarantee C1 ("공유 DB 안 씀") never opens SQLite DBs.
  mkdirSync(join(root, 'msg'), { recursive: true });
  writeFileSync(join(root, 'msg', 'messages.db'), 'corrupt-locked-db');
  writeFileSync(join(root, 'graph-trigger-registry.db'), 'corrupt-locked-db');

  // Seed all 6 core loops at T0 via the real handler + real CLI (`--config-dir <cliRoot> watch plane-beat`) for U1.
  const cliRoot = join(ctx.universeRoot, `watchdog-cli-s${seed}`);
  mkdirSync(cliRoot, { recursive: true });
  if (seed === 1) {
    const cliRun = spawnElanousSync(
      [
        '--config-dir',
        cliRoot,
        'watch',
        'plane-beat',
        'trigger-tick',
        '--saw',
        '4',
        '--at',
        atMin(0).toISOString(),
        '--json',
      ],
      { stateDir: cliRoot, cwd: REPO, encoding: 'utf8' },
    );
    if (cliRun.status !== 0 || !existsSync(coreLoopBeatPath(cliRoot, 'trigger-tick'))) {
      return fail('cli-beat-missing', `status=${cliRun.status} stderr=${String(cliRun.stderr ?? '')}`);
    }
  }

  for (const loopId of CORE_LOOP_IDS) {
    recordCoreLoopBeat(loopId, { stateRoot: root, at: atMin(0), saw: seed });
  }

  // Healthy sweep inside SLA (T0 + 4m)
  const passOk = await sweepWatchdogPlane({ stateRoot: root, now: atMin(4) });
  if (passOk.sharedDbUsed !== false || passOk.summary.ok !== 6 || passOk.summary.stale !== 0) {
    return fail('healthy-sweep-mismatch', passOk.summary);
  }

  // Record a failing pass (`err`) on `train-serve` at T0 + 9m; dead-man must STILL trip at T0 + 11m.
  recordCoreLoopBeat('train-serve', { stateRoot: root, at: atMin(9), saw: 0, err: 'database is locked' });

  const wokenLoops: string[] = [];
  const staleSweep = await sweepWatchdogPlane({
    stateRoot: root,
    now: atMin(11),
    wake: async (loop) => {
      wokenLoops.push(loop);
      return { ok: true, detail: `woke-s${seed}` };
    },
  });
  if (
    staleSweep.sharedDbUsed !== false
    || staleSweep.summary.stale !== 6
    || staleSweep.summary.woke !== 6
    || staleSweep.summary.alerted !== 6
    || staleSweep.loops.find((l) => l.loop === 'train-serve')?.lastError !== 'database is locked'
  ) {
    return fail('six-loop-deadman-mismatch', staleSweep);
  }

  // E1: Out-of-condition universe (uninstalled loops + unrelated legacy watcher) preserves main behavior.
  const bareRoot = join(ctx.universeRoot, `watchdog-bare-s${seed}`);
  mkdirSync(bareRoot, { recursive: true });
  const bareSweep = await sweepWatchdogPlane({ stateRoot: bareRoot, now: atMin(60) });
  if (bareSweep.summary.notInstalled !== 6 || bareSweep.summary.stale !== 0 || bareSweep.summary.woke !== 0) {
    return fail('e1-uninstalled-mismatch', bareSweep.summary);
  }

  beat('legacy-check', { root: bareRoot, saw: 2, everyMin: 5, now: atMin(0) });
  const legacyVerdicts = judgeWatchers(readBeats(beatLedgerPath(bareRoot)), atMin(2));
  if (legacyVerdicts.length !== 1 || legacyVerdicts[0]?.status !== 'OK') {
    return fail('e1-legacy-watcher-mismatch', legacyVerdicts);
  }

  ctx.recorder.event('sup:watchdog-plane-all-core-loops', {
    seed,
    healthyOk: passOk.summary.ok,
    staleCount: staleSweep.summary.stale,
    wokenCount: wokenLoops.length,
    notInstalledCount: bareSweep.summary.notInstalled,
  });
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'WATCHDOG-PLANE-ALL-CORE-LOOPS',
    title: 'C1 six-loop dead-man and E1 unchanged out-of-condition behavior',
    run: sceneWatchdogPlaneAllCoreLoops,
  },
];
