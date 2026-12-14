// CAPACITY-GRAPH-SHED-STARVED (P0 · 12-14 14:2x KST): the spot door (guardian-spot-workers · start_rate.capacity_reserve) sat out four
// cron windows 04:27–04:57Z — each «cap-deferred», then coalesced by the next window — while msb1 dropped out at 04:31Z; the 05:07Z
// window waited 7 min on «start_rate.shed.max=6 reached (8 started in the window)» and the 05:15Z decision launched 7 spots.
// The capacity reserve only stepped around the ordinary share; a full total (shed · reflex-exempt starts count in it) refused it and
// the starvation force path (TRIGGER-ORDINARY-SHARE-STARVATION C3) excluded it.
// Replay on the shipped trigger-registry pack and the real tick (tickTriggers) with synthetic start rows from other processes filling
// the shed total in every 10-min window:
//   C1 — every spot window starts by one forced start (starved-force-start) · no spot window is coalesced
//   E1 — an ordinary row in the same full minutes still waits starved_after windows · force_max spent → the spot window defers
//        (retry-wait · the shed reason) · the minute's starts never pass shed.max ⊕ force_max
//   U1 — synthetic start rows (other processes) and the cron windows go through the registry's own tick entry point
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { claimLaunch, finishLaunch, launchKeyOf, listLaunches, parseRunTimeoutPolicy, recordForcedStart } from '../../../loops/trigger-launch.js';
import { listFires } from '../../../loops/trigger-ledger-read.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'CAPACITY-GRAPH-SHED-STARVED';
const spot = 'guardian-spot-workers';
const ordinary = 'sim-ordinary-late';
const minute = 60_000; // unit conversion for the simulated clock
const t0 = Date.parse('2026-12-14T04:27:00Z'); // the first coalesced spot window (cron 7-59/10)
const repo = resolve(import.meta.dir, '../../../..');
const windows = 6; // 04:27 → 05:17: the starved span plus the force_max edge

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: scene, title: 'Spot windows under a full shed total start by one forced start each; ordinary rows and force_max keep their bounds', async run(ctx) {
    const stateRoot = join(ctx.universeRoot, 'triggers');
    const root = join(ctx.universeRoot, 'install');
    mkdirSync(join(root, 'graphs/triggers'), { recursive: true });
    const policy = parseRunTimeoutPolicy(readFileSync(join(repo, 'graphs/policies/trigger-registry.yaml'), 'utf8'));
    const rate = policy.startRate!;
    const aging = rate.aging!;
    const shedMax = rate.shed!.max;
    let clock = t0 + (ctx.seed - 1) * windows * 10 * minute;
    let pid = 3000;
    const db = openTriggerRegistry(stateRoot);
    const deps: TriggerTickDeps = {
      now: () => new Date(clock), vars: { stateRoot, seatState: stateRoot },
      runGraph: async () => { throw new Error('expected detached launch'); },
      postCard: async () => 'card', scheduleAction: async () => {},
      launcher: {
        root, timeouts: policy, alive: () => true, stop: () => 'stopped',
        // an 18-core HQ over the shed line (12-14: load1 46–55 on 18 cores)
        load: () => ({ load1: (rate.shed!.load1PerCore + 0.1) * 18, ncpu: 18 }),
        start: async () => ({ pid: pid++, pidStartedAt: new Date(clock).toISOString() }),
      },
    };
    for (const graphId of [spot, ordinary]) {
      const file = `graphs/triggers/${graphId}.yaml`;
      writeFileSync(join(root, file), `graph_id: ${graphId}\n`);
      registerTrigger(db, { graphId, file, owner: 'SIM-OWNER', cron: '7-59/10 * * * *', timeZone: 'UTC',
        goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 45,
        maxAttempts: 1, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30 }, { now: new Date(clock - minute), packageRoot: root });
    }
    const goals = join(stateRoot, 'goals');
    mkdirSync(goals, { recursive: true });
    try {
      let spotStarts = 0; let forcedSpot = 0; let ordinaryFirst: number | null = null; let peak = 0;
      for (let w = 0; w < windows; w++) {
        const at = new Date(clock).toISOString();
        // other processes' starts in this minute (reflex-exempt bodies ⊕ supervisors) fill the shed total
        for (let i = 0; i < shedMax; i++) {
          const graphId = `sim-other-${i}`; const runId = launchKeyOf(graphId, at, 1);
          claimLaunch(db, { runId, graphId, window: at, attempt: 1, launchKey: runId, graphPath: join(root, 'graphs/triggers', `${spot}.yaml`),
            startedAt: at, timeoutSec: policy.defaultSec, inputJson: '{}' });
          finishLaunch(db, runId, 'done', at);
        }
        // E1: the last window already holds force_max forced starts (the bound is shared with ordinary forced starts)
        if (w === windows - 1) for (let i = 0; i < aging.forceMax; i++) recordForcedStart(db, `sim-forced-${i}`, `sim-forced-${i}`, at);
        const events = await tickTriggers(db, deps);
        if (events.some(e => e.event === 'launched' && e.graphId === spot)) spotStarts++;
        if (ordinaryFirst === null && events.some(e => e.event === 'launched' && e.graphId === ordinary)) ordinaryFirst = w;
        forcedSpot += events.filter(e => e.event === 'starved-force-start' && e.graphId === spot).length;
        peak = Math.max(peak, listLaunches(db).filter(row => row.startedAt === at).length);
        // the launched runs reach their goal (file-mtime) and finish inside the window
        for (const row of listLaunches(db).filter(r => r.startedAt === at && (r.graphId === spot || r.graphId === ordinary))) {
          const proof = join(goals, `${row.graphId}.json`);
          writeFileSync(proof, '{}'); utimesSync(proof, new Date(clock), new Date(clock));
          finishLaunch(db, row.runId, 'done', at);
        }
        clock += 10 * minute;
      }
      const fires = listFires(db, spot, 50);
      const last = fires.find(f => f.window === new Date(clock - 10 * minute).toISOString());
      const coalesced = fires.filter(f => f.status === 'stale-skipped').length;
      const measured = { spotStarts, forcedSpot, coalesced, ordinaryFirst, peak, lastStatus: last?.status ?? null, lastError: last?.error ?? null,
        shedMax, forceMax: aging.forceMax, starvedAfter: aging.starvedAfter };
      ctx.recorder.event('trigger.capacity-shed-starved', measured);
      const ok = spotStarts === windows - 1 && forcedSpot === windows - 1 && coalesced === 0
        && last?.status === 'retry-wait' && String(last.error).includes(`start_rate.shed.max=${shedMax} reached`)
        && ordinaryFirst !== null && ordinaryFirst >= aging.starvedAfter
        && peak <= shedMax + aging.forceMax;
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify(measured) };
    } finally { db.close(); }
  } },
];
