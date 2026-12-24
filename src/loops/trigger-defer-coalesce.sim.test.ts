// TRIGGER-DEFER-COALESCE (12-09 12:5x KST · P0). HQ measured: 544 cap-deferred retry-wait rows (gate-desk 14 · steward-mail 14,
// back to 12-08 15:48) never aged out — a deferred window keeps its attempt — and every full pass re-admitted each one, so the
// pass took ~4 min, gate-desk (cooldown 0) ran once per ~4 min and the pregate desk sat at queue 86 · running 0. Own literals ·
// fake launcher (no real processes):
//   · cap full for five minutes → one cap-deferred window per graph stays; older ones are `stale-skipped` once, never replayed
//   · reserved graph deferred while its slot is held → the tick right after the slot frees launches exactly one run (newest window)
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listLaunches, type RunTimeoutPolicy } from './trigger-launch.js';
import { listFires, openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from './trigger-registry.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const MIN = 60_000; // 출처: #44622 — one minute in ms (the scenario clock unit, not a bound)
const T0 = Date.parse('2026-12-09T03:00:00Z'); // virtual clock origin
const DESK = 'sim-gate-desk';
const HOLD = 'sim-land-graph';
/** Two total slots: one ordinary and one reserved for the desk and land body (carve, #44577). */
const POLICY: RunTimeoutPolicy = { defaultSec: 3600, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 2,
  reserve: { slots: 1, graphs: [DESK, HOLD], lagMin: 600, shedMax: 1, cardTo: 'SIM-GUARDIAN' } };

function decl(graphId: string, cron: string): TriggerDecl {
  return { graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM-OWNER', cron, timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 60, maxAttempts: 3, backoffSec: [30],
    cutoverAfter: 0, staleAfterMin: 120 };
}

function world(ids: readonly string[]) {
  const base = mkdtempSync(join(tmpdir(), 'tdc-')); dirs.push(base);
  const root = join(base, 'versions', 'sim', 'graphs', 'triggers');
  mkdirSync(root, { recursive: true });
  for (const id of ids) writeFileSync(join(root, `${id}.yaml`), `graph_id: ${id}\n`);
  const stateRoot = join(base, 'state');
  const db = openTriggerRegistry(stateRoot);
  let clock = T0;
  let nextPid = 7000;
  const alive = new Map<string, number>();
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot, seatState: base },
    runGraph: async () => { throw new Error('unexpected in-process run'); },
    postCard: async () => 'card',
    scheduleAction: async () => {},
    launcher: {
      root: join(base, 'versions', 'sim'), timeouts: POLICY,
      start: async l => { const pid = nextPid++; alive.set(l.graphId, pid); return { pid, pidStartedAt: new Date(clock).toISOString() }; },
      alive: pid => [...alive.values()].includes(pid),
      stop: pid => { for (const [g, p] of alive) if (p === pid) alive.delete(g); return `stopped pid ${pid}`; },
    },
  };
  return { db, deps, free: (graphId: string) => alive.delete(graphId), advance: (ms: number) => { clock += ms; } };
}

const waiting = (db: ReturnType<typeof openTriggerRegistry>, graphId: string) => listFires(db, graphId, 50).filter(f => f.status === 'retry-wait');

test('cap full for five minutes → one cap-deferred window per graph waits; older ones are stale-skipped once, never replayed', async () => {
  const w = world(['low-a', 'low-b']);
  try {
    registerTrigger(w.db, decl('low-a', '0 * * * *'), { now: new Date(T0 - MIN) });
    await tickTriggers(w.db, w.deps); // low-a fills hq_max 1 and stays alive
    registerTrigger(w.db, decl('low-b', '* * * * *'), { now: new Date(T0 - MIN) });
    for (let i = 0; i < 5; i++) { await tickTriggers(w.db, w.deps); w.advance(MIN); }
    await tickTriggers(w.db, w.deps);
    const fires = listFires(w.db, 'low-b', 50);
    expect(waiting(w.db, "low-b").length).toBe(1); // before the fix: 6 windows, each re-admitted every pass
    expect(waiting(w.db, 'low-b')[0]!.window).toBe(fires.map(f => f.window).sort().at(-1)!);
    expect(fires.filter(f => f.status === 'stale-skipped').length).toBe(5);
    expect(fires.filter(f => f.status === 'stale-skipped').every(f => String(f.error).startsWith('coalesced: cap-deferred'))).toBe(true);
    // a coalesced window is final: the next pass neither re-opens nor launches it
    await tickTriggers(w.db, w.deps);
    expect(listFires(w.db, 'low-b', 50).filter(f => f.status === 'stale-skipped').length).toBe(5);
    expect(listLaunches(w.db).filter(l => l.graphId === 'low-b').length).toBe(0);
  } finally { w.db.close(); }
});

test('reserved desk deferred while its slot is held → the tick right after the slot frees launches exactly one desk run', async () => {
  const w = world([DESK, HOLD, 'low-a']);
  try {
    registerTrigger(w.db, decl(HOLD, '0 * * * *'), { now: new Date(T0 - MIN) });
    registerTrigger(w.db, decl('low-a', '0 * * * *'), { now: new Date(T0 - MIN) });
    await tickTriggers(w.db, w.deps); // the land body takes the one reserved slot · low-a the one shared slot
    expect(listLaunches(w.db).map(l => l.graphId).sort()).toEqual([HOLD, 'low-a'].sort());
    registerTrigger(w.db, decl(DESK, '* * * * *'), { now: new Date(T0 - MIN) });
    await tickTriggers(w.db, w.deps); // reserve and cap both full · the desk defers
    for (let i = 0; i < 3; i++) { w.advance(MIN); await tickTriggers(w.db, w.deps); }
    expect(waiting(w.db, DESK).length).toBe(1);
    expect(listLaunches(w.db).filter(l => l.graphId === DESK).length).toBe(0);
    w.free(HOLD); // the land body ends
    const events = await tickTriggers(w.db, w.deps); // same minute: no new window, only the waiting one
    const launched = events.filter(e => e.graphId === DESK && e.event === 'launched');
    expect(launched.length).toBe(1);
    expect(launched[0]!.window).toBe(listFires(w.db, DESK, 50).map(f => f.window).sort().at(-1)!);
    expect(waiting(w.db, DESK).length).toBe(0);
  } finally { w.db.close(); }
});
