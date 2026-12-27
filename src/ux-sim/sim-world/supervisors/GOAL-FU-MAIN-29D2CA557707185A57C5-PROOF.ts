import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const goal = 'FU-MAIN-29D2CA557707185A57C5';
const file = 'scripts/test-deterministic.test.ts';
const scene = 'GOAL-FU-MAIN-29D2CA557707185A57C5-PROOF';
const names = [
  'does not raise an alert when core.bare remains unchanged',
  'fails visibly when restoring core.bare does not reproduce the original values',
  'running every real historical alias explicitly executes its canonical tests',
];

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: scene,
  title: 'Run recovery checks and simulate re-placement and open PR harvest',
  async run(ctx) {
    const home = join(ctx.universeRoot, 'proof-home');
    mkdirSync(home, { recursive: true });
    const pattern = names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const result = spawnSync('bun', ['test', file, '-t', pattern], {
      cwd: resolve(import.meta.dir, '../../../..'), encoding: 'utf8', timeout: 180_000,
      env: { ...process.env, HOME: home },
    });
    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (result.status !== 0 || !/^\s*3 pass\s*$/m.test(output) || !/^\s*0 fail\s*$/m.test(output)) {
      return simWorldFailure('named recovery checks did not all pass', `status=${result.status}; error=${result.error?.message ?? 'none'}\n${output}`);
    }
    ctx.recorder.event('recovery.tests', { status: result.status, count: 3 });

    let batch = '';
    let views = 0;
    const world = rig(join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'), goal, () => false, {
      readBatch: () => batch || null,
      prView: pr => {
        views++;
        return pr === 321 ? { state: 'OPEN', branch: 'sim/change', head: 'a'.repeat(40), isDraft: true, labels: [], title: 'simulated repair' } : null;
      },
    });
    world.hosts = ['host-a', 'host-b'];
    let deps = world.d(new Date('2026-12-12T12:00:00Z'));
    const ledger = readLedger(deps);
    ledger.goals[goal]!.files = [file];
    writeFileSync(join(world.dir, 'ledger.json'), JSON.stringify(ledger));
    const first = nodePlace(deps);
    batch = JSON.stringify({ envelopes: [{ id: goal, state: 'failed', summary: 'ssh: connect to host host-a port 22: connection timed out' }] });
    const failed = nodeHarvest(deps);
    nodeAutopsy(deps);
    const requeued = readLedger(deps).goals[goal];
    batch = '';
    deps = world.d(new Date('2026-12-12T12:01:00Z'));
    const retry = nodePlace(deps);
    const retryBatch = world.launches[1]?.batch;
    batch = JSON.stringify({ envelopes: [{ id: goal, state: 'done', summary: `CHILD_RESULT ${goal} pr=321 head=aaaaaaaaaaaa` }] });
    const openPr = deps.ports.prView(321);
    const harvest = nodeHarvest(deps);
    const after = readLedger(deps);
    const checks = {
      first: first.outcome === 'placed' && world.launches[0]?.host === 'host-a',
      failed: failed.outcome === 'failures' && requeued?.status === 'verified' && requeued.cls === 'infra',
      pinned: JSON.stringify(requeued?.files) === JSON.stringify([file]) && retry.outcome === 'placed' && world.launches[1]?.host === 'host-b' && JSON.stringify(world.launches[1]?.goals[0]?.files) === JSON.stringify([file]),
      harvested: harvest.outcome === 'ok' && JSON.stringify(harvest.queued) === '[321]' && openPr?.state === 'OPEN' && views > 0 && after.goals[goal]?.status === 'done' && after.batches[retryBatch ?? '']?.outcomes?.[0]?.class === 'pr',
    };
    ctx.recorder.event('recovery.conductor', { simulated: true, checks, views });
    return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure('recovery conductor mismatch', JSON.stringify(checks));
  },
}];
