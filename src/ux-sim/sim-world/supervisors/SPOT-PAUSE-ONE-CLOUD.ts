import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setOpsValue } from '../../../kit/ops-values/live.js';
import { liveDeps, loadFleet, loadSpotPolicy, nodeLaunch, rankOffers, runSpotNode, subscribeSpotBudget, type SpotDeps } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

async function run(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const fail = (reason: string, data: unknown): SimWorldScenarioOutcome => ({ ok: false, reason, diff: JSON.stringify(data) });
  const stateRoot = join(ctx.universeRoot, 'spot-pause');
  const now = new Date('2026-12-22T12:00:00Z');
  const expiryMs = +now + 3_600_000;

  // 1. Read the real policy before any ops-value override.
  const basePolicy = loadSpotPolicy(undefined, stateRoot, now);
  const onDemand = Object.fromEntries(basePolicy.offers.map(o => [o.type, o.maxHourlyUsd]));
  const prices = Object.fromEntries(basePolicy.offers.map(o => [o.id, o.maxHourlyUsd / 2]));
  const baseRanked = rankOffers(basePolicy, { prices, onDemand, hold: null, spentUsd: 0 });
  const gcpOffers = basePolicy.offers.filter(o => o.provider === 'gcp' && o.market === 'spot');
  const awsOffers = basePolicy.offers.filter(o => o.provider === 'aws' && o.market === 'spot');
  const azureOffers = basePolicy.offers.filter(o => o.provider === 'azure' && o.market === 'spot');
  if (!gcpOffers.length || !awsOffers.length || !azureOffers.length) {
    return fail('missing-providers-in-policy', { gcp: gcpOffers.length, aws: awsOffers.length, azure: azureOffers.length });
  }
  if (!gcpOffers.every(o => baseRanked.usable.some(u => u.offer.id === o.id))) {
    return fail('gcp-not-usable-in-baseline', baseRanked.skipped);
  }

  // 2. Unknown or malformed provider lists must be refused by the ops-values door.
  const badUnknown = await setOpsValue({
    key: 'guardian-spot-workers.yaml#spot.paused_providers',
    value: 'unknown-cloud',
    by: 'OP',
    why: 'invalid provider test',
  }, { stateRoot, now });
  if (badUnknown.ok) return fail('accepted-unknown-provider', badUnknown);

  const badMixedNone = await setOpsValue({
    key: 'guardian-spot-workers.yaml#spot.paused_providers',
    value: 'none,gcp',
    by: 'OP',
    why: 'invalid none+provider test',
  }, { stateRoot, now });
  if (badMixedNone.ok) return fail('accepted-none-with-provider', badMixedNone);

  // 3. Pause GCP via the real ops-values ledger with an expiry.
  const pauseGcp = await setOpsValue({
    key: 'guardian-spot-workers.yaml#spot.paused_providers',
    value: 'gcp',
    by: 'OP',
    why: 'GCP failed 6 of 6 launches',
    untilMs: expiryMs,
  }, { stateRoot, now });
  if (!pauseGcp.ok) return fail('set-paused-gcp-failed', pauseGcp);

  // 4. Read the real policy again and verify rankOffers skips GCP with the paused reason.
  const pausedPolicy = loadSpotPolicy(undefined, stateRoot, now);
  const pausedRanked = rankOffers(pausedPolicy, { prices, onDemand, hold: null, spentUsd: 0 });
  const gcpSkipped = gcpOffers.every(o => pausedRanked.skipped.some(s => s.id === o.id && s.why.includes('paused provider') && s.why.includes('gcp')));
  const gcpUsable = pausedRanked.usable.some(u => u.offer.provider === 'gcp');
  const awsUsable = awsOffers.every(o => pausedRanked.usable.some(u => u.offer.id === o.id));
  if (!gcpSkipped || gcpUsable || !awsUsable) {
    return fail('rankOffers-did-not-skip-paused-gcp', {
      gcpSkipped,
      gcpUsable,
      awsUsable,
      gcpSkips: pausedRanked.skipped.filter(s => gcpOffers.some(o => o.id === s.id)),
    });
  }

  // 5. Walk the real launch node with external actuator mocked; GCP must never be launched.
  mkdirSync(join(stateRoot, 'spot-workers'), { recursive: true });
  writeFileSync(join(stateRoot, 'spot-workers', 'facts.json'), JSON.stringify({
    at: now.toISOString(),
    phase: 'hq_on_cloud',
    load: {},
    leases: [],
    monthSpendUsd: 0,
    runRateUsd: 0,
    hoursLeft: 400,
    spotMonthUsd: 0,
    autoscale: { at: now.toISOString(), pressureOn: true, sustained: true, why: 'queued work', onDemandStartAllowed: false },
    demand: { extra: 2, why: 'queued work' },
  }));
  let seq = 0;
  const launchedProviders: string[] = [];
  const deps: SpotDeps = {
    ...liveDeps({ input: { vars: { seatState: stateRoot, stateRoot } } }),
    root: stateRoot,
    stateRoot,
    now,
    policy: pausedPolicy,
    newHost: () => `spot-sim-${++seq}`,
    newWorkHold: () => null,
    meter() {},
    meshPeers: () => [],
    ratesTsv: () => pausedPolicy.offers.map(o => ['vm', o.type, o.region, 'linux', o.maxHourlyUsd].join('\t')).join('\n'),
    spotAsync: async (step, host, args) => {
      if (step === 'launch') launchedProviders.push(String(args?.provider ?? ''));
      const replies = {
        price: { usd: 0.1 },
        score: { score: 8 },
        quota: { pool: 'spot', available: 100, units: 8 },
        launch: { instanceId: host },
      };
      if (!(step in replies)) throw Error(step);
      return { status: 0, stdout: JSON.stringify(replies[step as keyof typeof replies]), stderr: '' };
    },
  };
  await runSpotNode('launch', deps);
  const launchedWorkers = loadFleet(stateRoot).workers.filter(w => w.state === 'joining');
  if (launchedProviders.includes('gcp') || launchedWorkers.some(w => w.provider === 'gcp') || launchedWorkers.length === 0) {
    return fail('launch-used-paused-provider', { launchedProviders, launchedWorkers: launchedWorkers.map(w => w.provider) });
  }

  // 6. Pause multiple providers (gcp,azure) and verify both are skipped while aws stays open.
  const pauseTwo = await setOpsValue({
    key: 'guardian-spot-workers.yaml#spot.paused_providers',
    value: 'gcp,azure',
    by: 'OP',
    why: 'pause gcp and azure',
    untilMs: expiryMs,
  }, { stateRoot, now });
  if (!pauseTwo.ok) return fail('set-paused-two-failed', pauseTwo);

  const beforeExpiry = new Date(expiryMs - 1);
  const twoPausedPolicy = loadSpotPolicy(undefined, stateRoot, beforeExpiry);
  const twoPausedRanked = rankOffers(twoPausedPolicy, { prices, onDemand, hold: null, spentUsd: 0 });
  const bothSkipped = [...gcpOffers, ...azureOffers].every(o =>
    twoPausedRanked.skipped.some(s => s.id === o.id && s.why.includes('paused provider') && s.why.includes(o.provider)));
  const awsStillUsable = awsOffers.every(o => twoPausedRanked.usable.some(u => u.offer.id === o.id));
  if (!bothSkipped || !awsStillUsable) {
    return fail('multi-provider-pause-failed', { bothSkipped, awsStillUsable });
  }

  // 7. At the exact moment of expiry, the pause expires and GCP + Azure are usable again.
  const atExpiry = new Date(expiryMs);
  const expiredPolicy = loadSpotPolicy(undefined, stateRoot, atExpiry);
  const expiredRanked = rankOffers(expiredPolicy, { prices, onDemand, hold: null, spentUsd: 0 });
  const reopened = [...gcpOffers, ...azureOffers].every(o => expiredRanked.usable.some(u => u.offer.id === o.id));
  if (!reopened) return fail('pause-did-not-expire', expiredRanked.skipped);

  // 8. Mid-launch ledger change during price/quota lookup must propagate via subscribeSpotBudget.
  const liveRoot = join(ctx.universeRoot, 'spot-pause-live');
  mkdirSync(join(liveRoot, 'spot-workers'), { recursive: true });
  writeFileSync(join(liveRoot, 'spot-workers', 'facts.json'), JSON.stringify({
    at: now.toISOString(),
    phase: 'hq_on_cloud',
    load: {},
    leases: [],
    monthSpendUsd: 0,
    runRateUsd: 0,
    hoursLeft: 400,
    spotMonthUsd: 0,
    autoscale: { at: now.toISOString(), pressureOn: true, sustained: true, why: 'queued work', onDemandStartAllowed: false },
    demand: { extra: 2, why: 'queued work' },
  }));
  const livePolicy = loadSpotPolicy(undefined, liveRoot, now);
  const liveAws = livePolicy.offers.find(o => o.provider === 'aws' && o.market === 'spot')!;
  const liveGcp = livePolicy.offers.find(o => o.provider === 'gcp' && o.market === 'spot')!;
  livePolicy.offers = [liveAws, liveGcp];
  writeFileSync(join(liveRoot, 'spot-workers', 'fleet.json'), JSON.stringify({
    workers: [{
      host: 'old-aws', offerId: liveAws.id, provider: liveAws.provider, market: liveAws.market,
      region: liveAws.region, zone: liveAws.zone, type: liveAws.type, imageFamily: liveAws.imageFamily,
      prepId: 'p1', instanceId: 'i-old', publicIp: null, tailnetIp: null, hourlyUsd: 0.2,
      state: 'joining', launchedAt: now.toISOString(), stateAt: now.toISOString(),
    }],
    preemptions: [],
    lastLaunchAt: null,
    massHoldUntil: null,
  }));
  let liveSeq = 0;
  let midLaunchPaused = false;
  const liveLaunchedProviders: string[] = [];
  const liveLaunchDeps: SpotDeps = {
    ...liveDeps({ input: { vars: { seatState: liveRoot, stateRoot: liveRoot } } }),
    root: liveRoot,
    stateRoot: liveRoot,
    now,
    policy: livePolicy,
    machineScale: { stateRoot: liveRoot, world: () => ({ hosts: [], retiredHosts: [] }) },
    newHost: () => `spot-live-${++liveSeq}`,
    newWorkHold: () => null,
    meter() {},
    meshPeers: () => [],
    ratesTsv: () => livePolicy.offers.map(o => [
      o.provider === 'gcp' && o.market === 'spot' ? 'vm-spot' : 'vm',
      o.type,
      o.region,
      'linux',
      o.provider === 'gcp' ? 0.05 : o.maxHourlyUsd,
    ].join('\t')).join('\n'),
    spotAsync: async (step, host, args) => {
      if ((step === 'price' || step === 'quota') && !midLaunchPaused) {
        midLaunchPaused = true;
        const midPause = await setOpsValue({
          key: 'guardian-spot-workers.yaml#spot.paused_providers',
          value: 'gcp',
          by: 'OP',
          why: 'mid-launch pause during price/quota lookup',
          untilMs: expiryMs,
        }, { stateRoot: liveRoot, now });
        if (!midPause.ok) throw Error(`mid-launch setOpsValue failed: ${JSON.stringify(midPause)}`);
        await Bun.sleep(50);
      }
      if (step === 'launch') liveLaunchedProviders.push(String(args?.provider ?? ''));
      const replies = {
        price: { usd: args?.provider === 'gcp' ? 0.05 : 0.25 },
        score: { score: args?.provider === 'gcp' ? 10 : 5 },
        quota: { pool: `spot-${String(args?.provider ?? 'unknown')}`, available: 100, units: 8 },
        launch: { instanceId: host },
      };
      if (!(step in replies)) throw Error(step);
      return { status: 0, stdout: JSON.stringify(replies[step as keyof typeof replies]), stderr: '' };
    },
  };
  await runSpotNode('launch', liveLaunchDeps);
  const liveWorkers = loadFleet(liveRoot).workers.filter(w => w.state === 'joining');
  if (!midLaunchPaused || liveLaunchedProviders.includes('gcp') || liveWorkers.some(w => w.provider === 'gcp') || liveWorkers.length === 0) {
    return fail('mid-launch-pause-ignored', { midLaunchPaused, liveLaunchedProviders, liveWorkers: liveWorkers.map(w => w.provider) });
  }

  // 9. Explicit on-demand supply request (request.regular) must keep on-demand candidates even when spot is paused.
  const odRoot = join(ctx.universeRoot, 'spot-pause-od');
  mkdirSync(join(odRoot, 'spot-workers'), { recursive: true });
  writeFileSync(join(odRoot, 'spot-workers', 'facts.json'), JSON.stringify({
    at: now.toISOString(),
    phase: 'hq_on_cloud',
    load: {},
    leases: [],
    monthSpendUsd: 0,
    runRateUsd: 0,
    hoursLeft: 400,
    spotMonthUsd: 0,
  }));
  const pauseAll = await setOpsValue({
    key: 'guardian-spot-workers.yaml#spot.paused_providers',
    value: 'aws,gcp,azure',
    by: 'OP',
    why: 'pause all spot providers while allowing explicit on-demand',
    untilMs: expiryMs,
  }, { stateRoot: odRoot, now });
  if (!pauseAll.ok) return fail('pause-all-failed', pauseAll);
  const odPolicy = loadSpotPolicy(undefined, odRoot, now);
  let odSeq = 0;
  const odLaunchedMarkets: string[] = [];
  const odDeps: SpotDeps = {
    ...liveDeps({ input: { vars: { seatState: odRoot, stateRoot: odRoot } } }),
    root: odRoot,
    stateRoot: odRoot,
    now,
    policy: odPolicy,
    newHost: () => `od-sim-${++odSeq}`,
    newWorkHold: () => null,
    meter() {},
    meshPeers: () => [],
    ratesTsv: () => [...odPolicy.offers, ...odPolicy.replaceOffers].map(o => ['vm', o.type, o.region, 'linux', o.maxHourlyUsd].join('\t')).join('\n'),
    spotAsync: async (step, host, args) => {
      if (step === 'launch') odLaunchedMarkets.push(String(args?.market ?? ''));
      const replies = {
        price: { usd: 0.1 },
        score: { score: 8 },
        launch: { instanceId: host },
      };
      if (!(step in replies)) throw Error(step);
      return { status: 0, stdout: JSON.stringify(replies[step as keyof typeof replies]), stderr: '' };
    },
  };
  const regularOut = await nodeLaunch(odDeps, undefined, {
    regular: true,
    ttlMin: 60,
    ramGiB: 32,
    budgetUsd: 5,
    reason: 'Approved on-demand supply during spot pause',
    requester: 'OP',
  });
  const spotOnlyOut = await nodeLaunch(odDeps, undefined, {
    regular: false,
    ttlMin: 60,
    ramGiB: 32,
    budgetUsd: 5,
    reason: 'Spot only during spot pause',
    requester: 'OP',
  });
  const odWorkers = loadFleet(odRoot).workers.filter(w => w.state === 'joining');
  if (regularOut.outcome !== 'ok' || odLaunchedMarkets.includes('spot') || !odLaunchedMarkets.includes('on-demand')
    || odWorkers.length === 0 || odWorkers.some(w => w.market !== 'on-demand') || spotOnlyOut.outcome !== 'none') {
    return fail('regular-request-blocked-by-spot-pause', {
      regularOut,
      spotOnlyOut,
      odLaunchedMarkets,
      odWorkers: odWorkers.map(w => ({ provider: w.provider, market: w.market })),
    });
  }

  // 10. [single-offer-mid-launch-pause] Explicit single spot offer must not reserve or launch if paused during price/quota lookup.
  const singleRoot = join(ctx.universeRoot, 'spot-pause-single');
  mkdirSync(join(singleRoot, 'spot-workers'), { recursive: true });
  writeFileSync(join(singleRoot, 'spot-workers', 'facts.json'), JSON.stringify({
    at: now.toISOString(),
    phase: 'hq_on_cloud',
    load: {},
    leases: [],
    monthSpendUsd: 0,
    runRateUsd: 0,
    hoursLeft: 400,
    spotMonthUsd: 0,
  }));
  const singlePolicy = loadSpotPolicy(undefined, singleRoot, now);
  const singleGcp = singlePolicy.offers.find(o => o.provider === 'gcp' && o.market === 'spot')!;
  let singleSeq = 0;
  let singleMidPaused = false;
  const singleLaunchedProviders: string[] = [];
  const singleDeps: SpotDeps = {
    ...liveDeps({ input: { vars: { seatState: singleRoot, stateRoot: singleRoot } } }),
    root: singleRoot,
    stateRoot: singleRoot,
    now,
    policy: singlePolicy,
    newHost: () => `single-sim-${++singleSeq}`,
    newWorkHold: () => null,
    meter() {},
    meshPeers: () => [],
    ratesTsv: () => singlePolicy.offers.map(o => [o.provider === 'gcp' ? 'vm-spot' : 'vm', o.type, o.region, 'linux', o.maxHourlyUsd].join('\t')).join('\n'),
    spotAsync: async (step, host, args) => {
      if ((step === 'price' || step === 'quota') && !singleMidPaused) {
        singleMidPaused = true;
        const pauseRes = await setOpsValue({
          key: 'guardian-spot-workers.yaml#spot.paused_providers',
          value: 'gcp',
          by: 'OP',
          why: 'single-offer-mid-launch-pause',
          untilMs: expiryMs,
        }, { stateRoot: singleRoot, now });
        if (!pauseRes.ok) throw Error(`single-offer mid-launch setOpsValue failed: ${JSON.stringify(pauseRes)}`);
        await Bun.sleep(50);
      }
      if (step === 'launch') singleLaunchedProviders.push(String(args?.provider ?? ''));
      const replies = {
        price: { usd: 0.05 },
        score: { score: 10 },
        quota: { pool: 'spot-gcp', available: 100, units: 8 },
        launch: { instanceId: host },
      };
      if (!(step in replies)) throw Error(step);
      return { status: 0, stdout: JSON.stringify(replies[step as keyof typeof replies]), stderr: '' };
    },
  };
  const stopSingleSub = subscribeSpotBudget(singleRoot, singlePolicy, () => now);
  let singleOut;
  try {
    singleOut = await nodeLaunch(singleDeps, singleGcp);
  } finally {
    stopSingleSub();
  }
  const singleWorkers = loadFleet(singleRoot).workers.filter(w => w.provider === 'gcp');
  if (!singleMidPaused || singleOut.outcome !== 'none' || !String(singleOut.why ?? '').includes('paused provider (gcp)')
    || singleLaunchedProviders.includes('gcp') || singleWorkers.length > 0) {
    return fail('single-offer-mid-launch-pause-failed', {
      singleMidPaused,
      singleOut,
      singleLaunchedProviders,
      singleWorkers: singleWorkers.map(w => ({ host: w.host, provider: w.provider, state: w.state })),
    });
  }

  ctx.recorder.event('spot-pause-one-cloud', {
    gcpSkipped,
    launchedProviders,
    bothSkipped,
    reopened,
    liveLaunchedProviders,
    odLaunchedMarkets,
    singleOut,
  });
  return { ok: true };
}

export const simWorldScenarios: SimWorldScenario[] = [{
  id: 'SPOT-PAUSE-ONE-CLOUD',
  title: 'One ops value pauses providers with an expiry and rankOffers skips them',
  run,
}];
