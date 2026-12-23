import { recordInProcessDurations, rowIsolatePolicy } from '../../../loops/trigger-row-isolate.js';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileMemory } from '../../../judge-butler/memory.js';
import { judgeButlerTickWith, liveJudgeButlerIo } from '../../../loop-agent/v3/kind-runners.js';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

// Run the real report writer with an empty board and no external mail or voice.
async function judgeTick(root: string, now: Date) {
  const io = await liveJudgeButlerIo();
  await judgeButlerTickWith({
    ...io, nowMs: () => now.getTime(), processStartMs: () => now.getTime(),
    liveContext: () => ({
      view: { now, version: '0.4.21', cells: [], prFacts: new Map(), holds: [], blocks: [], hands: [], signDeadlineMs: null },
      ports: { memory: fileMemory(root), merged: new Set(), clockMs: () => now.getTime(), expireHolds: () => [], post: () => null },
      stateRoot: root, inbox: null, store: null, close() {},
    }) as never,
    voiceLlm: () => null, phaseBegin: () => null, recovery: () => null, smart: async () => null,
    inboxPass: (async () => null) as never, beat() {}, liveWaitCells: async () => null, journalRollup: async () => {},
  })({ stateRoot: root });
}

function scene() {
  const root = mkdtempSync(join(tmpdir(), 'tick-judge-'));
  const repo = resolve(import.meta.dir, '../../../..');
  const db = openTriggerRegistry(root);
  cleanup.push(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const now = new Date('2026-12-20T08:06:00Z');
  const judge = readTriggerDecl('graphs/triggers/judge-butler.yaml', repo);
  let pid = 1000;
  const deps = tickDeps({ now: () => now, postCard: async () => 'card',
    launcher: {
      root: repo, timeouts: loadRunTimeoutPolicy(), alive: () => true, stop: () => 'stopped',
      async start(row) {
        if (row.graphId === judge.graphId) await judgeTick(root, now);
        return { pid: ++pid, pidStartedAt: now.toISOString() };
      },
    } }, repo, root);
  deps.tickShort = undefined; // these loops stand for long runs: one queue
  deps.vars.seatState = root;
  async function fire(graphId: string) {
    registerTrigger(db, { ...judge, graphId, ...(graphId === judge.graphId ? {} : { owner: graphId, group: graphId }) }, { now, packageRoot: repo });
    requestFire(db, graphId, now);
    return tickTriggers(db, deps, { only: graphId });
  }
  return { db, deps, judge, fire, root, now };
}

test('one judge window writes its goal with five ordinary children still alive', async () => {
  const { deps, judge, fire, root } = scene();
  expect(judge.lane).not.toBe('reflex');
  for (let i = 0; i < deps.tickLimit!; i++)
    expect(await fire('ordinary-' + i)).toContainEqual(expect.objectContaining({ event: 'launched' }));
  expect(await fire(judge.graphId)).toContainEqual(expect.objectContaining({ event: 'launched' }));
  const report = JSON.parse(readFileSync(judge.goal.path.replace('{stateRoot}', root), 'utf8'));
  expect(report.signed).toEqual([]);
  expect(report.budget.phases).toBeDefined();
  expect((await fire('overflow')).find(e => e.event === 'deferred')?.detail)
    .toMatch(/tick_spawn: (\d+)\/\1 children/);
});

test('a second stage body fills the judge share without consuming ordinary slots', async () => {
  const { deps, judge, fire } = scene();
  expect(deps.tickStages?.get(judge.graphId)?.max).toBe(1);
  // Model a sibling body to exercise saturation independently of same-graph single flight.
  deps.tickStages = tickLoadPolicy(() => 'stage_shares:\n  judge: { graphs: [judge-butler, peer], max_children: 1 }').stages;
  expect(await fire('peer')).toContainEqual(expect.objectContaining({ event: 'launched' }));
  expect((await fire(judge.graphId)).find(e => e.event === 'deferred')?.detail)
    .toContain('run_concurrency.judge_share: 1/1 children');
  expect(await fire('ordinary')).toContainEqual(expect.objectContaining({ event: 'launched' }));
});

test('judge share is clamped to eligible graphs and fails closed', () => {
  const load = (value: string) => tickLoadPolicy(() => 'stage_shares:\n  judge: { graphs: [a, a], max_children: ' + value + ' }').stages.get('a');
  expect(load('999')?.max).toBe(1);
  expect(load('-1')).toBeUndefined();
  expect(load('invalid')).toBeUndefined();
});

test('full pass reports repeated isolated judge deferrals once per starved window', async () => {
  const { db, deps, judge, fire, now } = scene();
  const { graphId } = judge;
  const reserve = deps.launcher!.timeouts.reserve!;
  const cards: string[] = [];
  deps.postCard = async (to, body) => {
    if (to === reserve.cardTo && body.startsWith('[TRIGGER-SUPERVISOR-STARVED]')) cards.push(body);
    return 'card';
  };
  const originalShare = deps.tickStages;
  deps.tickStages = tickLoadPolicy(() => 'stage_shares:\n  judge: { graphs: [judge-butler, peer], max_children: 1 }').stages;
  expect(await fire('peer')).toContainEqual(expect.objectContaining({ event: 'launched' }));
  // Keep the row isolated across both fast --only retries. Never spawn a real child.
  const policy = rowIsolatePolicy();
  deps.isolate = {
    policy, alive: () => false, stop: () => 'stopped',
    launch: async () => ({ pid: 2000, pidStartedAt: now.toISOString() }),
  };
  for (let i = 0; i < policy.quarantineAfter; i++)
    recordInProcessDurations(db, new Map([[graphId, policy.budgetMs + 1]]), policy, now.toISOString());
  const first = (await fire(graphId)).find(e => e.event === 'deferred')!;
  expect(first.detail).toContain('run_concurrency.judge_share');
  now.setTime(now.getTime() + deps.launcher!.timeouts.deferSec * 1000);
  expect(await tickTriggers(db, deps, { only: graphId })).toContainEqual(expect.objectContaining({
    event: 'deferred', window: first.window, detail: expect.stringContaining('run_concurrency.judge_share'),
  }));
  expect(cards).toHaveLength(0);
  now.setTime(now.getTime() + reserve.lagMin * 60_000);
  const events = await tickTriggers(db, deps);
  expect(events).toContainEqual(expect.objectContaining({ graphId, event: 'deferred', detail: expect.stringContaining('run_concurrency.judge_share') }));
  expect(events).toContainEqual(expect.objectContaining({ graphId, event: 'supervisor-starved', window: first.window }));
  expect(cards).toEqual([expect.stringContaining('supervisor ' + graphId)]);
  // Remove the synthetic sibling from the share. A successful handoff still observes the same window.
  deps.tickStages = originalShare;
  const next = await tickTriggers(db, deps);
  expect(next).toContainEqual(expect.objectContaining({ graphId, event: 'row-isolate-launched' }));
  expect(next).toContainEqual(expect.objectContaining({ graphId, event: 'supervisor-starved', window: first.window }));
  expect(cards).toHaveLength(1);
});
