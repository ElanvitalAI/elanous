import { loadVmPolicy } from '../../../res-graphs/vm-lease.js';
import { deepStrictEqual, equal, ok, match } from 'node:assert/strict';
import type { SimWorldScenario } from '../types.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, nodeFacts, nodeLaunch, nodeJoin, nodeOnboard, nodeWatch, nodeReport, rankOffers, retryMachineOnboarding, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { lostWorkHours, type OfferValue } from '../../../res-graphs/spot-value.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

// Synthetic lifetimes: cheap loses 3 of 4 billed hours; stable loses 0.25 of 4. Expected costs are independent arithmetic.
export async function runSpotValueProof(universeRoot: string) {
  const root = mkdtempSync(join(universeRoot, 'spot-value-'));
  const world = spotWorld(root);
  try {
    const d = world.deps();
    const cheap = { ...d.policy.offers.find(o => o.provider === 'aws')!, id: 'cheap', maxHourlyUsd: 1 }; // 출처: 내부 문서 `GOAL-CLOUD-SPOT-PRICE-STABILITY-SCORE-V2` fixture.
    const stable = { ...d.policy.offers.find(o => o.provider === 'gcp')!, id: 'stable', maxHourlyUsd: 1 }; // 출처: 내부 문서 `GOAL-CLOUD-SPOT-PRICE-STABILITY-SCORE-V2` fixture.
    d.policy.offers = [cheap, stable]; d.policy.spot.spreadPools = 3;
    d.ratesTsv = () => [cheap, stable].map(o => `vm\t${o.type}\t${o.region}\tlinux\t1`).join('\n');
    const launchedAt = new Date(+d.now - 4 * 3600000).toISOString();
    const workers = [cheap, stable].map((o, i): SpotWorker => ({ ...o, offerId: o.id, host: `fixture-${i}`, state: 'retired',
      launchedAt, onboardedAt: new Date(Date.parse(launchedAt) + (i ? 0.25 : 1) * 3600000).toISOString(), endedAt: d.now.toISOString(),
      stateAt: d.now.toISOString(), instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: i ? 0.12 : 0.10,
      notice: i ? undefined : { schema: 1, host: `fixture-${i}`, writer: 'guardian.spot-watch', provider: o.provider,
        noticeAt: d.now.toISOString(), goneBy: d.now.toISOString(), reason: 'spot-preempt', source: 'cloud-api:terminated' }, lostWorkHours: i ? 0 : 2,
    }));
    const dir = join(d.root, 'spot-workers'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'fleet.json'), JSON.stringify({ ...emptyFleet(), workers }));
    const azure = loadVmPolicy().providers.azure!;
    if (azure.adapter !== 'azure-cli') throw Error('Azure adapter missing');
    const azureType = Object.keys(azure.sizes)[0]!;
    writeFileSync(join(d.root, 'vm-leases.json'), JSON.stringify([{ provider: 'azure', priority: 'spot', os: 'linux', size: azureType,
      location: azure.location, requestedAt: launchedAt, startedAt: workers[1]!.onboardedAt, stoppedAt: d.now.toISOString(), evictions: 0 }]));
    let spike = false, missing = false;
    const launch = d.spot.bind(d);
    d.spotAsync = async (step, host, o) => step === 'price' ? { status: 0, stderr: '', stdout: JSON.stringify({
      usd: o?.provider === 'azure' ? missing ? null : 0.14 : o?.id === 'cheap' ? 0.10 : missing ? null : spike ? 0.9 : 0.12,
    }) } : launch(step, host, o);
    world.setPressure(true);
    await nodeFacts(d);
    equal(world.calls.some(c => /^(price|score):/.test(c)), false, 'facts must not collect offer values');
    const result = await nodeLaunch(d);
    const values = (): Record<string, OfferValue> => JSON.parse(readFileSync(join(dir, 'offer-values.json'), 'utf8'));
    ok(Math.abs(values().cheap!.usefulHourUsd! - 0.4) < 1e-8);
    ok(Math.abs(values().stable!.usefulHourUsd! - 0.128) < 1e-8);
    ok(Math.abs(values()[`azure/${azure.location}/${azureType}`]!.usefulHourUsd! - 0.14933333) < 1e-8);
    const ranked = () => rankOffers(d.policy, { values: values(), prices: Object.fromEntries(Object.values(values()).map(v => [v.id, v.usd])),
      onDemand: { [cheap.type]: 1, [stable.type]: 1 }, hold: null, spentUsd: 0 });
    deepStrictEqual(ranked().usable.map(v => v.offer.id), ['stable', 'cheap']);
    equal(result.outcome, 'ok');
    match(world.calls.find(c => c.startsWith('launch:'))!, /:stable$/);
    ok(String(nodeReport(d, ['facts', 'launch', 'report']).comparison).includes('useful-hour $'));
    const launched = world.fleet();
    const refresh = async () => { writeFileSync(join(dir, 'fleet.json'), JSON.stringify({ ...emptyFleet(), workers })); await nodeLaunch(d); };
    spike = true; await refresh();
    match(ranked().skipped.find(v => v.id === 'stable')!.why, /^spike:/);
    missing = true; await refresh();
    equal(values().stable?.status, 'unknown');
    ok(Object.values(values()).filter(v => v.provider === 'azure').every(v => v.status === 'unknown' && v.usd === null));
    equal(ranked().skipped.some(v => /price unknown/.test(v.why)), false, 'GCP keeps its on-demand upper bound');
    d.policy.price.spikeRatio = 1.1;
    deepStrictEqual(ranked().usable.map(v => v.offer.id), ['cheap', 'stable']);
    equal(ranked().usable[1]?.hourlyUsd, 1);
    writeFileSync(join(dir, 'fleet.json'), JSON.stringify(launched));
    const work = join(root, 'work'); mkdirSync(work);
    writeFileSync(join(work, 'ledger.json'), JSON.stringify({ batches: { b: { host: 'fixture-0', state: 'placed', at: launchedAt, goals: ['g'] } } }));
    writeFileSync(join(work, 'checkpoints.json'), JSON.stringify({ goals: {} }));
    equal(lostWorkHours(work, 'fixture-0', d.now.toISOString()), 4);
    equal(lostWorkHours(undefined, 'fixture-0', d.now.toISOString()), undefined);
    equal(lostWorkHours(work, 'absent-worker', d.now.toISOString()), undefined);
    d.readyClock = () => new Date(+d.now + 15 * 60000); // Synthetic onboarding takes 15 minutes after the tick.
    await nodeJoin(d); await nodeOnboard(d);
    const admitted = world.fleet().workers.find(w => w.state === 'ready')!;
    equal(admitted.onboardedAt, d.readyClock().toISOString());
    writeFileSync(join(work, 'ledger.json'), JSON.stringify({ batches: { b: { host: admitted.host, state: 'placed', at: d.now.toISOString(), goals: ['g'] } } }));
    d.conductorDir = work; world.tick(60); d.now = world.now;
    world.cloud[admitted.host] = { state: 'terminated', reason: 'capacity' };
    await nodeWatch(d);
    equal(world.fleet().workers.find(w => w.host === admitted.host)?.lostWorkHours, 1);
  } finally { world.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CLOUD-SPOT-PRICE-STABILITY-SCORE-V2-PROOF', title: 'Useful-hour spot costs within the standing approval envelope',
  async run(ctx) { await runSpotValueProof(ctx.universeRoot); return { ok: true }; },
}, ...(['preempt', 'legacy'] as const).map<SimWorldScenario>(edge => ({
  id: `GOAL-PR49730-SPLIT-ONBOARDED-AT-${edge.toUpperCase()}`, title: `Onboarding clock survives ready-window repair: ${edge}`,
  async run(ctx: Parameters<SimWorldScenario['run']>[0]) { await runOnboardedAtProof(ctx.universeRoot, edge); return { ok: true }; },
}))];

// A busy worker re-enters onboarding through the public repair door before its next ready window.
export async function runOnboardedAtProof(universeRoot: string, edge: 'preempt' | 'legacy') {
  const root = mkdtempSync(join(universeRoot, 'onboarded-at-'));
  const world = spotWorld(root);
  try {
    const d = world.deps(); world.setPressure(true);
    await nodeFacts(d); await nodeLaunch(d); await nodeJoin(d);
    const first = new Date(+d.now + 15 * 60000).toISOString();
    d.readyClock = () => new Date(first);
    await nodeOnboard(d);
    const admitted = world.fleet().workers.find(w => w.state === 'ready')!;
    equal(admitted.onboardedAt, first);
    world.load[admitted.host] = 8; world.tick(60); d.now = world.now;
    await nodeFacts(d);
    retryMachineOnboarding(d, admitted);
    equal(world.fleet().workers.find(w => w.host === admitted.host)!.leftReadyAt, d.now.toISOString());
    d.readyClock = () => new Date(+d.now + 15 * 60000);
    await nodeOnboard(d, admitted.host);
    const current = () => world.fleet().workers.find(w => w.host === admitted.host)!;
    equal(current().state, 'ready'); equal(current().onboardedAt, first);
    equal(current().readyAt, d.now.toISOString()); equal(current().leftReadyAt, undefined);
    world.tick(60); d.now = world.now;
    if (edge === 'preempt') {
      world.cloud[admitted.host] = { state: 'terminated', reason: 'capacity' };
      await nodeWatch(d);
      equal(current().state, 'gone'); equal(current().onboardedAt, first);
      equal(current().readyAt, new Date(+d.now - 60 * 60000).toISOString());
    } else {
      const fleet = world.fleet(); delete fleet.workers.find(w => w.host === admitted.host)!.onboardedAt;
      writeFileSync(join(d.root, 'spot-workers/fleet.json'), JSON.stringify(fleet));
    }
    // Exercise the admitted collector, not valueOffer directly. Missing old evidence must stay unknown.
    const fleet = world.fleet();
    fleet.workers = [current()];
    writeFileSync(join(d.root, 'spot-workers/fleet.json'), JSON.stringify(fleet));
    world.load[admitted.host] = 8; world.setPressure(true); await nodeFacts(d);
    await nodeLaunch(d);
    const values = JSON.parse(readFileSync(join(d.root, 'spot-workers/offer-values.json'), 'utf8'));
    equal(values[admitted.offerId].coldStartP50Min, edge === 'preempt' ? 15 : null);
    if (edge === 'legacy') equal(values[admitted.offerId].status, 'unknown');
  } finally { world.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
}
