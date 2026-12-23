import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { submit } from '../../../kit/gate-desk/index.js';
import { liveDeskStore, liveDispatch, loadJobKinds } from '../../../kit/gate-desk/live.js';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function scene() {
  const root = mkdtempSync(join(tmpdir(), 'tick-reflex-'));
  const repo = resolve(import.meta.dir, '../../../..');
  const db = openTriggerRegistry(root);
  cleanup.push(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const now = new Date('2026-12-20T06:00:00Z');
  const { condition, ...desk } = readTriggerDecl('graphs/triggers/gate-desk.yaml', repo);
  const timeouts = loadRunTimeoutPolicy();
  let pid = 1000;
  const deps = tickDeps({ now: () => now, postCard: async () => 'card',
    launcher: {
      root: repo, timeouts: { ...timeouts, reserve: undefined, startRate: undefined },
      alive: () => true, stop: () => 'stopped',
      async start(row) {
        if (row.graphId === desk.graphId) {
          liveDispatch(root, now.getTime(), { room: () => [{ host: row.graphId, free: 1 }], launch: () => ++pid });
        }
        return { pid: ++pid, pidStartedAt: now.toISOString() };
      },
    } }, root, repo);
  deps.tickShort = undefined; // these loops stand for long runs: one queue
  deps.vars.seatState = root;
  async function fire(graphId: string, lane: 'think' | 'reflex' = desk.lane ?? 'think') {
    registerTrigger(db, { ...desk, graphId, lane: lane === 'reflex' ? lane : undefined }, { now, packageRoot: repo });
    requestFire(db, graphId, now);
    return tickTriggers(db, deps, { only: graphId });
  }
  return { root, desk, fire, now, max: timeouts.reflex!.max, limit: deps.tickLimit! };
}

test('six live think children leave the next gate-desk window free to dispatch in one tick', async () => {
  const { root, desk, fire, now, limit } = scene();
  expect(desk.lane).toBe('reflex');
  for (let i = 0; i < limit; i++)
    expect((await fire('think-' + i, 'think')).some(e => e.event === 'launched')).toBe(true);
  submit(liveDeskStore(root), loadJobKinds(), {
    kind: 'land-run', by: 'SIM', params: { pr: '1', head: 'a'.repeat(40), n: '1', retry: '0' },
  }, now.getTime());
  expect(await fire(desk.graphId)).toContainEqual(expect.objectContaining({ event: 'launched' }));
  const report = JSON.parse(readFileSync(desk.goal.path.replace('{stateRoot}', root), 'utf8'));
  expect(report.launched).toHaveLength(1);
  expect((await fire('think-overflow', 'think')).find(e => e.event === 'deferred')?.detail)
    .toContain(`run_concurrency.tick_spawn: ${limit}/${limit} children`);
});

test('reflex holders fill only their own share, leaving the entire think budget available', async () => {
  const { fire, desk, max, limit } = scene();
  for (let i = 0; i < max; i++)
    expect((await fire('sensor-' + i)).some(e => e.event === 'launched')).toBe(true);
  expect((await fire(desk.graphId)).find(e => e.event === 'deferred')?.detail)
    .toContain(`run_concurrency.reflex_lane.max=${max} reached`);
  for (let i = 0; i < limit; i++)
    expect((await fire('think-' + i, 'think')).some(e => e.event === 'launched')).toBe(true);
});
