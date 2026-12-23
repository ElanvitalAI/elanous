// Process lifecycle (setsid, double-fork, sync-busy, reaper, Windows, inherited-fd) N/A.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { tune } from '../../../kit/flow-council/levers.js';
import { costOrder } from '../../../kit/flow-council/cost-order.js';
import { MINUTE } from '../../../kit/pipeline-council/index.js';
import { nodeFacts, nodeLaunch } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

const ASKED = 4;
type Host = { open: boolean; idlePeriods: number };

/** 12-22 12:59: a mission asked for four machines, and idle fixed hosts stood in the way. The product council measures `hosts`,
 *  writes its order, and the guardian's launch reads it. Returns how many machines each side counted. */
export async function idleOnlyIfUsable(root: string, hosts: Record<string, Host>) {
  const world = spotWorld(join(root, 'spots'), { firstTries: ASKED });
  try {
    const now = +world.now, period = 30 * MINUTE, at = (t: number) => new Date(t).toISOString(); // Source: #50013, the council's half-hour tick
    const res = join(root, 'res'), dir = join(root, 'loop-agents/fleet-conductor'), names = Object.keys(hosts);
    for (const d of [dir, join(root, 'flow-council'), join(root, 'stage-capacity'), join(root, 'land-graph'), join(res, 'spot-workers')]) mkdirSync(d, { recursive: true });
    const put = (file: string, data: unknown) => writeFileSync(file, JSON.stringify(data));
    const offer = world.deps().policy.offers[0]!;
    put(join(res, 'spot-workers/fleet.json'), { workers: names.map(host => ({ ...offer, host, market: 'on-demand', state: 'ready', launchedAt: at(now - 9 * period), hourlyUsd: 1 })) });
    put(join(dir, 'ledger.json'), { goals: {}, batches: {} });
    const ports = { hosts: () => names, bodyDoor: (h: string) => hosts[h]!.open } as unknown as ConductorPorts;
    const since = Object.fromEntries(names.map(h => [h, now - hosts[h]!.idlePeriods * period]));
    const waitSince = names.some(h => hosts[h]!.idlePeriods > 0) ? { impl: now - period } : undefined;
    put(join(root, 'flow-council/cost.json'), { at: now - period, until: now + period, since, waitSince, rows: [], impl: [], pregate: [], drain: [], blocked: [], line: '' });
    put(join(root, 'stage-capacity/latest.json'), { at: at(now), aux: {}, verdict: {}, stages: [{ id: 'impl', queue: ASKED }, { id: 'pregate', queue: 0 }] });
    put(join(res, 'spot-workers/facts.json'), { at: at(now), load: Object.fromEntries(names.map(h => [h, 0])), leases: [], desk: {}, placed: {} });
    await tune(root, now, period, undefined, { res, fleet: { dir, now: world.now, policy: loadFleetConductorPolicy(), ports, runId: 'sim' }, watch: () => true });
    const order = costOrder(root, world.now)!;

    const deps = { ...world.deps(), stateRoot: root };
    await nodeFacts(deps);
    const file = join(deps.root, 'spot-workers/facts.json');
    put(file, { ...JSON.parse(readFileSync(file, 'utf8')), demand: { stageLocal: true, measuredStages: [], plan: [], fleetWant: ASKED, extra: 0, why: `mission asks for ${ASKED}` } });
    // The guardian adds step_max machines a tick. The request stays open until it is met.
    let outcome = await nodeLaunch(deps);
    for (let tick = 1; tick < ASKED && outcome.outcome === 'ok'; tick++) outcome = await nodeLaunch(deps);
    return { asked: ASKED, idle: order.impl.length, usable: order.usable?.impl ?? [], launched: world.calls.filter(c => c.startsWith('launch:')).length, outcome };
  } finally { world.restoreEnv(); }
}

/** A host with no open body door and one passed over for a whole period cover nothing; a usable one covers one machine. */
export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-IDLE-ONLY-IF-USABLE-PROOF',
  title: 'Only an idle host that can take the work holds back a paid launch, and only for its own share',
  async run(ctx) {
    const open = { open: true, idlePeriods: 0 }, closed = { open: false, idlePeriods: 0 }, passedOver = { open: true, idlePeriods: 1 };
    const count = async (name: string, hosts: Record<string, Host>) => (await idleOnlyIfUsable(join(ctx.universeRoot, name), hosts)).launched;
    const got = { closed: await count('closed', { a: closed }), passedOver: await count('passed', { a: passedOver }),
      oneUsable: await count('one', { a: open, b: closed }), allUsable: await count('all', { a: open, b: open, c: open, d: open }) };
    const want = { closed: ASKED, passedOver: ASKED, oneUsable: ASKED - 1, allUsable: 0 };
    ctx.recorder.event('idle-only-if-usable', got);
    return JSON.stringify(got) === JSON.stringify(want) ? { ok: true } : { ok: false, reason: 'idle hosts held back a launch they cannot stand in for', diff: JSON.stringify({ got, want }) };
  },
}];
