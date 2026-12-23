import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { listFires, openTriggerRegistry, readTriggerDecl, registerTrigger, retireTrigger, reviveTrigger, tickTriggers } from '../../../loops/trigger-registry.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

async function scene(disabled = false) {
  const root = mkdtempSync(join(tmpdir(), 'council-'));
  const repo = resolve(import.meta.dir, '../../../..');
  const db = openTriggerRegistry(root);
  cleanup.push(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const now = new Date('2027-01-04T01:23:00Z');
  const council = readTriggerDecl('graphs/triggers/capacity-council.yaml', repo);
  const cards: { to: string; body: string }[] = [];
  const starts: string[] = [];
  let done = false;
  const deps = tickDeps({ now: () => now, hqGate: null, isolate: null,
    postCard: async (to, body) => { cards.push({ to, body }); return 'posted'; },
    launcher: {
      root: repo, timeouts: { ...loadRunTimeoutPolicy(), reserve: undefined, startRate: undefined, hqMax: 64 },
      load: () => ({ load1: 8, ncpu: 8 }), alive: () => true, stop: () => 'stopped',
      ledgerStatus: () => done ? 'done' : 'running',
      async start(row) {
        starts.push(row.graphId);
        return { pid: 1000 + starts.length, pidStartedAt: now.toISOString() };
      },
    } }, repo, root);
  deps.tickShort = undefined; // these loops stand for long runs: one queue
  deps.tickLimit = 7;
  deps.vars.seatState = root;
  if (disabled) deps.tickStages = new Map();
  const ordinary = readTriggerDecl('graphs/triggers/pr-triage.yaml', repo);
  for (let i = 0; i < 7; i++) {
    const graphId = 'ordinary-' + i;
    registerTrigger(db, { ...ordinary, graphId, cron: council.cron, condition: undefined }, { now, packageRoot: repo });
    await tickTriggers(db, deps, { only: graphId });
  }
  expect(starts).toHaveLength(7);
  registerTrigger(db, council, { now, packageRoot: repo });
  const tick = () => tickTriggers(db, deps, { only: council.graphId });
  const complete = () => {
    const goal = council.goal.path.replace('{stateRoot}', root);
    mkdirSync(dirname(goal), { recursive: true });
    writeFileSync(goal, '{}');
    utimesSync(goal, now, now);
    done = true;
  };
  return { db, tick, complete, now, council, starts, deps, cards, fires: () => listFires(db, council.graphId) };
}

test('live council cron launches outside seven occupied think slots', async () => {
  const w = await scene();
  await w.tick();
  expect(w.starts[7]).toBe(w.council.graphId);
  expect(w.fires()[0].stage).toBe('live');
  expect(w.deps.tickStages?.get('pipeline-council')).toBe(w.deps.tickStages?.get(w.council.graphId));
});

test('two refusals alert both owners once, then the same hour retries and only completed coverage retires the old fire', async () => {
  const w = await scene(true);
  const full = 'run_concurrency.tick_spawn: 7/7 children';
  expect((await w.tick()).find(e => e.event === 'deferred')?.detail).toContain(full);
  expect(w.cards).toHaveLength(0);
  w.now.setUTCHours(2);
  await w.tick();
  await w.tick();
  expect(w.fires().map(f => f.status)).toEqual(['retry-wait', 'retry-wait']);
  const incidents = w.cards.filter(c => c.body.includes('[Council incident]'));
  expect(incidents.map(c => c.to)).toEqual([w.council.owner, tickLoadPolicy().council.cardTo]);
  expect(incidents.every(c => c.body.includes(full))).toBe(true);
  w.deps.tickStages = tickLoadPolicy().stages;
  w.now.setUTCMinutes(24);
  await w.tick();
  expect(w.starts[7]).toBe(w.council.graphId);
  expect(w.fires().map(f => f.status)).toEqual(['running', 'retry-wait']);
  w.complete();
  await w.tick();
  await w.tick();
  expect(w.fires().map(f => f.status)).toEqual(['done', 'stale-skipped']);
  expect(w.starts).toHaveLength(8);
});

test('HQ-TICKS-FIT-THEIR-TIME: windows while a council was stopped on purpose are not misses, windows after the restart are', async () => {
  const w = await scene(true);
  await w.tick(); // a refused window from before the stop: it is not added to a refusal after the restart
  retireTrigger(w.db, w.council.graphId, w.now);
  w.now.setUTCHours(4, 30);
  reviveTrigger(w.db, w.council.graphId, w.now);
  const alarms = () => w.cards.filter(c => c.body.includes('[Council incident]')).length;
  w.now.setUTCHours(5, 23);
  await w.tick();
  expect([w.fires().map(f => f.status), alarms()]).toEqual([['retry-wait', 'retry-wait'], 0]);
  w.now.setUTCHours(6);
  await w.tick(); await w.tick();
  expect(alarms()).toBe(2);
});

test('zero slots retains council monitoring and clamps the incident threshold', () => {
  const policy = (value: string) => tickLoadPolicy(() =>
    'stage_shares:\n  council: { graphs: [peer], max_children: 0, missed_windows: ' + value + ' }');
  expect(policy('null').stages.has('peer')).toBe(false);
  expect(policy('null').council.graphs.has('peer')).toBe(true);
  expect(policy('null').council.missed).toBe(2);
  expect(policy('-1').council.missed).toBe(1);
  expect(policy('999').council.missed).toBe(24);
});
