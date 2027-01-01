// SPOT-OWN-RETIRE-IS-NOT-A-RECLAIM — Our own retirements write no spot-preempt notice.
// Drives the real spot-workers entry points (nodeRetire, runSpotNode('watch'), runSpotNode('report'), massHold)
// against synthetic cloud/tailnet devices inside ctx.universeRoot (via spotWorld).
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { massHold, nodeRetire, runSpotNode } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export async function verifySpotOwnRetireIsNotAReclaimAsync(universeRoot: string) {
  let calls = 0;

  // Case 1: Own retirement with tailnet deletion pending -> cloud terminates -> watch skips it (no preempt notice) -> report settles to failed.
  const pendingRoot = join(universeRoot, 'own-name-left');
  const w1 = spotWorld(pendingRoot);
  let pendingState = '';
  let pendingFailureAt: string | undefined;
  let pendingFlag: boolean | undefined;
  let pendingPreemptions = -1;
  let pendingNoticeReason: string | undefined;
  let pendingGoingAwayExists = false;
  let settledState = '';
  let settledFlag: boolean | undefined;
  try {
    let stuck = true;
    const d1 = {
      ...w1.deps(),
      removeTailnet: async () => {
        if (stuck) throw new Error('timed out');
      },
    };
    const offer = d1.policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    const at = d1.now.toISOString();
    const host = 'spot-aws-end-0';
    const dir = join(w1.root, 'spot-workers');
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
            instanceId: 'i-0',
            publicIp: null,
            tailnetIp: null,
            hourlyUsd: 0.1,
          },
        ],
        preemptions: [],
      }),
    );
    w1.cloud[host] = { state: 'running' };

    await nodeRetire(d1, host);
    calls++;
    w1.cloud[host] = { state: 'terminated', reason: 'Client.UserInitiatedShutdown' };
    await runSpotNode('watch', d1);
    calls++;
    await runSpotNode('watch', d1);
    calls++;

    const row1 = w1.fleet().workers[0]!;
    pendingState = row1.state;
    pendingFailureAt = row1.failureAt;
    pendingFlag = row1.tailnetDeletePending;
    pendingPreemptions = w1.fleet().preemptions.length;
    pendingNoticeReason = row1.notice?.reason;
    const noticePath = join(w1.root, 'spot-workers', 'going-away', `${host}.json`);
    pendingGoingAwayExists = existsSync(noticePath) && readFileSync(noticePath, 'utf8').includes('spot-preempt');

    assert.deepEqual(
      [pendingState, pendingFailureAt, pendingFlag, pendingPreemptions, pendingNoticeReason, pendingGoingAwayExists],
      ['draining', at, true, 0, undefined, false],
    );

    stuck = false;
    await runSpotNode('report', d1);
    calls++;
    await runSpotNode('report', d1);
    calls++;

    const row1After = w1.fleet().workers[0]!;
    settledState = row1After.state;
    settledFlag = row1After.tailnetDeletePending;
    assert.deepEqual([settledState, settledFlag, row1After.failureAt], ['failed', undefined, at]);
  } finally {
    w1.restoreEnv();
  }

  // Case 2: Multiple draining machines ended by user (instance-terminated-by-user) -> watch marks gone with no mass preemption hold.
  const ownRoot = join(universeRoot, 'own-end-pool');
  const w2 = spotWorld(ownRoot);
  let ownEndGone = 0;
  let ownEndOf = 0;
  let ownEndHold: string | null = null;
  try {
    const d2 = w2.deps();
    const offer = d2.policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    const at = d2.now.toISOString();
    const hosts = Array.from({ length: d2.policy.massPreemption.count }, (_, i) => `spot-aws-own-${i}`);
    ownEndOf = hosts.length;
    const dir = join(d2.root, 'spot-workers');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'fleet.json'),
      JSON.stringify({
        workers: hosts.map((host, i) => ({
          ...offer,
          offerId: offer.id,
          zone: `${offer.zone}-${i}`,
          host,
          state: 'draining',
          stateAt: at,
          launchedAt: at,
          instanceId: `i-own-${i}`,
          publicIp: null,
          tailnetIp: null,
          hourlyUsd: 0.1,
        })),
        preemptions: [],
      }),
    );
    for (const host of hosts) w2.cloud[host] = { state: 'terminated', reason: 'instance-terminated-by-user' };
    await runSpotNode('watch', w2.deps());
    calls++;
    ownEndGone = w2.fleet().workers.filter(x => x.state === 'gone').length;
    ownEndHold = massHold(w2.fleet(), d2.policy, w2.deps().now);
    assert.deepEqual([ownEndGone, ownEndHold, w2.fleet().preemptions.length], [ownEndOf, null, 0]);
  } finally {
    w2.restoreEnv();
  }

  // Case 3: Contrast — real cloud reclaim (Server.SpotInstanceTermination) still triggers mass preemption hold.
  const cloudRoot = join(universeRoot, 'cloud-reclaim-pool');
  const w3 = spotWorld(cloudRoot);
  let cloudReclaimHold: string | null = null;
  try {
    const d3 = w3.deps();
    const offer = d3.policy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
    const at = d3.now.toISOString();
    const hosts = Array.from({ length: d3.policy.massPreemption.count }, (_, i) => `spot-aws-reclaim-${i}`);
    const dir = join(d3.root, 'spot-workers');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'fleet.json'),
      JSON.stringify({
        workers: hosts.map((host, i) => ({
          ...offer,
          offerId: offer.id,
          zone: `${offer.zone}-${i}`,
          host,
          state: 'draining',
          stateAt: at,
          launchedAt: at,
          instanceId: `i-reclaim-${i}`,
          publicIp: null,
          tailnetIp: null,
          hourlyUsd: 0.1,
        })),
        preemptions: [],
      }),
    );
    for (const host of hosts) w3.cloud[host] = { state: 'terminated', reason: 'Server.SpotInstanceTermination' };
    await runSpotNode('watch', w3.deps());
    calls++;
    cloudReclaimHold = massHold(w3.fleet(), d3.policy, w3.deps().now);
    assert.ok(cloudReclaimHold && cloudReclaimHold.includes('mass preemption'), `expected mass preemption hold, got ${cloudReclaimHold}`);
  } finally {
    w3.restoreEnv();
  }

  return {
    calls,
    pendingState,
    pendingFailureAt,
    pendingFlag,
    pendingPreemptions,
    settledState,
    settledFlag,
    ownEndGone,
    ownEndOf,
    ownEndHold,
    cloudReclaimHold,
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'SPOT-OWN-RETIRE-IS-NOT-A-RECLAIM',
    title: 'Our own retirements write no spot-preempt notice',
    async run(ctx) {
      try {
        const res = await verifySpotOwnRetireIsNotAReclaimAsync(ctx.universeRoot);
        ctx.recorder.event('spot.own.retire', res);
        ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: res.calls });
        return { ok: true };
      } catch (e) {
        return simWorldFailure(e instanceof Error ? e.stack ?? e.message : String(e));
      }
    },
  },
];
