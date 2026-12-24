import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const id = 'FU-MAIN-0978A551C2B36C2E2F76';
const file = 'src/cli/land-train-cli.test.ts';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-0978A551C2B36C2E2F76-PROOF',
  title: 'Recovery test, failed placement retry, and open PR harvest',
  async run(ctx) {
    const test = Bun.spawnSync([process.execPath, 'test', file, '--test-name-pattern', 'live land train plan delegates to the extracted command and keeps invalid PR handling'], { cwd: process.cwd(), stdout: 'pipe', stderr: 'pipe' });
    const output = test.stdout.toString() + test.stderr.toString();
    ctx.recorder.event('recovery.test', { exitCode: test.exitCode, output });
    if (test.exitCode !== 0 || !/\b1 pass\b/.test(output) || !/\b0 fail\b/.test(output))
      return simWorldFailure('named recovery test did not pass', output);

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
      pinned: JSON.stringify(requeued?.files) === JSON.stringify([file]) && retry.outcome === 'placed' && world.launches[1]?.host === 'host-b' && JSON.stringify(world.launches[1]?.goals[0]?.files) === JSON.stringify([file]),
      harvested: harvest.outcome === 'ok' && JSON.stringify(harvest.queued) === '[321]' && openPr?.state === 'OPEN' && views > 0 && after.goals[id]?.status === 'done' && after.batches[retryBatch ?? '']?.outcomes?.[0]?.class === 'pr',
    };
    ctx.recorder.event('recovery.conductor', { checks, views });
    return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure('recovery conductor mismatch', JSON.stringify(checks));
  },
}];
