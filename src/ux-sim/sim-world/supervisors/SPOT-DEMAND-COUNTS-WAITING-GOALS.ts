import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { nodePlace } from '../../../kit/fleet-conductor/graph-nodes.js';
import { emptyFleet, nodeDecide, nodeGuard, nodeRetire, saveFleet, type SpotCandidate, type SpotFacts, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';
import { goal, world } from '../fleet/fleet-place-in-two-minutes.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-DEMAND-COUNTS-WAITING-GOALS',
  title: 'Goals left behind when a placement pass runs out of time are still counted as server demand',
  async run(ctx) {
    // Enter through refill, with only host/brain ports faked. Expected counts are independent literals.
    for (const row of [
      { name: 'one-seat-three-goals', hosts: ['h1'], count: 3, want: 2 },
      { name: 'two-seats-four-goals', hosts: ['h1', 'h2'], count: 4, want: 2 },
      { name: 'one-seat-one-goal', hosts: ['h1'], count: 1, want: 0 },
      { name: 'no-waiting-goals', hosts: ['h1', 'h2', 'h3', 'h4'], count: 0, want: 0 },
    ]) {
      const w = world(ctx.universeRoot, row.name, {
        hosts: row.hosts, goals: Array.from({ length: row.count }, (_, i) => goal(`G-${i + 1}`, 'verified')), batches: [],
      });
      const d = w.d('measure');
      await nodeRefill({ ...d, policy: { ...d.policy, refill: { ...d.policy.refill, placeBudgetSec: -1 } } });
      if (row.name === 'no-waiting-goals') await nodeRefill(d, undefined, ['h1']);
      const observed = JSON.parse(readFileSync(join(w.dir, 'place-stuck.json'), 'utf8')) as { placeable: number; ids: string[] };
      ctx.recorder.event('waiting-goals', { row: row.name, observed });
      if (observed.placeable !== row.want || observed.ids.length !== 0) {
        return simWorldFailure(`${row.name}: expected placeable ${row.want} and no stuck goals, got ${JSON.stringify(observed)}`);
      }
    }
    {
    // Four available seats, 79 goals. A fake host launch consumes the real 90-second
    // placement budget; the actual refill writes the demand and stuck list.
    const refill = world(ctx.universeRoot, 'timeout-79', {
      hosts: ['h1', 'h2', 'h3', 'h4'], goals: Array.from({ length: 79 }, (_, i) => goal(`G-${i + 1}`, 'verified')), batches: [],
    });
    const rd = refill.d('measure');
    const clock = Date.now, launch = rd.ports.launch;
    let elapsed = 0;
    rd.ports.launch = (...args) => { const answer = launch(...args); elapsed = 91_000; return answer; };
    try {
      Date.now = () => clock() + elapsed;
      await nodeRefill({ ...rd, deferLaunch: false, policy: { ...rd.policy, refill: { ...rd.policy.refill, placeBudgetSec: 90 } } });
    } finally { Date.now = clock; }
    const count = JSON.parse(readFileSync(join(refill.dir, 'place-stuck.json'), 'utf8')) as { placeable: number; ids: string[] };
    ctx.recorder.event('timeout-79', { count, elapsed, launches: refill.seen.launched });
    if (elapsed !== 91_000 || count.placeable !== 75 || count.ids.length !== 0) {
      return simWorldFailure(`timeout-79: expected elapsed 91000, placeable 75 and no stuck goals, got ${JSON.stringify({ elapsed, count })}`);
    }

    // nodeDecide's input is the guard's candidate contract; the cloud and model are fakes.
    for (const mode of ['zero', 'failed', 'waiting'] as const) {
      const w = spotWorld(join(ctx.universeRoot, `spot-${mode}`));
      try {
        const d = w.deps(), offer = d.policy.offers[0]!, at = d.now.toISOString();
        const workers: SpotWorker[] = Array.from({ length: 4 }, (_, i) => ({
          host: `idle-${i + 1}`, offerId: offer.id, provider: offer.provider, region: offer.region, market: offer.market,
          zone: offer.zone, type: offer.type, instanceId: `instance-${i + 1}`, state: 'ready', launchedAt: at, stateAt: at,
          hourlyUsd: 0, publicIp: null, tailnetIp: null,
        }));
        if (mode === 'failed') workers.push({ ...workers[0]!, host: 'failed', instanceId: 'failed-instance', state: 'failed' });
        for (const worker of workers) w.cloud[worker.host] = { state: 'running' };
        saveFleet(d, { ...emptyFleet(), workers });
        const idle: SpotCandidate[] = workers.filter(x => x.state === 'ready').map(x => ({ action: 'retire', host: x.host, allowed: true, idle: true, why: 'idle' }));
        const candidates: SpotCandidate[] = mode === 'zero' ? idle : mode === 'failed'
          ? [{ action: 'retire', host: 'failed', allowed: true, why: 'failed launch' }, { action: 'launch', host: null, allowed: true, why: 'waiting goals' }]
          : [{ action: 'launch', host: null, allowed: true, why: `${count.placeable} waiting goals` }, ...idle];
        const dir = join(d.root, 'spot-workers'); mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ ts: at, candidates }));
        const decision = await nodeDecide(d);
        const retired = await nodeRetire(d);
        const calls = w.calls.filter(c => c.startsWith('terminate:')).sort();
        const expectedCalls = mode === 'zero' ? idle.map(x => `terminate:${x.host}`).sort() : mode === 'failed' ? ['terminate:failed'] : [];
        const expectedDecision = mode === 'waiting' ? 'launch' : 'retire';
        ctx.recorder.event('spot-decision', { mode, decision, retired, calls });
        if (decision.outcome !== expectedDecision || (mode === 'waiting' && decision.decidedBy !== 'launch-first') || JSON.stringify(calls) !== JSON.stringify(expectedCalls)) {
          return simWorldFailure(`${mode}: expected decision ${expectedDecision}${mode === 'waiting' ? ' by launch-first' : ''} and terminate calls ${JSON.stringify(expectedCalls)}, got ${JSON.stringify({ decision, retired, calls })}`);
        }
      } finally { w.restoreEnv(); }
    }
    }
    const crowded = world(ctx.universeRoot, 'seventy-nine-waiting', {
      hosts: ['h1', 'spot-1', 'spot-2', 'spot-3', 'spot-4'],
      goals: Array.from({ length: 80 }, (_, i) => goal(`WAIT-${i + 1}`, 'verified')), batches: [],
    });
    const crowdedDeps = crowded.d('timed'), originalNow = Date.now, launch = crowdedDeps.ports.launch;
    let elapsed = 0;
    Date.now = () => originalNow() + elapsed;
    crowdedDeps.ports.launch = (...args) => { const result = launch(...args); elapsed = 90_001; return result; };
    try {
      await nodeRefill({ ...crowdedDeps, deferLaunch: false, policy: { ...crowdedDeps.policy, refill: { ...crowdedDeps.policy.refill, placeBudgetSec: 90 } } });
    } finally { Date.now = originalNow; }
    const waiting = JSON.parse(readFileSync(join(crowded.dir, 'place-stuck.json'), 'utf8')) as { placeable: number; ids: string[] };
    ctx.recorder.event('spot.seventy-nine.demand', { waiting, elapsed, launched: crowded.seen.launched });
    if (elapsed !== 90_001 || crowded.seen.launched.length !== 1 || waiting.placeable !== 75 || waiting.ids.length !== 0) {
      return simWorldFailure(`U1: expected one start, 79 still waiting after 90 seconds, demand 75 and no stuck goals; observed ${JSON.stringify({ elapsed, launched: crowded.seen.launched, waiting })}`);
    }
    const spot = spotWorld(join(ctx.universeRoot, 'waiting-spot-fleet'), { placedBatches: () => ({}), deskRunning: () => ({}) });
    try {
      const d = spot.deps(), offer = d.policy.offers.find(o => o.market === 'spot')!;
      const old = new Date(+d.now - (d.policy.fleet.idleMin + 30) * 60_000).toISOString();
      const workers: SpotWorker[] = ['spot-1', 'spot-2', 'spot-3', 'spot-4'].map(host => ({ host, offerId: offer.id, provider: offer.provider,
        market: offer.market, region: offer.region, zone: offer.zone, type: offer.type, instanceId: `i-${host}`, publicIp: null, tailnetIp: null,
        hourlyUsd: offer.maxHourlyUsd, state: 'ready', stage: 'impl', launchedAt: old, stateAt: old, readyAt: old, firstWorkAt: old, idleSince: old, lastBusyAt: old }));
      saveFleet(d, { ...emptyFleet(), workers });
      const facts: SpotFacts = { at: d.now.toISOString(), monthSpendUsd: 0, spotMonthUsd: 0, runRateUsd: 0, hoursLeft: 400,
        load: Object.fromEntries(workers.map(w => [w.host, 0])), leases: [], placed: {}, desk: {},
        autoscale: { at: d.now.toISOString(), pressureOn: true, sustained: true, why: 'waiting implementation goals', onDemandStartAllowed: false },
        demand: { extra: waiting.placeable, why: 'unplaced implementation goals',
          plan: [{ stage: 'impl', forecast: waiting.placeable, servable: waiting.placeable, workers: 5 }] } };
      const dir = join(d.root, 'spot-workers'); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'facts.json'), JSON.stringify(facts));
      nodeGuard(d);
      const decision = await nodeDecide(d);
      const retirement = await nodeRetire(d);
      const terminated = spot.calls.filter(c => c.startsWith('terminate:'));
      ctx.recorder.event('spot.waiting.decision', { decision, retirement, terminated });
      if (decision.outcome !== 'launch' || terminated.length !== 0) {
        return simWorldFailure(`U1: expected launch and four idle spots retained; observed ${JSON.stringify({ decision, retirement, terminated })}`);
      }
      // Exercise nodeDecide's input contract separately: both alternatives are allowed in this snapshot.
      writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ ts: d.now.toISOString(), candidates: [
        ...workers.map(w => ({ action: 'retire', allowed: true, host: w.host, offerId: w.offerId, why: 'idle spot', idle: true })),
        { action: 'launch', allowed: true, host: null, offerId: offer.id, why: 'waiting goals' },
      ] }));
      const bothDecision = await nodeDecide(d);
      const bothRetirement = await nodeRetire(d);
      const bothTerminated = spot.calls.filter(c => c.startsWith('terminate:'));
      ctx.recorder.event('spot.both.allowed', { bothDecision, bothRetirement, bothTerminated });
      if (bothDecision.outcome !== 'launch' || bothDecision.decidedBy !== 'launch-first' || bothTerminated.length !== 0) {
        return simWorldFailure(`U1 both allowed: expected launch-first and no idle termination; observed ${JSON.stringify({ bothDecision, bothRetirement, bothTerminated })}`);
      }
      const failedWorker: SpotWorker = { ...workers[0]!, host: 'sim-failed', instanceId: 'i-failed', state: 'failed' };
      saveFleet(d, { ...emptyFleet(), workers: [...workers, failedWorker] });
      writeFileSync(join(dir, 'facts.json'), JSON.stringify({ ...facts, demand: { extra: 0, why: 'no waiting goals', plan: [{ stage: 'impl', forecast: 0, servable: 0, workers: 0 }] } }));
      writeFileSync(join(dir, 'candidates.json'), JSON.stringify({ ts: d.now.toISOString(), candidates: [
        ...workers.map(w => ({ action: 'retire', allowed: true, host: w.host, offerId: w.offerId, why: 'idle spot', idle: true })),
        { action: 'launch', allowed: true, host: null, offerId: offer.id, why: 'waiting goals' },
        { action: 'retire', allowed: true, host: 'sim-failed', offerId: offer.id, why: 'failed spot', lost: true },
      ] }));
      const lostDecision = await nodeDecide(d);
      const lostRetirement = await nodeRetire(d);
      const ended = spot.calls.filter(c => c.startsWith('terminate:'));
      ctx.recorder.event('spot.failed.with.launch', { lostDecision, lostRetirement, ended });
      if (lostDecision.outcome !== 'retire' || lostDecision.host !== 'sim-failed' || ended.join() !== 'terminate:sim-failed') {
        return simWorldFailure(`E1 failed with launch: expected only failed spot terminated, got ${JSON.stringify({ lostDecision, lostRetirement, ended })}`);
      }
    } finally { spot.restoreEnv(); }
    const empty = world(ctx.universeRoot, 'zero-waiting', { hosts: ['h1'], goals: [], batches: [] });
    nodePlace(empty.d('zero'));
    const zero = JSON.parse(readFileSync(join(empty.dir, 'place-stuck.json'), 'utf8')) as { placeable: number; ids: string[] };
    if (zero.placeable !== 0 || zero.ids.length) return simWorldFailure(`E1: expected zero server demand and no stuck goals, got ${JSON.stringify(zero)}`);

    for (const failed of [false, true]) {
      const sw = spotWorld(join(ctx.universeRoot, failed ? 'failed-spot' : 'idle-spot'), { placedBatches: () => ({}), deskRunning: () => ({}) });
      try {
        const d = sw.deps(), offer = d.policy.offers.find(o => o.market === 'spot')!;
        const old = new Date(+d.now - (d.policy.fleet.idleMin + 30) * 60_000).toISOString();
        const worker: SpotWorker = { host: 'sim-idle', offerId: offer.id, provider: offer.provider, market: offer.market, region: offer.region,
          zone: offer.zone, type: offer.type, instanceId: 'i-idle', publicIp: null, tailnetIp: null, hourlyUsd: offer.maxHourlyUsd,
          state: failed ? 'failed' : 'ready', stage: 'impl', launchedAt: old, stateAt: old, readyAt: old, firstWorkAt: old, idleSince: old, lastBusyAt: old };
        saveFleet(d, { ...emptyFleet(), workers: [worker] });
        const facts: SpotFacts = { at: d.now.toISOString(), monthSpendUsd: 0, spotMonthUsd: 0, runRateUsd: 0, hoursLeft: 400,
          autoscale: failed ? { at: d.now.toISOString(), pressureOn: true, sustained: true, why: 'waiting goals', onDemandStartAllowed: false } : null,
          load: { 'sim-idle': 0 }, leases: [], placed: {}, desk: {},
          demand: failed ? { extra: 2, why: 'waiting goals' } : { extra: 0, why: 'no waiting goals', plan: [{ stage: 'impl', forecast: 0, servable: 0, workers: 0 }] } };
        const dir = join(d.root, 'spot-workers'); mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'facts.json'), JSON.stringify(facts));
        nodeGuard(d);
        const candidates = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')) as { candidates: Array<{ action: string; allowed: boolean }> };
        if (failed && !candidates.candidates.some(c => c.action === 'launch' && c.allowed)) return simWorldFailure(`E1 failed: expected an allowed launch, got ${JSON.stringify(candidates)}`);
        const decision = await nodeDecide(d);
        const retirement = await nodeRetire(d);
        const terminated = sw.calls.filter(c => c.startsWith('terminate:'));
        ctx.recorder.event('spot.zero.retire', { failed, decision, retirement, terminated });
        if (terminated.join() !== 'terminate:sim-idle') return simWorldFailure(`E1 ${failed ? 'failed' : 'idle'}: expected terminate:sim-idle, got ${JSON.stringify({ decision, retirement, terminated })}`);
      } finally { sw.restoreEnv(); }
    }
    // FLEET-PLACE-IN-TWO-MINUTES is seed-independent (~19s/engine); run it on seed 1 so 5-seed runs stay within budget.
    if (ctx.seed === 1) {
      const result = await runSimWorldPackInProcess({
        world: 'fleet',
        seed: ctx.seed,
        engine: ctx.engine,
        only: 'FLEET-PLACE-IN-TWO-MINUTES',
        runDir: join(ctx.universeRoot, 'fleet-run'),
        packRoot: SIM_WORLD_PACK_ROOT,
        expectFile: join(SIM_WORLD_PACK_ROOT, 'sim-world-expect.json'),
        expectBaseFile: null,
      });
      const observed = result.rows.map(row => [row.scenario, row.actual, row.verdict]);
      ctx.recorder.event('fleet.place.in.two.minutes', { engine: ctx.engine, observed, rows: result.rows });
      if (JSON.stringify(observed) !== JSON.stringify([['FLEET-PLACE-IN-TWO-MINUTES', 'pass', 'pass']])) {
        return simWorldFailure(`fleet/FLEET-PLACE-IN-TWO-MINUTES did not pass: ${JSON.stringify(observed)}; ${result.rows.map(row => row.diffFirstLine ?? 'no failure detail').join('; ')}`);
      }
    }
    return { ok: true };
  },
}];
