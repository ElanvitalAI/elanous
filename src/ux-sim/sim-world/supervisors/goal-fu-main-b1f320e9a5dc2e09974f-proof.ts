import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-B1F320E9A5DC2E09974F';
const file = 'src/seat/model-by-difficulty-sim.test.ts';
const root = resolve(import.meta.dir, '../../../..');
const names = [
  'unknown usage is said as unknown, never as headroom',
  'the plan comes from the pack \\(hand_models\\) — tiers and fallback steps are YAML',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-B1F320E9A5DC2E09974F-PROOF',
  title: 'Run the reported checks, then simulate failed-capsule retry and open-PR harvest',
  async run(ctx) {
    // C1: run the actual test door, separately proving each named check ran.
    for (const name of names) {
      const result = spawnSync('bun', ['test', file, '-t', name], { cwd: root, encoding: 'utf8', timeout: 60000 });
      const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      if (result.error || result.status !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
        return simWorldFailure('reported check did not run green', `${name}: ${result.error?.message ?? output}`);
      }
    }
    // E1/U1: fictitious hosts and PR; production conductor nodes and isolated ledger.
    let batch = '', views = 0;
    const world = rig(join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'), id, () => false, {
      readBatch: () => batch || null,
      prView: () => { views++; return { state: 'OPEN', branch: 'sim/change', head: 'a'.repeat(40), isDraft: true, labels: [], title: 'sim' }; },
    });
    world.hosts = ['host-a', 'host-b'];
    let deps = world.d(new Date('2026-12-12T12:00:00Z'));
    const ledger = readLedger(deps);
    ledger.goals[id]!.files = [file];
    writeFileSync(join(world.dir, 'ledger.json'), JSON.stringify(ledger));
    const first = nodePlace(deps);
    batch = JSON.stringify({ envelopes: [{ id, state: 'failed', summary: 'ssh: connect to host host-a port 22: connection timed out' }] });
    const failed = nodeHarvest(deps);
    nodeAutopsy(deps);
    const requeued = readLedger(deps).goals[id];
    batch = '';
    deps = world.d(new Date('2026-12-12T12:01:00Z'));
    const retry = nodePlace(deps);
    const retryBatch = world.launches[1]?.batch;
    batch = JSON.stringify({ envelopes: [{ id, state: 'done', summary: `CHILD_RESULT ${id} pr=321 head=aaaaaaaaaaaa` }] });
    const openPr = deps.ports.prView(321);
    const harvest = nodeHarvest(deps);
    const after = readLedger(deps);
    const checks = {
      first: first.outcome === 'placed' && world.launches[0]?.host === 'host-a',
      failed: failed.outcome === 'failures' && requeued?.status === 'verified' && requeued.cls === 'infra',
      pinned: JSON.stringify(requeued?.files) === JSON.stringify([file]) && retry.outcome === 'placed' && world.launches[1]?.host === 'host-b' && JSON.stringify(world.launches[1]?.goals[0]?.files) === JSON.stringify([file]),
      harvested: harvest.outcome === 'ok' && JSON.stringify(harvest.queued) === '[321]' && openPr?.state === 'OPEN' && views > 0 && after.goals[id]?.status === 'done' && after.batches[retryBatch ?? '']?.outcomes?.[0]?.class === 'pr',
    };
    ctx.recorder.event('recovery.conductor', { checks, views, simulatedPr: 321 });
    return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure('recovery conductor mismatch', JSON.stringify(checks));
  },
}];
