import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { ladderScene } from '../fleet/capsule-isolation-ladder.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext } from '../types.js';

const id = 'FU-MAIN-5C7CD6281CA46807F24E';
const file = 'src/ux-sim/sim-world/fleet/capsule-isolation-ladder.test.ts';

export async function recoveryProof(ctx: SimWorldScenarioContext) {
  const observed = await ladderScene(join(ctx.universeRoot, 'ladder'), 'mixed');
  ctx.recorder.event('recovery.ladder', observed);
  if (!observed.ok || JSON.stringify(observed.counts) !== '[8,4,3,2]' || observed.folders !== 2)
    return simWorldFailure('recovery ladder mismatch', JSON.stringify(observed));

  let batch = '', views = 0;
  const world = rig(join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'), id, () => false, {
    readBatch: () => batch || null,
    prView: () => { views++; return { state: 'OPEN', branch: 'sim/change', head: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', isDraft: true, labels: [], title: 'sim' }; },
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
    pinned: requeued?.status === 'verified' && JSON.stringify(requeued.files) === `["${file}"]`
      && retry.outcome === 'placed' && world.launches[1]?.host === 'host-b'
      && JSON.stringify(world.launches[1]?.goals[0]?.files) === `["${file}"]`,
    harvested: harvest.outcome === 'ok' && JSON.stringify(harvest.queued) === '[321]' && openPr?.state === 'OPEN' && views > 0
      && after.goals[id]?.status === 'done' && after.batches[retryBatch ?? '']?.outcomes?.[0]?.class === 'pr',
  };
  ctx.recorder.event('recovery.conductor', { checks, first: first.outcome, retry: retry.outcome, harvest: harvest.outcome, views });
  return Object.values(checks).every(Boolean) ? { ok: true as const } : simWorldFailure('recovery conductor mismatch', JSON.stringify(checks));
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id, title: 'Recovery ladder and conductor evidence', run: recoveryProof }];
