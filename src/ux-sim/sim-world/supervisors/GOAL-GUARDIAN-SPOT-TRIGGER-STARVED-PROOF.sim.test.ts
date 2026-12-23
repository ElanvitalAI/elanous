import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { tickDeps } from '../../../loops/trigger-cli.js';
import { loadRunTimeoutPolicy } from '../../../loops/trigger-launch.js';
import { openTriggerRegistry, readTriggerDecl, registerTrigger, requestFire, tickTriggers } from '../../../loops/trigger-registry.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

async function scene(mutate: boolean) {
  const root = mkdtempSync(join(tmpdir(), 'spot-tick-'));
  const repo = resolve(import.meta.dir, '../../../..');
  const db = openTriggerRegistry(root);
  cleanup.push(() => { db.close(); rmSync(root, { recursive: true, force: true }); });
  const now = new Date('2026-12-20T16:37:00Z');
  const spot = readTriggerDecl('graphs/triggers/guardian-spot-workers.yaml', repo);
  let pid = 1000;
  const deps = tickDeps({ now: () => now, postCard: async () => 'card', launcher: {
    root: repo, timeouts: { ...loadRunTimeoutPolicy(), reserve: undefined, startRate: undefined }, alive: () => true, stop: () => 'stopped',
    async start() { return { pid: ++pid, pidStartedAt: now.toISOString() }; },
  } }, repo, root);
  deps.tickShort = undefined; // these loops stand for long runs: one queue
  deps.vars.seatState = root;
  // Mutation: remove the configured share, leaving the real admission path unchanged.
  if (mutate) deps.tickStages = new Map();
  async function fire(graphId: string) {
    registerTrigger(db, { ...spot, graphId }, { now, packageRoot: repo });
    requestFire(db, graphId, now);
    return tickTriggers(db, deps, { only: graphId });
  }
  for (let i = 0; i < deps.tickLimit!; i++)
    expect(await fire('ordinary-' + i)).toContainEqual(expect.objectContaining({ event: 'launched' }));
  return fire(spot.graphId);
}

test('spot tick starts with the ordinary thinking lane full; dropping the reservation is RED', async () => {
  expect(await scene(false)).toContainEqual(expect.objectContaining({ event: 'launched' }));
  expect(await scene(true)).toContainEqual(expect.objectContaining({ event: 'deferred', detail: expect.stringMatching(/tick_spawn: (\d+)\/\1 children/) }));
});
