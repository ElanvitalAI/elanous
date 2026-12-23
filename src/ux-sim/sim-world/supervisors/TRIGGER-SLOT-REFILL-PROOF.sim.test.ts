import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serveTicks } from '../../../loops/resident-tick.js';
import { claimLaunch, readLaunch } from '../../../loops/trigger-launch.js';
import { refillable, tickTriggers } from '../../../loops/trigger-registry.js';
import { POLICY, SLOTS, slotWorld, waits } from './trigger-slot-refill.js';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });
function scene(n: number, isolated = 0) {
  const base = mkdtempSync(join(tmpdir(), 'slot-refill-test-'));
  const w = slotWorld(base, n, isolated);
  cleanup.push(() => { w.db.close(); rmSync(base, { recursive: true, force: true }); });
  return w;
}

test('it ends before the next pass, at once when nothing waits, and does nothing when it is off', async () => {
  const busy = scene(12); await busy.full();
  const c = busy.clock(); await busy.refill(c);
  expect(c.now() - busy.T0).toBeLessThanOrEqual(POLICY.untilSec * 1000);
  expect(POLICY.untilSec).toBeLessThan(120);
  expect(busy.starts).toHaveLength(SLOTS);
  const idle = scene(1); await idle.full();
  const i = idle.clock(); await idle.refill(i);
  expect(i.now()).toBe(idle.T0);
  const off = scene(12); await off.full(); off.alive.clear();
  expect(await off.refill(off.clock(), { ...POLICY, untilSec: 0 })).toEqual([]);
});

test('a refill pass leaves the other loops and the registry-wide duties to the full pass', async () => {
  const w = scene(12); await w.full();
  const before = w.cards(); const queue = waits(w);
  w.alive.delete([...w.alive.keys()][0]!);
  expect(refillable(w.db, w.deps)).toEqual([queue[0]!]);
  expect(refillable(w.db, w.deps, new Set([queue[0]!]))).toEqual([queue[1]!]);
  expect(waits(w)).toEqual(queue); // asking costs a waiting loop nothing
  const events = await tickTriggers(w.db, w.deps, { rows: [queue[0]!] });
  expect([...new Set(events.map(e => e.graphId))]).toEqual([queue[0]!]);
  expect(w.cards()).toBe(before);
});

test('a finished run closes the brain it kept warm before it goes, whatever the run said', async () => {
  const w = scene(1);
  for (const graph of ['graph_id: x', null]) {
    const runId = `run-${graph === null}`; const graphPath = join(w.root, `${runId}.yaml`);
    if (graph) writeFileSync(graphPath, graph);
    claimLaunch(w.db, { runId, graphId: 'sim-00', graphPath, window: runId, attempt: 1, launchKey: runId, timeoutSec: 30, startedAt: new Date().toISOString(), inputJson: '{}' });
    const seen: string[] = [];
    await serveTicks(w.db, w.root, runId, (_, r) => { seen.push(`reported ${r.status}`); }, async () => { seen.push(`closed after ${readLaunch(w.db, runId)!.status}`); });
    expect(seen).toEqual(['closed after failed', 'reported failed']);
  }
});
