// TRIGGER-START-RATE-DEFERS-GATE-DESK. Replay of 12-18: gate-desk-agent is a supervisor tick, so it waited in the
// supervisor start share behind the other supervisors and fired once every 6–10 min. Desk and train first attempts
// now take that share first. The share does not grow. Drives the real tick and the real pack reader.
//   C1 — with priority_reserve the desk starts on every tick while the other supervisors fill the rest of the share
//   E1 — the same replay without the key defers the desk on supervisor_max
//   E2 — an ordinary trigger in the same scene still defers; a second desk attempt is not priority
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseRunTimeoutPolicy, type RunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from '../../../loops/trigger-registry.js';
import type { SimWorldScenario } from '../types.js';

const scene = 'GOAL-TRIGGER-START-RATE-DEFERS-GATE-DESK-PROOF';
const desk = 'gate-desk-agent';
const train = 'train-manager-agent';
const land = 'land-graph';
const ordinary = 'sim-ordinary-cron';
const minute = 60_000;
const t0 = Date.parse('2026-12-18T03:00:00Z');
const ticks = 8;
const otherCount = 5;
const others = Array.from({ length: otherCount }, (_, i) => `sim-sup-${String(i).padStart(2, '0')}`);
const repo = resolve(import.meta.dir, '../../../..');
const windowSec = 60;
const startMax = 8;
const supervisorMax = 5;
const hqMax = 100;

function pack(priority: boolean): RunTimeoutPolicy {
  return {
    defaultSec: 3600, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax,
    reserve: { slots: 8, graphs: [...others, desk, train, land], lagMin: 600, shedMax: 2, cardTo: 'SIM-GUARDIAN', mode: 'partition' },
    startRate: {
      windowSec, max: startMax, supervisorMax, partition: true,
      ...(priority ? { priorityReserve: [desk, train, land] } : {}),
    },
  };
}

function decl(graphId: string): TriggerDecl {
  return {
    graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM-OWNER', cron: '*/2 * * * *', timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 60,
    maxAttempts: 3, backoffSec: [30], cutoverAfter: 0, staleAfterMin: 30,
  };
}

interface Replay {
  readonly desk: number;
  readonly train: number;
  readonly land: number;
  readonly ordinary: number;
  readonly others: number;
  readonly deskWhy: readonly string[];
  readonly ordinaryWhy: readonly string[];
}

async function replay(root: string, stateRoot: string, policy: RunTimeoutPolicy): Promise<Replay> {
  const graphs = join(root, 'graphs', 'triggers');
  mkdirSync(graphs, { recursive: true });
  const ids = [...others, desk, train, land, ordinary];
  for (const id of ids) writeFileSync(join(graphs, `${id}.yaml`), `graph_id: ${id}\n`);
  const db = openTriggerRegistry(stateRoot);
  let clock = t0;
  let nextPid = 7000;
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
      load: () => ({ load1: 1, ncpu: 18 }),
    },
  };
  for (const id of ids) registerTrigger(db, decl(id), { now: new Date(t0 - minute) });
  const goals = join(stateRoot, 'goals');
  mkdirSync(goals, { recursive: true });
  const launched = new Map<string, number>();
  const deskWhy: string[] = [];
  const ordinaryWhy: string[] = [];
  try {
    for (let i = 0; i < ticks; i++) {
      const events = [];
      for (const id of others) events.push(...await tickTriggers(db, deps, { only: id }));
      events.push(...await tickTriggers(db, deps));
      for (const e of events) {
        if (e.event === 'launched') launched.set(e.graphId, (launched.get(e.graphId) ?? 0) + 1);
        if (e.event === 'deferred' && e.graphId === desk) deskWhy.push(String(e.detail));
        if (e.event === 'deferred' && e.graphId === ordinary) ordinaryWhy.push(String(e.detail));
      }
      alive.clear();
      for (const id of ids) {
        const f = join(goals, `${id}.json`);
        writeFileSync(f, '{}');
        utimesSync(f, new Date(clock + 1000), new Date(clock + 1000));
      }
      clock += 2 * minute;
    }
    return {
      desk: launched.get(desk) ?? 0,
      train: launched.get(train) ?? 0,
      land: launched.get(land) ?? 0,
      ordinary: launched.get(ordinary) ?? 0,
      others: others.filter(id => launched.get(id) === ticks).length,
      deskWhy, ordinaryWhy,
    };
  } finally { db.close(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: scene,
    title: 'priority_reserve: desk and train start inside a full supervisor start share',
    async run(ctx) {
      const shipped = parseRunTimeoutPolicy(readFileSync(join(repo, 'graphs/policies/trigger-registry.yaml'), 'utf8'));
      const root = join(ctx.universeRoot, 'install');
      const old = await replay(join(root, 'old'), join(ctx.universeRoot, 'state-old'), pack(false));
      const fresh = await replay(join(root, 'new'), join(ctx.universeRoot, 'state-new'), pack(true));
      const listed = shipped.startRate?.priorityReserve ?? [];
      const measured = {
        shipped: listed.includes(desk) && listed.includes(train) && listed.includes(land),
        oldDesk: old.desk, oldOthers: old.others,
        newDesk: fresh.desk, newTrain: fresh.train, newLand: fresh.land,
        newOthers: fresh.others, ordinary: fresh.ordinary,
        deskWhy: fresh.deskWhy.length, ordinaryWhy: fresh.ordinaryWhy.length,
      };
      ctx.recorder.event('trigger.start-rate-defers-gate-desk', measured);
      ctx.recorder.event('simkit.metric', { tasks: ticks, completed: fresh.desk, hints: 0, calls: ticks, costUsd: 0, timeMs: 0 });
      // The three priority graphs start every tick. The other supervisors keep the two seats left in the share.
      // The ordinary graph uses the ordinary share (start max − supervisor max) and is not a priority start.
      const c1 = measured.shipped && fresh.desk === ticks && fresh.train === ticks && fresh.land === ticks
        && fresh.deskWhy.length === 0 && fresh.others === supervisorMax - 3;
      const e1 = old.desk === 0 && old.deskWhy.length >= ticks
        && old.deskWhy.every(d => d.includes('supervisor_max')) && old.others === supervisorMax;
      const e2 = fresh.ordinary === ticks && fresh.ordinaryWhy.length === 0 && fresh.others < old.others;
      const ok = c1 && e1 && e2;
      return ok ? { ok: true } : { ok: false, diff: JSON.stringify({ c1, e1, e2, measured }) };
    },
  },
];
