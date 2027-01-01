import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runLockedTick } from '../../../kit/tick-lock/locked-tick.js';
import { tickLoadPolicy } from '../../../loops/tick-load.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';
import { world } from './review-loop.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function scene(load1: number) {
  const universeRoot = mkdtempSync(join(tmpdir(), 'review-share-'));
  const syntheticSlots = 1; // An empty queue needs only one available review slot.
  const review = world({ universeRoot }, { prs: [], cap: syntheticSlots, codex: 'L0', claude: false, grok: false,
    outcome: () => { throw new Error('empty review queue'); } });
  const root = join(universeRoot, 'state');
  const repo = resolve(import.meta.dir, '../../../..');
  const db = openTriggerRegistry(root);
  cleanup.push(() => { db.close(); rmSync(universeRoot, { recursive: true, force: true }); });
  const now = new Date('2027-01-04T01:00:00Z');
  const decl = readTriggerDecl('graphs/triggers/review-loop-agent.yaml', repo);
  let pid = 1000;
  const deps = tickDeps({ now: () => now, postCard: async () => 'card', hqGate: null, isolate: null,
    launcher: {
      root: repo, timeouts: { ...loadRunTimeoutPolicy(), reserve: undefined, startRate: undefined, hqMax: 64 },
      load: () => ({ load1, ncpu: 8 }), alive: () => true, stop: () => 'stopped',
      async start(row) {
        if (row.graphId === decl.graphId)
          await runLockedTick(join(root, 'loop-agents/review-loop'), () => review.tick(0), () => now);
        return { pid: ++pid, pidStartedAt: now.toISOString() };
      },
    } }, repo, root);
  deps.tickShort = undefined; // these loops stand for long runs: one queue
  deps.vars.seatState = root;
  function queue(graphId: string) {
    const source = graphId === decl.graphId ? decl
      : readTriggerDecl(graphId === 'judge-butler' ? 'graphs/triggers/judge-butler.yaml' : 'graphs/triggers/pr-triage.yaml', repo);
    registerTrigger(db, { ...source, graphId }, { now, packageRoot: repo });
    requestFire(db, graphId, now);
  }
  async function fire(graphId: string) {
    queue(graphId);
    return tickTriggers(db, deps, { only: graphId });
  }
  return { deps, queue, fire, decl, now, goal: decl.goal.path.replace('{stateRoot}', root) };
}

const { max: FLOOR } = tickLoadPolicy(undefined, { stateRoot: '/nonexistent' }); // max_children less its from_ordinary shares
for (const cap of [FLOOR, FLOOR + 3]) test('review writes its goal in one window at ' + cap + '/' + cap, async () => {
  // 6.5/8 load leaves room for three extra children above the floor.
  const { queue, fire, decl, goal } = scene(cap === FLOOR ? 8 : 6.5);
  expect(decl.lane).not.toBe('reflex');
  for (let i = FLOOR; i < cap; i++) queue('waiting-' + i);
  for (let i = 0; i < cap; i++)
    expect(await fire('ordinary-' + i)).toContainEqual(expect.objectContaining({ event: 'launched' }));
  expect(await fire('judge-butler')).toContainEqual(expect.objectContaining({ event: 'launched' }));
  expect(await fire(decl.graphId)).toContainEqual(expect.objectContaining({ event: 'launched' }));
  expect(JSON.parse(readFileSync(goal, 'utf8')).failed).toEqual([]);
  expect((await fire('overflow')).find(e => e.event === 'deferred')?.detail)
    .toContain('run_concurrency.tick_spawn: ' + cap + '/' + cap + ' children');
});

for (const done of [false, true]) test('review re-entry defers while the ' + (done ? 'completed group' : 'runner') + ' is alive', async () => {
  const { deps, fire, decl, now } = scene(8);
  expect(await fire(decl.graphId)).toContainEqual(expect.objectContaining({ event: 'launched' }));
  now.setUTCMinutes(now.getUTCMinutes() + 1);
  if (done) deps.launcher!.ledgerStatus = () => 'done';
  const events = await fire(decl.graphId);
  expect(events.some(e => e.event === 'launched')).toBe(false);
  expect(events).toContainEqual(expect.objectContaining({
    graphId: decl.graphId, event: 'deferred', detail: expect.stringContaining('run_concurrency.review_share: 1/1 children'),
  }));
});

test('a full review share defers a sibling independently of single flight', async () => {
  const { deps, fire, decl } = scene(8);
  const expectedShare = { name: 'review', max: 1, ownCpuGroup: true }; // Source: #48570 single-flight share per owner; #61499 own CPU group
  expect(deps.tickStages?.get(decl.graphId)).toEqual(expectedShare);
  deps.tickStages = tickLoadPolicy(() =>
    'stage_shares:\n  review: { graphs: [review-loop-agent, peer], max_children: 1 }').stages;
  expect(await fire('peer')).toContainEqual(expect.objectContaining({ event: 'launched' }));
  expect((await fire(decl.graphId)).find(e => e.event === 'deferred')?.detail)
    .toContain('run_concurrency.review_share: 1/1 children');
  expect(await fire('ordinary')).toContainEqual(expect.objectContaining({ event: 'launched' }));
});

test('review capacity is bounded by distinct graphs and invalid limits grant no share', () => {
  const load = (value: string) => tickLoadPolicy(() =>
    'stage_shares:\n  review: { graphs: [review-loop-agent, review-loop-agent], max_children: ' + value + ' }');
  expect(load('999').stages.get('review-loop-agent')?.max).toBe(1);
  for (const value of ['-1', 'invalid']) expect(load(value).stages.size).toBe(0);
});

for (const cap of [FLOOR, FLOOR + 3]) test('removing review restores ordinary deferral at ' + cap + '/' + cap, async () => {
  const { deps, queue, fire, decl } = scene(cap === FLOOR ? 8 : 6.5);
  const stages = new Map(deps.tickStages);
  expect(stages.delete(decl.graphId)).toBe(true);
  deps.tickStages = stages;
  for (let i = FLOOR; i < cap; i++) queue('waiting-' + i);
  for (let i = 0; i < cap; i++)
    expect(await fire('holder-' + i)).toContainEqual(expect.objectContaining({ event: 'launched' }));
  expect((await fire(decl.graphId)).find(e => e.event === 'deferred')?.detail)
    .toContain('run_concurrency.tick_spawn: ' + cap + '/' + cap + ' children');
});
