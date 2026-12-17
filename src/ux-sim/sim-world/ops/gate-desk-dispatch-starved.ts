// GATE-DESK-DISPATCH-STARVED (OP P0 · 12-11 12:4x KST). Replay of 12-11 12:00–12:38 KST (03:00–03:38Z): the start gate
// admitted the reflex desk pass in the ordinary share, and a pass starts the supervisor reserve first — 10 reserve starts
// every 2-min tick filled that share, so gate-desk sat «start_rate.max − supervisor_max reached» and made 0 desk passes.
// Drives the real tick (tickTriggers) and the real pack reader (parseRunTimeoutPolicy) against a fake launcher. No product
// value is read back as the expectation: every bound below is a scene literal.
//   C1 — reflex_lane.start_rate_exempt true → the desk pass starts on every tick (start_rate delay 0) and stays bounded by
//        reflex_lane.max (a full lane defers on that cap, not on the start gate)
//   E1 — the same replay with the key absent → the desk pass starts 0 of 20 ticks, deferred on the start gate
//   E2 — a think-lane ordinary trigger in the exempt scene still defers on the start gate
//   E5 — host shedding (load1/core over the shed line) still starts the reflex desk pass; a think ordinary run does not
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseRunTimeoutPolicy, type RunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'GATE-DESK-DISPATCH-STARVED';
const desk = 'sim-gate-desk';
const ordinary = 'sim-ordinary-cron';
const minute = 60_000; // one minute on the scenario clock
const t0 = Date.parse('2026-12-11T03:00:00Z'); // 12:00 KST — the replayed window start
const ticks = 20; // 03:00Z → 03:38Z every 2 min
const reserveCount = 10; // 12-11 03:10–03:40Z measured 8–11 starts per 2-min tick, mostly reserve graphs
const sups = Array.from({ length: reserveCount }, (_, i) => `sim-sup-${String(i).padStart(2, '0')}`);
const repo = resolve(import.meta.dir, '../../../..');

/** The incident's start gate, as scene literals (not read back from the pack under test). */
const windowSec = 60;
const startMax = 12;
const supervisorMax = 4;
const shedLoad1PerCore = 3;
const shedMax = 2;
const reflexMax = 2;
const hqMax = 100; // not the binding limit of this replay — only the start gate is

function pack(exempt: boolean, reflexOpen = 7): RunTimeoutPolicy {
  return {
    defaultSec: 3600, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax,
    reserve: { slots: 8, graphs: sups, lagMin: 600, shedMax: 2, cardTo: 'SIM-GUARDIAN', mode: 'carve' },
    reflex: { max: reflexOpen, runTimeoutSec: 240, ...(exempt ? { startRateExempt: true } : {}) },
    startRate: { windowSec, max: startMax, supervisorMax, shed: { load1PerCore: shedLoad1PerCore, max: shedMax } },
  };
}

function decl(graphId: string, lane?: 'reflex'): TriggerDecl {
  return {
    graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM-OWNER', cron: '*/2 * * * *', timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 60,
    maxAttempts: 3, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30, ...(lane ? { lane } : {}),
  };
}

interface Replay {
  readonly desk: number;
  readonly ordinary: number;
  readonly reserve: number;
  readonly deskWhy: readonly string[];
  readonly ordinaryWhy: readonly string[];
}

async function replay(root: string, stateRoot: string, policy: RunTimeoutPolicy, extra: { id: string; lane?: 'reflex' }[] = [], load = { load1: 1, ncpu: 18 }, holdOpen = false, nTicks = ticks): Promise<Replay> {
  const graphs = join(root, 'graphs', 'triggers');
  mkdirSync(graphs, { recursive: true });
  const all: { id: string; lane?: 'reflex' }[] = [...sups.map(id => ({ id })), { id: desk, lane: 'reflex' as const }, ...extra];
  for (const { id } of all) writeFileSync(join(graphs, `${id}.yaml`), `graph_id: ${id}\n`);
  const db = openTriggerRegistry(stateRoot);
  let clock = t0;
  let nextPid = 5000;
  const alive = new Set<number>();
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot, seatState: root },
    runGraph: async () => { throw new Error('unexpected in-process run'); },
    postCard: async () => 'card', scheduleAction: async () => {},
    launcher: {
      root, timeouts: policy,
      start: async () => { const pid = nextPid++; alive.add(pid); return { pid, pidStartedAt: new Date(clock).toISOString() }; },
      alive: pid => alive.has(pid),
      stop: pid => { alive.delete(pid); return `stopped pid ${pid}`; },
      ledgerStatus: () => 'done',
      load: () => load,
    },
  };
  for (const { id, lane } of all) registerTrigger(db, decl(id, lane), { now: new Date(t0 - minute) });
  const goals = join(stateRoot, 'goals');
  mkdirSync(goals, { recursive: true });
  const launched = new Map<string, number>();
  const deskWhy: string[] = [];
  const ordinaryWhy: string[] = [];
  try {
    for (let i = 0; i < nTicks; i++) {
      const events = [];
      for (const s of sups) events.push(...await tickTriggers(db, deps, { only: s }));
      events.push(...await tickTriggers(db, deps));
      for (const e of events) {
        if (e.event === 'launched') launched.set(e.graphId, (launched.get(e.graphId) ?? 0) + 1);
        if (e.event === 'deferred' && e.graphId === desk) deskWhy.push(String(e.detail));
        if (e.event === 'deferred' && e.graphId === ordinary) ordinaryWhy.push(String(e.detail));
      }
      // A full reflex lane is the open-run bound: those runs stay alive. Every other replay finishes, as a desk pass does.
      if (!holdOpen) {
        alive.clear();
        for (const { id } of all) {
          const f = join(goals, `${id}.json`);
          writeFileSync(f, '{}');
          utimesSync(f, new Date(clock + 1000), new Date(clock + 1000));
        }
      }
      clock += 2 * minute;
    }
    return {
      desk: launched.get(desk) ?? 0,
      ordinary: launched.get(ordinary) ?? 0,
      reserve: sups.filter(s => launched.get(s) === nTicks).length,
      deskWhy, ordinaryWhy,
    };
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: scene,
    title: 'reflex_lane.start_rate_exempt: gate-desk fires have zero start_rate delay while the think lane still waits',
    async run(ctx) {
      const shipped = parseRunTimeoutPolicy(readFileSync(join(repo, 'graphs/policies/trigger-registry.yaml'), 'utf8'));
      const root = join(ctx.universeRoot, 'install');
      const old = await replay(join(root, 'old'), join(ctx.universeRoot, 'state-old'), pack(false));
      const fresh = await replay(join(root, 'new'), join(ctx.universeRoot, 'state-new'), pack(true), [{ id: ordinary }]);
      const shed = await replay(join(root, 'shed'), join(ctx.universeRoot, 'state-shed'), pack(true), [{ id: ordinary }], { load1: 90, ncpu: 18 });
      const laneTicks = 3; // one tick fills the lane; the next two must defer on it (the open-run bound, not the 20-tick incident)
      const full = await replay(join(root, 'full'), join(ctx.universeRoot, 'state-full'), pack(true, reflexMax), [
        { id: 'sim-sensor-0', lane: 'reflex' }, { id: 'sim-sensor-1', lane: 'reflex' }, { id: 'sim-sensor-2', lane: 'reflex' },
      ], { load1: 1, ncpu: 18 }, true, laneTicks);
      const startRateDelay = fresh.deskWhy.filter(d => d.includes('start_rate')).length;
      const laneBound = full.deskWhy.filter(d => d.includes(`reflex_lane.max=${reflexMax} reached`)).length;
      const laneStartRate = full.deskWhy.filter(d => d.includes('start_rate')).length;
      const measured = {
        shippedExempt: shipped.reflex?.startRateExempt === true,
        oldDesk: old.desk,
        oldReserve: old.reserve,
        oldStartRate: old.deskWhy.filter(d => d.includes(`start_rate.max=${startMax} − supervisor_max ${supervisorMax} reached (${reserveCount} started in the window)`)).length,
        newDesk: fresh.desk,
        newReserve: fresh.reserve,
        startRateDelay,
        ordinaryStarts: fresh.ordinary,
        ordinaryStartRate: fresh.ordinaryWhy.filter(d => d.includes('supervisor_max')).length,
        shedDesk: shed.desk,
        shedOrdinary: shed.ordinary,
        shedReserve: shed.reserve,
        fullDesk: full.desk,
        laneBound,
        laneStartRate,
      };
      ctx.recorder.event('trigger.gate-desk-dispatch-starved', measured);
      ctx.recorder.event('simkit.metric', { tasks: ticks, completed: fresh.desk, hints: 0, calls: ticks, costUsd: 0, timeMs: 0 });
      // C1: exempt desk starts every tick, zero start_rate deferrals, and a full reflex lane still bounds it.
      // The first tick fills reflex_lane.max (the desk may be one of those open runs). Every later tick defers on that cap, never on start_rate.
      const c1 = shipped.reflex?.startRateExempt === true && fresh.desk === ticks && startRateDelay === 0 && fresh.reserve === reserveCount
        && full.desk <= reflexMax && laneBound >= laneTicks - 1 && laneStartRate === 0;
      // E1: key absent replays the incident — 0 of 20 desk passes, every tick deferred on the start gate, reserve never waits.
      const e1 = old.desk === 0 && old.deskWhy.length >= ticks && old.reserve === reserveCount
        && old.deskWhy.every(d => d.includes(`start_rate.max=${startMax} − supervisor_max ${supervisorMax} reached (${reserveCount} started in the window)`));
      // E2: the think-lane ordinary trigger in the same scene still defers on the start gate.
      const e2 = fresh.ordinary === 0 && fresh.ordinaryWhy.length >= ticks
        && fresh.ordinaryWhy.every(d => d.includes(`supervisor_max ${supervisorMax} reached`));
      // E5: shedding still starts the reflex desk pass; the think ordinary run stops at the shed line (reserve takes both shed slots).
      const e5 = shed.desk === ticks && shed.ordinary === 0 && shed.reserve === shedMax;
      const ok = c1 && e1 && e2 && e5;
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ c1, e1, e2, e5, measured }) };
    },
  },
];
