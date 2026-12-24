import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-C3238D1E75AB9449FE8E';
const file = 'src/seat/model-by-difficulty-sim.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: `GOAL-${id}-PROOF`,
  title: 'Recovery test, pinned retry, and open PR harvest in an isolated conductor',
  async run(ctx) {
    // A positive test count and zero failures are required; errors and empty output are not green.
    const run = spawnSync(process.execPath, ['test', file], { encoding: 'utf8', timeout: 60_000 });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    if (run.error || run.status !== 0 || !/\b[1-9]\d* pass\b/.test(output) || !/\b0 fail\b/.test(output)) {
      return simWorldFailure('focused test did not pass', `exit=${run.status} error=${String(run.error)}\n${output.slice(-4000)}`);
    }
    ctx.recorder.event('focused-test-green', { file });
    let batch = '', views = 0;
    const world = rig(join(ctx.universeRoot, 'conductor'), id, () => false, {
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
      pinned: JSON.stringify(requeued?.files) === JSON.stringify([file]) && retry.outcome === 'placed' && world.launches[1]?.host === 'host-b' && JSON.stringify(world.launches[1]?.goals[0]?.files) === JSON.stringify([file]),
      harvested: harvest.outcome === 'ok' && JSON.stringify(harvest.queued) === '[321]' && openPr?.state === 'OPEN' && views > 0 && after.goals[id]?.status === 'done' && after.batches[retryBatch ?? '']?.outcomes?.[0]?.class === 'pr',
    };
    ctx.recorder.event('conductor-recovery', checks);
    return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure('conductor recovery mismatch', JSON.stringify(checks));
  },
}];
