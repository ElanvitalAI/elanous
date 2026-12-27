import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const id = 'FU-MAIN-5F165F691E3F737705EF';
const file = 'src/kit/host-exec/index.test.ts';
const root = resolve(import.meta.dir, '../../../..');

export async function recoveryProof(ctx: SimWorldScenarioContext) {
  // Run the real repaired entry point; do not infer test success from a fixture.
  const test = spawnSync(process.execPath, ['test', file], { cwd: root, encoding: 'utf8', timeout: 60_000 });
  const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
  const pass = /\b(\d+) pass\b/.exec(output);
  if (test.error || test.status !== 0 || !pass || Number(pass[1]) < 1 || !/\b0 fail\b/.test(output)) {
    return simWorldFailure('host-exec test did not pass', output.slice(-4000));
  }
  let batch = '';
  const world = rig(join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'), id, () => false, {
    readBatch: () => batch || null,
    prView: () => ({ state: 'OPEN', branch: 'sim/change', head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', isDraft: true, labels: [], title: 'sim' }),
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
  const harvested = nodeHarvest(deps);
  const after = readLedger(deps);
  const checks = {
    first: first.outcome === 'placed' && world.launches[0]?.host === 'host-a',
    failed: failed.outcome === 'failures' && requeued?.status === 'verified' && requeued.cls === 'infra',
    pinned: JSON.stringify(requeued?.files) === JSON.stringify([file]) && retry.outcome === 'placed'
      && world.launches[1]?.host === 'host-b' && JSON.stringify(world.launches[1]?.goals[0]?.files) === JSON.stringify([file]),
    harvestOutcome: harvested.outcome === 'ok',
    queued: JSON.stringify(harvested.queued) === '[321]',
    done: after.goals[id]?.status === 'done',
    classified: after.batches[retryBatch ?? '']?.outcomes?.[0]?.class === 'pr',
  };
  ctx.recorder.event('recovery.conductor', { checks, testPasses: Number(pass[1]), prState: 'simulated-open' });
  return Object.values(checks).every(Boolean) ? { ok: true as const } : simWorldFailure('recovery conductor mismatch', JSON.stringify(checks));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-5F165F691E3F737705EF-PROOF',
  title: 'Host-exec recovery, retry pin and simulated open PR harvest',
  run: recoveryProof,
}];
