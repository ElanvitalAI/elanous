// TRIGGER-RETRY-NO-RESLOT (12-10 bottleneck-doctor): a failed window of a reserved graph retries on the ordinary share.
// Its first attempt still takes the supervisor reserve. Policy numbers stay in trigger-registry.yaml; this scene uses its own
// literals and a fake launcher (no real processes). Done-when: an always-failing reserved graph does not re-take a reserve slot
// on retry, so another reserved graph gets that slot in the same window.
import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MINUTE_MS as MIN } from '../kit/kpi/index.js';
import { admitLaunch, listLaunches, type RunTimeoutPolicy } from './trigger-launch.js';
import { openTriggerRegistry, registerTrigger, tickTriggers, type TriggerDecl, type TriggerTickDeps } from './trigger-registry.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const T0 = Date.parse('2026-12-10T00:00:00Z');
const FAIL = 'sim-always-fail';
const HEALTHY = ['sim-healthy-a', 'sim-healthy-b'];
/** Test-owned policy: shared cap 3 · one reserved supervisor slot · carve. */
const POLICY: RunTimeoutPolicy = { defaultSec: 3600, perGraph: {}, lagWarnSec: 120, deferSec: 30, hqMax: 3,
  reserve: { slots: 1, graphs: [FAIL, ...HEALTHY], lagMin: 20, shedMax: 2, cardTo: 'SIM-GUARDIAN', mode: 'carve' } };

function decl(graphId: string): TriggerDecl {
  return { graphId, file: `graphs/triggers/${graphId}.yaml`, owner: 'SIM-OWNER', cron: '0 * * * *', timeZone: 'UTC',
    goal: { kind: 'file-mtime', path: `{stateRoot}/goals/${graphId}.json` }, goalDeadlineMin: 60, maxAttempts: 3, backoffSec: [30],
    cutoverAfter: 0, staleAfterMin: 120 };
}

function world() {
  const base = mkdtempSync(join(tmpdir(), 'tnr-')); dirs.push(base);
  const root = join(base, 'versions', 'sim', 'graphs', 'triggers');
  mkdirSync(root, { recursive: true });
  for (const id of [FAIL, ...HEALTHY]) writeFileSync(join(root, `${id}.yaml`), `graph_id: ${id}\n`);
  const stateRoot = join(base, 'state');
  const db = openTriggerRegistry(stateRoot);
  let clock = T0;
  let nextPid = 7000;
  const alive = new Set<number>();
  const deps: TriggerTickDeps = {
    now: () => new Date(clock), vars: { stateRoot, seatState: base },
    runGraph: async () => { throw new Error('unexpected in-process run'); },
    postCard: async () => 'card',
    scheduleAction: async () => {},
    launcher: {
      root: join(base, 'versions', 'sim'), timeouts: POLICY,
      start: async (row) => {
        if (row.graphId === FAIL) throw new Error('always fails');
        const pid = nextPid++; alive.add(pid); return { pid, pidStartedAt: new Date(clock).toISOString() };
      },
      alive: pid => alive.has(pid),
      stop: pid => { alive.delete(pid); return `stopped pid ${pid}`; },
    },
  };
  return { db, deps, advance: (ms: number) => { clock += ms; } };
}

test('a retry of a failed reserved window is ordinary: it does not re-take the reserve, so a healthy reserved graph gets the slot', async () => {
  const w = world();
  try {
    registerTrigger(w.db, decl(FAIL), { now: new Date(T0 - MIN) });
    const first = await tickTriggers(w.db, w.deps);
    expect(first.find(e => e.graphId === FAIL && e.event === 'launched')).toBeUndefined();
    expect(first.find(e => e.graphId === FAIL && e.event === 'retry-scheduled')).toBeDefined();
    w.advance(30_000);
    for (const id of HEALTHY) registerTrigger(w.db, decl(id), { now: new Date(T0 - MIN) });
    const second = await tickTriggers(w.db, w.deps);
    const running = listLaunches(w.db).filter(l => l.status === 'running').map(l => l.graphId);
    expect(running).toContain(HEALTHY[0]);
    expect(running.filter(g => g === FAIL)).toEqual([]);
    expect(second.find(e => e.graphId === HEALTHY[0] && e.event === 'launched')).toBeDefined();
    const failRetry = second.find(e => e.graphId === FAIL && (e.event === 'deferred' || e.event === 'launched'));
    if (failRetry?.event === 'launched') {
      const row = listLaunches(w.db).find(l => l.graphId === FAIL && l.status !== 'running');
      expect(row?.attempt).toBeGreaterThan(1);
    }
  } finally { w.db.close(); }
});

test('admission: attempt 1 of a reserved graph takes the last reserve slot; attempt 2 does not, so another reserved graph does', () => {
  const holders = [{ graphId: 'ordinary-a', live: true }, { graphId: 'ordinary-b', live: true }];
  expect(admitLaunch(POLICY, FAIL, holders, 1).ok).toBe(true);
  const full = [...holders, { graphId: FAIL, live: false, attempt: 1 }];
  expect(admitLaunch(POLICY, FAIL, full, 2).ok).toBe(false);
  expect(admitLaunch(POLICY, HEALTHY[0], full, 1).ok).toBe(false);
  const retryHolding = [...holders, { graphId: FAIL, live: true, attempt: 2 }];
  expect(admitLaunch(POLICY, HEALTHY[0], retryHolding, 1).ok).toBe(true);
  expect(admitLaunch(POLICY, FAIL, retryHolding, 2).ok).toBe(false);
});

test('first attempt of a reserved graph still takes the reserve when the ordinary share is full', () => {
  const ordinaryFull = [{ graphId: 'ordinary-a', live: true }, { graphId: 'ordinary-b', live: true }];
  expect(admitLaunch(POLICY, FAIL, ordinaryFull, 1)).toEqual({ ok: true });
  expect(admitLaunch(POLICY, 'ordinary-c', ordinaryFull, 1).ok).toBe(false);
});
