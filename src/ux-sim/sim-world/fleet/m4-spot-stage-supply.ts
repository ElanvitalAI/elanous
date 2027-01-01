import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { budgetUsd, loadSpotPolicy, nodeDecide, nodeFacts, nodeGuard, nodeLaunch } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';
import { spotWorld } from './guardian-spot-workers.js';

const cheap = { 'aws-spot-r8g-2xl-a': 0.05, 'aws-spot-r8g-2xl-b': 0.05, 'aws-spot-r8g-2xl-c': 0.05 };
const WANT = 7;   // servers a queue of 40 needs here
const launchCount = (calls: string[]) => calls.filter(call => call.startsWith('launch:')).length;
const result = (ctx: SimWorldScenarioContext, observed: unknown, expected: unknown): SimWorldScenarioOutcome => {
  ctx.recorder.event('m4-stage-supply.receipt', { observed, expected });
  return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed)}` };
};

// A stage deficit sizes the wave. Fresh sustained pressure admits it (PR45834).
async function shortfall(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const world = spotWorld(ctx.universeRoot, { prices: cheap, stageSlots: () => ({ stages: { land: { cap: 8, localRoom: 5, signalAgeMin: 0, kpi: { waitPerSlot: 2 } } } }) });
  try {
    world.setPressure(true);
    await world.walk('guardian-spot-workers');
    return result(ctx, { launched: launchCount(world.calls), receipts: world.events().filter(e => e.kind === 'launch').length }, { launched: 3, receipts: 3 });
  } finally { world.restoreEnv(); }
}

async function reclaim(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const world = spotWorld(ctx.universeRoot, { prices: { ...cheap, 'aws-spot-r8g-2xl-a': 99, 'aws-spot-r8g-2xl-b': 99 }, stageSlots: () => ({ stages: { test: { cap: 7, localRoom: 0, signalAgeMin: 0, queueDepth: 40, kpi: { waitPerSlot: 40 / 7 } } } }) });
  try {
    // A cloud that has not proven itself gets a few first tries in a round; the rounds after it fill the want.
    const launched = () => launchCount(world.calls), tries = loadSpotPolicy().scaleUp.providerStop.firstTries, rounds: number[] = [];
    const fill = async (until: number) => { for (let i = 0; i < WANT && launched() < until; i++) { const had = launched(); if (i) world.tick(1); world.setPressure(true); await world.walk('guardian-spot-workers'); rounds.push(launched() - had); } };
    await fill(WANT);
    const initial = launched();
    const facts = JSON.parse(readFileSync(join(world.root, 'spot-workers', 'facts.json'), 'utf8')) as { demand?: { plan?: { stage: string; workers: number }[] } };
    const queueObserved = facts.demand?.plan?.some(row => row.stage === 'test' && row.workers === WANT) ?? false;
    const workers = world.fleet().workers;
    const pools = new Set(workers.map(w => w.offerId)).size;
    const hosts = workers.map(w => w.host);
    for (const host of hosts) {
      world.cloud[host] = { state: 'gone', reason: 'Server.SpotInstanceTermination' };
      world.notices[host] = JSON.stringify({ notice: { action: 'terminate', time: world.now.toISOString(), source: 'Server.SpotInstanceTermination' } });
    }
    world.tick(1);
    await world.walk('guardian-spot-watch');
    await world.walk('guardian-spot-workers');
    const duringHold = world.events().filter(e => e.kind === 'launch').length;
    const notices = world.events().filter(e => e.kind === 'going-away').length;
    world.tick(loadSpotPolicy().massPreemption.holdMin + 1);
    await fill(2 * WANT); // each round refreshes the sustained observation after the hold
    const afterHold = launched(), receipts = world.events().filter(e => e.kind === 'launch').length;
    if (rounds[0] !== Math.min(tries, WANT)) return { ok: false, diff: `the first round of a new cloud tried ${rounds[0]} servers, not ${tries}: ${rounds.join(' · ')}` };
    return result(ctx, { queueObserved, initial, pools, notices, duringHold, afterHold, receipts }, { queueObserved: true, initial: WANT, pools: 1, notices: WANT, duringHold: WANT, afterHold: 2 * WANT, receipts: 2 * WANT });
  } finally { world.restoreEnv(); }
}

async function budget(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const world = spotWorld(ctx.universeRoot, { stageSlots: () => ({ stages: { land: { cap: 8, localRoom: 5, signalAgeMin: 0, kpi: { waitPerSlot: 2 } } } }) });
  const cards: string[] = [];
  // At 10:00 KST two $0.20/h workers fit $7 through midnight, three cost $8.40.
  const base = world.deps();
  const deps = { ...base, policy: { ...base.policy, budget: { ...base.policy.budget, stageDailyCapUsd: 7 } }, raiseCard: (card: { key: string }) => { cards.push(card.key); return true; } };
  try {
    world.setPressure(true);
    await nodeFacts(deps); nodeGuard(deps); await nodeDecide(deps); await nodeLaunch(deps);
    const first = launchCount(world.calls);
    await nodeLaunch(deps);
    const daily = { first, after: launchCount(world.calls), cards: cards.length, receipts: world.events().filter(e => e.kind === 'budget-card').length };
    const monthlyWorld = spotWorld(join(ctx.universeRoot, 'monthly'), { monthSpendUsd: budgetUsd(loadSpotPolicy()), stageSlots: () => ({ stages: { land: { cap: 8, localRoom: 5, signalAgeMin: 0, kpi: { waitPerSlot: 2 } } } }) });
    const monthlyCards: string[] = [];
    try {
      monthlyWorld.setPressure(true);
      const monthlyDeps = { ...monthlyWorld.deps(), raiseCard: (card: { key: string }) => { monthlyCards.push(card.key); return true; } };
      await nodeFacts(monthlyDeps);
      nodeGuard(monthlyDeps);
      nodeGuard(monthlyDeps);
      return result(ctx, { daily, monthly: { launches: launchCount(monthlyWorld.calls), cards: monthlyCards.length, receipts: monthlyWorld.events().filter(e => e.kind === 'budget-card').length } },
        { daily: { first: 2, after: 2, cards: 1, receipts: 1 }, monthly: { launches: 0, cards: 1, receipts: 1 } });
    } finally { monthlyWorld.restoreEnv(); }
  } finally { world.restoreEnv(); }
}

async function localFirst(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  let localRoom = 0;
  const world = spotWorld(ctx.universeRoot, { stageSlots: () => ({ stages: { land: { cap: 1, localRoom, signalAgeMin: 0, kpi: { waitPerSlot: 2 } } } }) });
  try {
    world.setPressure(true);
    await world.walk('guardian-spot-workers');
    localRoom = 1;
    await world.walk('guardian-spot-workers');
    world.tick(120);
    await world.walk('guardian-spot-workers');
    return result(ctx, { launches: launchCount(world.calls), returns: world.events().filter(e => e.kind === 'retire').length }, { launches: 1, returns: 1 });
  } finally { world.restoreEnv(); }
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'M4-SPOT-STAGE-SHORTFALL', title: 'Local stage shortfall leases only its deficit', run: shortfall },
  { id: 'M4-SPOT-RELAUNCH-AFTER-RECLAIM', title: 'Reclaimed spots relaunch after the hold', run: reclaim },
  { id: 'M4-SPOT-BUDGET-CARD', title: 'Stage budget stops leases and raises one card', run: budget },
  { id: 'M4-SPOT-LOCAL-FIRST', title: 'Local capacity returns idle spots', run: localFirst },
  { id: 'M4-SPOT-RECLAIM-7', title: 'Seven synthetic termination notices with gate pressure', run: reclaim },
];
