import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loopCronLogPath } from '../../../loops/loop-log.js';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { tickDeps, TRIGGER_TICK_LOOP_ID } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';

// The shipped ordinary limit: max_children less the slots its from_ordinary shares take.
const { max: FLOOR, ceiling: CEILING } = tickLoadPolicy(undefined, { stateRoot: '/nonexistent' });
const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function scene() {
  const root = mkdtempSync(join(tmpdir(), 'think-cap-'));
  mkdirSync(join(root, 'loop-logs'), { mode: 0o700 });
  const repo = resolve(import.meta.dir, '../../../..');
  const db = openTriggerRegistry(root);
  cleanup.push(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const now = new Date('2026-12-20T09:15:00Z');
  let pid = 1000, load1: number | null = 0;
  const starts: string[] = [];
  const deps = tickDeps({ now: () => now, postCard: async () => 'card', hqGate: null, isolate: null,
    launcher: {
      root: repo, timeouts: { ...loadRunTimeoutPolicy(), reserve: undefined, startRate: undefined, hqMax: 64 },
      alive: () => true, stop: () => 'stopped',
      load() {
        if (load1 === null) throw new Error('unavailable');
        return { load1, ncpu: 8 };
      },
      async start(row) {
        starts.push(row.graphId);
        return { pid: ++pid, pidStartedAt: now.toISOString() };
      },
    } }, repo, root);
  deps.tickShort = undefined; // these loops stand for long runs: one queue
  deps.vars.seatState = root;
  function queue(id: string, source = 'pr-triage') {
    const { condition, ...decl } = readTriggerDecl('graphs/triggers/' + source + '.yaml', repo);
    registerTrigger(db, { ...decl, graphId: id }, { now, packageRoot: repo });
    requestFire(db, id, now);
  }
  async function pass(load: number | null, only?: string) {
    load1 = load;
    return tickTriggers(db, deps, { only });
  }
  const rows = () => readFileSync(loopCronLogPath(TRIGGER_TICK_LOOP_ID, root), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { queue, pass, rows, starts };
}

test('15 deferred think loops recover on a cool pass and overload restores the floor', async () => {
  const { queue, pass, rows, starts } = scene();
  for (let i = 0; i < FLOOR; i++) queue('holder-' + i);
  await pass(0);
  expect(starts).toHaveLength(FLOOR);
  queue('ordinary');
  queue('ordinary-last');
  for (let i = 0; i < 13; i++) queue('waiting-' + i);
  const blocked = await pass(12);
  expect(blocked.filter(e => e.event === 'deferred' && e.detail?.includes(`tick_spawn: ${FLOOR}/${FLOOR}`))).toHaveLength(15);
  await pass(1);
  expect(starts).toContain('ordinary');
  expect(starts).toContain('ordinary-last');
  expect(starts).toHaveLength(FLOOR + 15);
  queue('next');
  expect((await pass(12)).some(e => e.detail?.includes(`tick_spawn: ${FLOOR + 15}/${FLOOR}`))).toBe(true);
  expect(rows()).toHaveLength(4);
  expect(rows()[2]).toMatchObject({ waiting: 15, load1: 1, ncpu: 8 });
  expect(rows()[2].cap).toBe(FLOOR + 15);
  expect(rows()[3]).toMatchObject({ reason: 'load-limited' });
  expect(rows()[3].cap).toBe(FLOOR);
});

test('unreadable load fails closed, then spare capacity scales up to the policy ceiling', async () => {
  const { queue, pass, rows, starts } = scene();
  for (let i = 0; i < 40; i++) queue('burst-' + i);
  await pass(null);
  expect(starts).toHaveLength(FLOOR);
  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toMatchObject({ waiting: 40, reason: 'load-unreadable' });
  expect(rows()[0].cap).toBe(FLOOR);
  await pass(4);
  expect(starts).toHaveLength(FLOOR + (CEILING - FLOOR) / 2);
  await pass(0);
  expect(starts).toHaveLength(CEILING);
  expect(rows()[2].ceiling).toBe(CEILING);
  expect(rows()[2].reason).toBe('ceiling');
  expect(rows()[2].cap).toBe(CEILING);
});

test('--only sees all waiting think loops and excludes stage owners and reflex demand', async () => {
  const { queue, pass, rows } = scene();
  queue('review-loop-agent', 'review-loop-agent');
  queue('judge-butler', 'judge-butler');
  queue('gate-desk', 'gate-desk');
  queue('one');
  queue('two');
  await pass(0, 'one');
  expect(rows()[0]).toMatchObject({ waiting: 2 });
  expect(rows()[0].cap).toBe(FLOOR + 2);
});

test('ceiling is bounded on read and missing or invalid values retain the floor', () => {
  const policy = (value: string) => tickLoadPolicy(() => 'max_children: 6\n' + value);
  for (const value of ['', 'max_children_ceiling: 2', 'max_children_ceiling: invalid'])
    expect(policy(value).ceiling).toBe(6);
  expect(policy('max_children_ceiling: 999').ceiling).toBe(64);
});
