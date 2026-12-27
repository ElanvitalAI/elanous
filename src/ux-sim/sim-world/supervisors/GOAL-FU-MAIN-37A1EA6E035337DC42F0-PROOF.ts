import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { nodeAutopsy, nodeHarvest, nodePlace, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioOutcome } from '../types.js';

const goal = 'FU-MAIN-37A1EA6E035337DC42F0';
const file = 'src/loops/trigger-cli.test.ts';
const repo = resolve(import.meta.dir, '../../../..');

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-37A1EA6E035337DC42F0-PROOF',
  title: 'Trigger recovery test, failed capsule retry, and open PR harvest',
  async run(ctx): Promise<SimWorldScenarioOutcome> {
    // Filter the three named tests: a missing or skipped test cannot count as green.
    const pattern = 'rail registration refreshes a trigger declared outside graphs/triggers|rail install pass: events-only skipped|list shows recorded skips per hour';
    const test = spawnSync(process.execPath, ['test', file, '--test-name-pattern', pattern, '--timeout', '20000'], { cwd: repo, encoding: 'utf8', timeout: 90000 });
    const output = `${test.stdout ?? ''}\n${test.stderr ?? ''}`;
    ctx.recorder.event('recovery.test', { status: test.status, output });
    if (test.error || test.status !== 0 || !/\b3 pass\b/.test(output) || !/\b0 fail\b/.test(output))
      return simWorldFailure('named trigger tests did not all pass', output.slice(-3000));

    let batch = '', views = 0;
    const world = rig(join(ctx.universeRoot, 'loop-agents', 'fleet-conductor'), goal, () => false, {
      readBatch: () => batch || null,
      prView: () => { views++; return { state: 'OPEN', branch: 'sim/change', head: 'a'.repeat(40), isDraft: true, labels: [], title: 'sim' }; },
    });
    world.hosts = ['host-a', 'host-b'];
    let deps = world.d(new Date('2026-12-12T12:00:00Z'));
    const initial = readLedger(deps);
    initial.goals[goal]!.files = [file];
    writeFileSync(join(world.dir, 'ledger.json'), JSON.stringify(initial));
    const first = nodePlace(deps);
    batch = JSON.stringify({ envelopes: [{ id: goal, state: 'failed', summary: 'ssh: connect to host host-a port 22: connection timed out' }] });
    const failure = nodeHarvest(deps);
    nodeAutopsy(deps);
    const requeued = readLedger(deps).goals[goal];
    batch = '';
    deps = world.d(new Date('2026-12-12T12:01:00Z'));
    const retry = nodePlace(deps);
    const retryBatch = world.launches[1]?.batch;
    batch = JSON.stringify({ envelopes: [{ id: goal, state: 'done', summary: `CHILD_RESULT ${goal} pr=321 head=aaaaaaaaaaaa` }] });
    const open = deps.ports.prView(321);
    const harvested = nodeHarvest(deps);
    const ledger = readLedger(deps);
    const checks = {
      first: first.outcome === 'placed' && world.launches[0]?.host === 'host-a',
      failure: failure.outcome === 'failures' && requeued?.status === 'verified' && requeued.cls === 'infra',
      pinned: JSON.stringify(requeued?.files) === JSON.stringify([file]) && retry.outcome === 'placed' && world.launches[1]?.host === 'host-b' && JSON.stringify(world.launches[1]?.goals[0]?.files) === JSON.stringify([file]),
      harvest: harvested.outcome === 'ok' && JSON.stringify(harvested.queued) === '[321]' && open?.state === 'OPEN' && views > 0 && ledger.goals[goal]?.status === 'done' && ledger.batches[retryBatch ?? '']?.outcomes?.[0]?.class === 'pr',
    };
    ctx.recorder.event('recovery.conductor', { checks, views });
    return Object.values(checks).every(Boolean) ? { ok: true } : simWorldFailure('recovery conductor mismatch', JSON.stringify(checks));
  },
}];
