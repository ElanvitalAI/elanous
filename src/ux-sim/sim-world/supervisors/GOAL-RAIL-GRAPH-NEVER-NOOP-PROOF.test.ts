import { expect, test } from 'bun:test';
import { appendFileSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { appendTriggerEvent, triggerEventLedgerPath } from '../../../loops/trigger-events.js';
import { decisions } from '../../../loops/rail-landing.js';
import { liveRailProjection } from '../../../kit/stage-ledger/rail-live.js';
import { RAIL_LOCK_FILENAME } from '../../../kit/stage-ledger/rail-desired.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { defaultConditionProbes } from '../../../loops/trigger-conditions.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, tickTriggers } from '../../../loops/trigger-registry.js';
import { scene } from './GOAL-RAIL-EVENT-DRIVEN-INSTALL-PROOF.test.js';

// The real tick detaches the graph runner and liveShell starts a detached install process group.
// No double fork, Windows port or inherited descriptor contract. The scene replaces the fleet only.
type World = ReturnType<typeof scene>;
const regular = { regular: true };
const at = (m: number) => new Date(Date.UTC(2026, 11, 19, 0, m));
function emit(s: World, m: number) {
  appendTriggerEvent(triggerEventLedgerPath(s.dir), 'rail.now', { actor: 'graph:rail', why: 'urgent' }, at(m));
}
function approve(s: World, sha: string) {
  const pair = s.info.commit + '..' + sha;
  mkdirSync(join(s.dir, 'loops'), { recursive: true });
  appendFileSync(decisions(s.dir), JSON.stringify({ pair, batch: pair, decision: 'auto' }) + '\n');
}
const last = (s: World) => liveRailProjection({}, s.dir).lastByKind.rail;
const marked = (s: World) => s.steps().some(r => r.nodeId === 'done-mark');

test('rail.now starts in one tick and pins newest decided first-parent under continuous arrivals', async () => {
  const s = scene();
  s.land(0); const older = s.main();
  s.land(3); const newest = s.main();
  approve(s, newest); approve(s, older); // delayed older receipt
  for (let m = 6; m < 24; m += 3) s.land(m);
  emit(s, 24);
  await s.tick(24, { ...regular, beforeFetch: () => s.land(25, 'src/irreversible/change.ts') });
  expect(s.fires()).toMatchObject([{ cause: 'predicate', stage: 'live', status: 'done', attempt: 1 }]);
  expect(s.calls.map(c => c.sha)).toEqual([newest]);
  expect(marked(s)).toBe(true);
  s.info.commit = newest;
  emit(s, 26); await s.tick(26, regular);
  await s.tick(35, regular);
  expect(s.results).toEqual([0, 78]);
}, 60000);

test('a request made while the last rail still tidied up starts on the next tick (RAIL-NO-SECOND-REST)', async () => {
  const s = scene();
  s.land(0); approve(s, s.main()); emit(s, 1); await s.tick(1, regular);
  const first = s.main(); expect(s.calls.map(c => c.sha)).toEqual([first]);
  s.info.commit = first;
  s.land(2); approve(s, s.main()); emit(s, 2); await s.tick(3, regular);
  expect(s.calls.map(c => c.sha)).toEqual([first, s.main()]);
}, 60000);

test('graph clock repeats every 2h without a marker. No change has its own row and no cooldown', async () => {
  const s = scene();
  const marker = join(s.dir, 'ops-graphs/rail.done');
  unlinkSync(marker);
  await s.tick(118, regular); expect(s.results).toEqual([]);
  await s.tick(119, regular); await s.tick(238, regular);
  expect(s.results).toEqual([4]);
  await s.tick(239, regular);
  expect(s.fires().map(f => f.cause)).toEqual(['max-wait', 'max-wait']);
  expect(last(s)?.outcome).toBe('up-to-date');
  expect(s.steps().filter(r => r.outcome === 'up-to-date')).toHaveLength(2);
  expect(marked(s)).toBe(false);
  s.land(240); approve(s, s.main()); emit(s, 240); await s.tick(240, regular);
  expect(s.calls.map(c => c.sha)).toEqual([s.main()]);
}, 60000);

test('downgrade refusal releases the lock, backs off twice and cards once without done', async () => {
  const s = scene(); s.land(0); const older = s.main(); approve(s, older);
  s.land(1); s.info.commit = s.main();
  s.rewind(older);
  emit(s, 2); await s.tick(2, regular);
  expect(last(s)).toMatchObject({ target: older, outcome: 'refused', rc: 3 });
  expect(s.fires()).toMatchObject([{ status: 'retry-wait', nextRetryAt: at(17).toISOString() }]);
  await s.tick(16, regular); expect(s.results).toEqual([3]);
  await s.tick(17, regular); await s.tick(47, regular);
  expect(s.results).toEqual([3, 3, 3]);
  expect(s.calls).toEqual([]);
  expect(s.fires()).toMatchObject([{ status: 'exception', attempt: 3 }]);
  expect(s.cards).toHaveLength(1);
  expect(marked(s)).toBe(false);
}, 60000);

test('busy rail queues once, coalesces duplicate events and reclaims a dead owner', async () => {
  const s = scene(); s.land(0); approve(s, s.main());
  const dir = join(s.dir, 'seat/OP/rail');
  mkdirSync(dir, { recursive: true });
  const lock = (pid: number) => writeFileSync(join(dir, RAIL_LOCK_FILENAME),
    JSON.stringify({ pid, holder: 'other', at: new Date().toISOString() }));
  lock(process.pid);
  for (const m of [1, 2, 3]) { emit(s, m); await s.tick(m, regular); }
  expect(s.fires()).toMatchObject([{ status: 'retry-wait', attempt: 1 }]);
  expect(s.results).toEqual([75]);
  expect(marked(s)).toBe(false);
  lock(2147483647);
  await s.tick(16, regular);
  expect(s.results).toEqual([75, 0]);
  expect(s.calls).toHaveLength(1);
}, 60000);

test('partial fleet retries even after local advanced and only then marks done', async () => {
  const s = scene(3); s.land(0); approve(s, s.main()); emit(s, 1);
  await s.tick(1, { ...regular, partial: true });
  expect(last(s)?.failedHosts).toHaveLength(1);
  expect(s.fires()).toMatchObject([{ status: 'retry-wait' }]);
  expect(marked(s)).toBe(false);
  s.info.commit = s.main();
  await s.tick(16, regular);
  expect(s.results).toEqual([5, 0]);
  expect(marked(s)).toBe(true);
}, 60000);

test('a previous detached group draining at emit defers the event until the next free tick', async () => {
  const s = scene(), root = resolve(import.meta.dir, '../../../..');
  const db = openTriggerRegistry(s.dir, root);
  const starts: string[] = [];
  try {
    registerTrigger(db, readTriggerDecl('graphs/ops/rail.yaml', root), { now: at(0), packageRoot: root });
    const tick = (minute: number, draining = false) => tickTriggers(db, {
      vars: { stateRoot: s.dir, seatState: join(s.dir, 'seat') }, now: () => at(minute), tickLimit: 2,
      probes: defaultConditionProbes(), runGraph: async () => { throw new Error('expected detached launch'); },
      postCard: async () => 'sim', scheduleAction: async () => {},
      launcher: { root, timeouts: loadRunTimeoutPolicy(), alive: () => draining, stop: () => '',
        start: async l => { starts.push(l.inputJson); return { pid: 2, pidStartedAt: at(minute).toISOString() }; } },
    }, { only: 'rail' });
    await tick(0);
    db.query('INSERT INTO tick_groups VALUES (?, ?, ?, ?)').run('draining', 'rail', 1, at(0).toISOString());
    emit(s, 1); await tick(1, true);
    expect(listFires(db, 'rail')).toMatchObject([{ status: 'retry-wait', attempt: 0 }]);
    await tick(2);
    expect(starts.map(line => JSON.parse(line).why)).toEqual(['urgent']);
  } finally { db.close(); }
}, 60000);
