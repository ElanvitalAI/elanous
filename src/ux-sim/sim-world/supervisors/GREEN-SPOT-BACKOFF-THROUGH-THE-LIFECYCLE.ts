import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AssertionError } from 'node:assert';
import { resourceLedgerPath } from '../../../resource-ledger/resource-ledger.js';
import { writeHost } from '../../../resource-ledger/host-registry.js';
import { machineTrigger } from '../../../res-graphs/machine-trigger.js';
import { observeMachine } from '../../../res-graphs/machine-live.js';
import { emptyFleet, failureHolds, loadFleet, saveFleet, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

// Drive the shipped spot guardian and machine trigger; only the cloud and tailnet are simulated.
async function play(root: string, failure: boolean, arrives = false) {
  let queueDepth = failure ? 3 : 0;
  const ledger = resourceLedgerPath(root);
  const w = spotWorld(root, { worldLedgerPath: ledger, stageSlots: () => ({ stages: { test: { queueDepth, localRoom: 0 } } }) as StageSlots });
  try {
    const base = w.deps(), offer = base.policy.offers.find(o => o.market === 'spot')!;
    const host = base.newHost!(offer), at = w.now.toISOString(), ip = '100.64.0.1';
    const fact = { host, paid: true, paidApproved: true, hq: false, preemptible: true, roles: ['test'], health: 'healthy', priority: 1, ncpu: null, note: null, source: 'ledger', tags: ['cloud:aws', 'billing:spot'] } as const;
    const added = writeHost({ host, op: 'add', by: 'loop:guardian', kind: 'vm', health: 'ready', reason: 'Synthetic worker', addTags: [...fact.tags] }, { ledgerPath: ledger, now: w.now });
    if (added.result !== 'applied') throw Error('synthetic host registry: ' + added.result);
    w.cloud[host] = { state: 'running' }; w.registry[host] = {}; w.load[host] = failure ? 4 : 0;
    saveFleet(base, { ...emptyFleet(), workers: [{ host, stage: 'test', offerId: offer.id, provider: offer.provider, region: offer.region, market: offer.market, zone: offer.zone, type: offer.type, instanceId: host, state: 'ready', launchedAt: at, stateAt: at, roles: ['gate', 'test'], hourlyUsd: offer.maxHourlyUsd, publicIp: null, tailnetIp: ip, ...(failure ? {} : { firstWorkAt: at }) }] });
    const actions: string[] = [];
    const observe: typeof observeMachine = (r, h, e, d) => observeMachine(r, h, e, d, {
      network: async () => ({ lookup: async () => ({ id: 'device', name: host + '.test', addresses: [ip] }), remove: async () => { actions.push('delete-device'); }, rename: async () => {} }) as never,
      inventory: async () => ({ providers: [], hosts: [] }),
      run: async () => JSON.stringify({ Reservations: [{ Instances: [{ InstanceId: host, BlockDeviceMappings: [{ Ebs: { DeleteOnTermination: true } }] }] }] }),
      hosts: () => [fact] as never,
    });
    const lifecycle = async (d: ReturnType<typeof w.deps>) => {
      d.placedBatches = () => ({}); d.deskJobs = () => [];
      const result = await machineTrigger({ input: { stage: 'live', vars: { stateRoot: root, seatState: d.seatState } } }, false, d, () => [fact] as never, observe, host);
      actions.push('trigger:' + result.outcome + ':' + result.plan.map(p => p.reason).join(','));
      if (result.outcome !== 'ok' || result.plan.length !== 1) throw Error('machine trigger failed: ' + JSON.stringify(result));
      return 'retired' as const;
    };
    for (let minute = 0; minute <= 180; minute += 5, w.tick(5)) {
      if (failure && minute >= base.policy.fleet.firstWork!.ttlMin) queueDepth = 0;
      const d = w.deps(); d.worldHosts = () => [host]; d.placedBatches = () => ({}); d.deskRunning = () => ({});
      d.lifecycleIdle = () => lifecycle(d);
      await w.walk('guardian-spot-workers', d);
      if (w.cloud[host]?.state === 'terminated') break;
    }
    const row = loadFleet(base.root).workers.find(x => x.host === host)!;
    const holds = [...failureHolds(loadFleet(base.root), base.policy, w.now)];
    const lifecycleRows = readFileSync(join(root, 'machine-lifecycle/ledger.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const steps = lifecycleRows.map(x => x.step);
    const returnedAt = w.now.toISOString();
    const launchCount = () => w.calls.filter(c => c.startsWith('launch:')).length;
    let startsDuring = 0, startsOnArrival = 0, startsAfter = 0;
    if (failure) {
      w.setPressure(true); w.tick(5);
      const before = launchCount();
      const d = w.deps(); d.placedBatches = () => ({}); d.deskRunning = () => ({});
      await w.walk('guardian-spot-workers', d);
      startsDuring = launchCount() - before;
      if (arrives) {
        queueDepth = 3; w.tick(5);
        const beforeArrival = launchCount();
        const arrival = w.deps(); arrival.placedBatches = () => ({}); arrival.deskRunning = () => ({});
        await w.walk('guardian-spot-workers', arrival);
        startsOnArrival = launchCount() - beforeArrival;
      }
      queueDepth = 3; w.tick(base.policy.scaleUp.failureBackoffMin);
      const beforeAfter = launchCount();
      const next = w.deps(); next.placedBatches = () => ({}); next.deskRunning = () => ({});
      await w.walk('guardian-spot-workers', next);
      startsAfter = launchCount() - beforeAfter;
    } else w.tick(base.policy.scaleUp.failureBackoffMin + 1);
    const later = [...failureHolds(loadFleet(base.root), base.policy, w.now)];
    return { at: returnedAt, failureAt: row.failureAt ?? null, failureWhy: row.failureWhy ?? null, holds, later, startsDuring, startsOnArrival, startsAfter, steps, actions, cloud: w.cloud[host]?.state, state: row.state };
  } finally { w.restoreEnv(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GREEN-SPOT-BACKOFF-THROUGH-THE-LIFECYCLE',
  title: 'A failed idle spot rests launches through the shipped machine lifecycle, then the rest expires',
  async run(ctx) {
    const failures: string[] = [];
    const runCase = async (parts: string[], root: string, failure: boolean, arrives = false) => {
      try { return await play(root, failure, arrives); }
      catch (error) {
        for (const part of parts) failures.push(`${part} lifecycle completion differed: expected successful return, observed ${String(error).replace(/[\r\n\u2028\u2029]+/g, ' ')}.`);
        return null;
      }
    };
    // Some runner-mounted universe directories cannot reliably reopen the ledger for its
    // optimistic write check. Keep the whole simulated universe on the local temp filesystem.
    const root = mkdtempSync(join(existsSync('/tmp') ? '/tmp' : tmpdir(), 'spot-lifecycle-'));
    let failed: Awaited<ReturnType<typeof play>> | null;
    let clean: Awaited<ReturnType<typeof play>> | null;
    let arrived: Awaited<ReturnType<typeof play>> | null;
    try {
      failed = await runCase(['C1', 'U1'], join(root, 'failed'), true);
      clean = await runCase(['E1'], join(root, 'clean'), false);
      arrived = await runCase(['C1'], join(root, 'arrived'), true, true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    const check = (part: string, name: string, actual: unknown, expected: unknown) => {
      if (JSON.stringify(actual) !== JSON.stringify(expected)) failures.push(`${part} ${name} differed: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}.`);
    };
    if (failed) {
    check('C1', 'failure time', failed.failureAt, failed.at);
    check('C1', 'failure cause', failed.failureWhy, 'no first work');
    check('C1', 'global backoff', failed.holds, [['*', 'failed launch backoff (20분) · no first work']]);
    check('C1', 'starts during backoff', failed.startsDuring, 0);
    if (arrived) check('C1', 'starts when work arrives during backoff', arrived.startsOnArrival, 1);
    check('C1', 'starts after backoff', failed.startsAfter, 1);
    check('C1', 'expired backoff', failed.later, []);
    check('U1', 'failed spot was returned through the lifecycle', [failed.cloud, failed.actions], ['terminated', ['delete-device', 'trigger:ok:idle']]);
    check('U1', 'lifecycle ran its termination step', failed.steps.includes('terminate'), true);
    }
    if (clean) {
      check('E1', 'clean return has no failure or hold', [clean.failureAt, clean.failureWhy, clean.holds, clean.later], [null, null, [], []]);
      check('E1', 'clean spot was returned through the lifecycle', [clean.cloud, clean.actions], ['terminated', ['delete-device', 'trigger:ok:idle']]);
    }
    ctx.recorder.event('lifecycle-backoff', { failed, clean });
    if (failures.length) throw new AssertionError({ message: failures.join('\u2028') });
    return { ok: true };
  },
}];
