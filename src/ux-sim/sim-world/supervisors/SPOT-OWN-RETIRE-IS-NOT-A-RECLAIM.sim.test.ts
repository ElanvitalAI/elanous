import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { nodeRetire, runSpotNode } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios, verifySpotOwnRetireIsNotAReclaimAsync } from './SPOT-OWN-RETIRE-IS-NOT-A-RECLAIM.js';

const id = 'SPOT-OWN-RETIRE-IS-NOT-A-RECLAIM';
const ref = `supervisors/${id}`;

test(`${id} is registered in supervisors world pack and expect file`, () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  expect(read('src/ux-sim/worlds/expect/supervisors/spot-own-retire-is-not-a-reclaim.json').entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test(`${id} passes on both engines`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'spot-own-retire-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const summary = await runSimWorlds({
      worldId: 'supervisors',
      seed: 1,
      engine: 'both',
      only: id,
      expectBaseFile: null,
      runId: `${id}-seed-1`,
      stateRoot,
      packRoot,
      expectFile: join(packRoot, 'sim-world-expect.json'),
      isolate: 'inline',
    });
    expect(summary.scenarios.map(({ scenario, engine, expected, actual, verdict }) => [scenario, engine, expected, actual, verdict])).toEqual([
      [id, 'legacy', 'green', 'pass', 'pass'],
      [id, 'graph', 'green', 'pass', 'pass'],
    ]);
    expect(summary.ok).toBe(true);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 240_000);

test('disabling mutation: without tailnetDeletePending exclusion in watch, cloud termination is misrecorded as gone/reclaim', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spot-own-retire-mut-'));
  const w = spotWorld(root);
  try {
    const res = await verifySpotOwnRetireIsNotAReclaimAsync(join(root, 'baseline'));
    expect(res.pendingState).toBe('draining');
    expect(res.pendingPreemptions).toBe(0);

    // Mutate fleet.json to drop tailnetDeletePending (simulating pre-#53745 watch eligibility)
    const d = { ...w.deps(), removeTailnet: async () => { throw new Error('timed out'); } };
    const offer = d.policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    const at = d.now.toISOString();
    const host = 'spot-aws-mut-0';
    const dir = join(w.root, 'spot-workers');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'fleet.json'),
      JSON.stringify({
        workers: [
          {
            ...offer,
            offerId: offer.id,
            host,
            state: 'joining',
            stateAt: at,
            launchedAt: at,
            instanceId: 'i-mut-0',
            publicIp: null,
            tailnetIp: null,
            hourlyUsd: 0.1,
          },
        ],
        preemptions: [],
      }),
    );
    w.cloud[host] = { state: 'running' };
    await nodeRetire(d, host);

    // Disabling mutation: remove tailnetDeletePending so watch treats it as eligible
    const fleetPath = join(dir, 'fleet.json');
    const mutated = JSON.parse(readFileSync(fleetPath, 'utf8'));
    delete mutated.workers[0].tailnetDeletePending;
    writeFileSync(fleetPath, JSON.stringify(mutated));

    w.cloud[host] = { state: 'terminated', reason: 'Server.SpotInstanceTermination' };
    await runSpotNode('watch', d);
    const row = w.fleet().workers[0]!;
    expect(row.state).toBe('gone');
    expect(row.notice?.reason).toBe('spot-preempt');
    expect(w.fleet().preemptions.length).toBe(1);
  } finally {
    w.restoreEnv();
    rmSync(root, { recursive: true, force: true });
  }
});
