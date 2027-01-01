import { atOnce } from './guardian-spot-workers.js';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyFleet, loadFleet, loadSpotPolicy, nodeGuard, saveFleet, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { acceptSpotSignal, spotDrain } from '../../../worker/spot-park.js';
import type { SimWorldScenario } from '../types.js';

type Row = { stage: string; forecast: number; servable: number; workers: number; reason?: string };
type Spot = { host: string; provider: 'aws' | 'gcp'; state?: 'ready' | 'draining' } & Partial<SpotWorker>;
/** 12-23 20:09: 101 goals wait, the relay has 16 free sessions, and the line of waiting checks has just emptied. */
const GOALS: Row = { stage: 'impl', forecast: 101, servable: 16, workers: 6, reason: 'Relay capacity' };
const NOTHING: Row[] = [{ stage: 'impl', forecast: 0, servable: 0, workers: 0 }];

function build() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'busy-spot-'))), policy = atOnce(loadSpotPolicy());
  const s = { now: new Date('2026-12-23T11:09:20Z'), registered: [] as string[], cap: policy.budget.stageDailyCapUsd };
  const deps = { root, stateRoot: root, get now() { return s.now; }, get policy() { return { ...policy, budget: { ...policy.budget, stageDailyCapUsd: s.cap } }; },
    meter() {}, facts: { register: (h: string) => { s.registered.push(h); }, retire() {} }, leases: () => [], deskJobs: () => [], placedBatches: () => ({}), ratesTsv: () => '',
  } as unknown as SpotDeps;
  const dir = join(root, 'spot-workers'); mkdirSync(dir, { recursive: true });
  const ago = (min: number) => new Date(+s.now - min * 60_000).toISOString();
  const put = (spots: Spot[]) => saveFleet(deps, { ...emptyFleet(), workers: spots.map(({ host, provider, state = 'ready', ...more }) => ({ host, provider, market: 'spot', region: 'r', zone: 'z', type: 't',
    offerId: policy.offers.find(o => o.market === 'spot' && o.provider === provider)!.id, instanceId: `i-${host}`, publicIp: null, tailnetIp: null, hourlyUsd: 0.33, stage: 'test', state,
    roles: provider === 'aws' ? [policy.onboard.hand!.role, 'test', 'gate'] : ['test', 'gate'], launchedAt: ago(200), stateAt: ago(180), readyAt: ago(180), firstWorkAt: ago(170), ...more })) as never });
  /** One guard pass over the facts of this moment. `busy` = checks running on each machine. */
  const pass = (plan: Row[], busy: Record<string, number> = {}, deskChecksQueued?: number) => {
    writeFileSync(join(dir, 'facts.json'), JSON.stringify({ at: s.now.toISOString(), autoscale: null, monthSpendUsd: 0, load: Object.fromEntries(loadFleet(root).workers.map(w => [w.host, 0])), leases: [], placed: {}, desk: busy, deskChecksQueued,
      runRateUsd: 0, hoursLeft: 200, spotMonthUsd: 0, provenImages: [policy.offers.find(o => o.market === 'spot' && o.provider === 'aws')!.imageFamily],
      demand: { stageLocal: true, measuredStages: ['test', 'impl'], plan, fleetWant: 0, extra: plan.reduce((n, r) => n + r.workers, 0), why: 'sim' } }));
    nodeGuard(deps);
    const all = JSON.parse(readFileSync(join(dir, 'candidates.json'), 'utf8')).candidates as Array<{ action: string; allowed: boolean; host?: string; count?: number }>;
    return { retire: all.filter(c => c.action === 'retire' && c.allowed).map(c => c.host), buys: all.some(c => c.action === 'launch' && c.allowed) };
  };
  const events = (kind: string) => existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === kind) : [];
  const states = () => Object.fromEntries(loadFleet(root).workers.map(w => [w.host, w.state]));
  const leaving = (host: string, provider: 'aws' | 'gcp', more: Partial<SpotWorker> = {}): Spot => {
    acceptSpotSignal(root, host, 'park', s.now.toISOString(), +s.now, () => {}, () => {});
    return { why: 'Stage demand fell', burstDraining: true, parkJobs: ['check-1'], ...more, host, provider, state: 'draining' };
  };
  return { idleMin: policy.fleet.idleMin, slots: policy.demand.slotsPerWorker, root, s, put, pass, events, states, leaving, tick: (min: number) => { s.now = new Date(+s.now + min * 60_000); } };
}
type World = ReturnType<typeof build>;
const gcp = (n: number): Spot[] => Array.from({ length: n }, (_, i) => ({ host: `spot-gcp-${i}`, provider: 'gcp' as const }));

export const busySpotScenes: Record<string, (w: World) => void> = {
  'sixteen spots at work stay when the line of waiting checks empties': w => {
    w.put([...gcp(14), { host: 'spot-aws-0', provider: 'aws' }, { host: 'spot-aws-1', provider: 'aws' }]);
    w.pass([GOALS], Object.fromEntries(Object.keys(w.states()).map(h => [h, 1])));
    assert.deepEqual([...new Set(Object.values(w.states()))], ['ready']);
    assert.equal(w.events('stage-park').length, 0);
  },
  'a machine without work goes when its idle time is over, not before': w => {
    w.put(gcp(3));
    for (const min of [0, w.idleMin - 2]) { w.tick(min); assert.deepEqual(w.pass(NOTHING).retire, []); assert.deepEqual([...new Set(Object.values(w.states()))], ['ready']); }
    w.tick(3);
    const { retire } = w.pass(NOTHING);
    assert.ok(retire.length > 0 || Object.values(w.states()).includes('draining'));
  },
  'idle and able to implement stays while goals wait; idle and not proven goes': w => {
    w.put([...gcp(1), { host: 'spot-aws-0', provider: 'aws' }, ...Array.from({ length: 7 }, (_, i): Spot => ({ host: `spot-aws-busy-${i}`, provider: 'aws', stage: 'impl' }))]);
    const busy = Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`spot-aws-busy-${i}`, 2]));
    w.pass([GOALS], busy); w.tick(w.idleMin + 1);
    const { retire } = w.pass([GOALS], busy), gone = [...retire, ...Object.entries(w.states()).filter(([, s]) => s === 'draining').map(([h]) => h)];
    assert.equal(gone.includes('spot-aws-0'), false);
    assert.equal(gone.includes('spot-gcp-0'), true);
  },
  'demand comes back while they leave: the same machines work again and none is bought': w => {
    w.put([w.leaving('spot-aws-0', 'aws'), w.leaving('spot-aws-1', 'aws')]);
    const { buys, retire } = w.pass([{ ...GOALS, servable: 6, workers: 2 }]);
    assert.deepEqual([w.states(), buys, retire], [{ 'spot-aws-0': 'ready', 'spot-aws-1': 'ready' }, false, []]);
    assert.deepEqual(w.s.registered, ['spot-aws-0', 'spot-aws-1']);
    assert.deepEqual(['spot-aws-0', 'spot-aws-1'].map(h => spotDrain(w.root, h)), [null, null]);
    assert.equal(w.events('stage-return').length, 2);
  },
  'returning checks take back only as many check machines as they need': w => {
    w.put([0, 1, 2].map(i => w.leaving(`spot-gcp-${i}`, 'gcp')));
    w.pass([{ stage: 'test', forecast: 5, servable: 5, workers: 2 }], { 'spot-gcp-0': 1, 'spot-gcp-1': 1, 'spot-gcp-2': 1 });
    assert.deepEqual(Object.values(w.states()).sort(), ['draining', 'ready', 'ready']);
  },
  // 12-23 20:10-21:49: the plan said no check demand, 163 light checks waited, and 16 machines were out.
  'waiting checks keep the machines they need when the plan does not show them': w => {
    w.put(gcp(6));
    w.pass(NOTHING, {}, w.slots * 4); w.tick(w.idleMin + 1);
    const { retire } = w.pass(NOTHING, {}, w.slots * 4), left = Object.entries(w.states()).filter(([h, s]) => s === 'ready' && !retire.includes(h)).length;
    assert.ok(left >= 4, `${left} of 6 left for 4 machines of waiting checks`);
    assert.ok(w.events('stage-park').length <= 2);
  },
  'the line alone brings back as many as it needs, less the ones that stand free': w => {
    w.put([...gcp(1), ...[1, 2, 3, 4].map(i => w.leaving(`spot-gcp-${i}`, 'gcp'))]);
    w.pass(NOTHING, {}, w.slots * 3);
    assert.deepEqual(Object.values(w.states()).sort(), ['draining', 'draining', 'ready', 'ready', 'ready']);
    assert.deepEqual(w.events('stage-return').map(e => e.for), ['waiting checks', 'waiting checks']);
  },
  'no waiting check, or a line nobody could read, brings nothing back': w => {
    w.put([w.leaving('spot-gcp-0', 'gcp')]);
    w.pass(NOTHING, {}, 0); w.pass(NOTHING);
    assert.equal(w.states()['spot-gcp-0'], 'draining');
  },
  'a machine the cloud takes back never returns, whoever else wants it': w => {
    const at = w.s.now.toISOString(), told = w.leaving('spot-aws-0', 'aws'), named = w.leaving('spot-aws-1', 'aws', { notice: { goneBy: new Date(+w.s.now + 120_000).toISOString() } as never });
    acceptSpotSignal(w.root, 'spot-aws-0', 'interrupt', at, +w.s.now, () => {}, () => {});
    w.put([told, named]);
    w.pass([GOALS]);
    assert.deepEqual([...new Set(Object.values(w.states()))], ['draining']);
    assert.equal(spotDrain(w.root, 'spot-aws-0')?.signal, 'interrupt');
  },
  // 12-24 16:54 to 12-25 21:30: two spots that HQ had told to leave stayed, and the word shut them to every goal for 28 hours.
  'a spot that stayed gets goals again after an hour without a try; the cloud\'s word and a fresh try stay': w => {
    const told = (host: string, min: number, own: boolean): void => {
      const at = +w.s.now - min * 60_000, file = join(w.root, 'spot-park', `${host}.json`);
      acceptSpotSignal(w.root, host, 'interrupt', new Date(at).toISOString(), at, () => {}, () => {}, own);
      utimesSync(file, at / 1000, at / 1000);
    };
    w.put(['stayed', 'fresh', 'cloud', 'swapped'].map((host): Spot => ({ host, provider: 'aws', ...(host === 'swapped' ? { replacedAt: w.s.now.toISOString() } : {}) })));
    told('stayed', 61, true); told('fresh', 59, true); told('cloud', 600, false); told('swapped', 600, true);
    w.pass([GOALS]);
    assert.deepEqual(['stayed', 'fresh', 'cloud', 'swapped'].map(h => spotDrain(w.root, h)?.signal ?? null), [null, 'interrupt', 'interrupt', 'interrupt']);
    assert.deepEqual(w.events('stage-return').map(e => e.host), ['stayed']);
  },
  'over the day\'s money a leaving machine goes on leaving, and says so': w => {
    w.put([w.leaving('spot-aws-0', 'aws')]); w.s.cap = 0.01;
    w.pass([GOALS]);   // the launch step refuses a purchase over the day's money by itself
    assert.equal(w.states()['spot-aws-0'], 'draining');
    assert.match(w.events('stage-return-held')[0].why, /daily budget cap/);
  },
};

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BUSY-SPOT-IS-NOT-SURPLUS',
  title: 'Spots at work are not taken out when a waiting line empties, and one on its way out works again when demand returns',
  async run(ctx) {
    for (const [name, scene] of Object.entries(busySpotScenes)) {
      const w = build();
      try { scene(w); } catch (error) { throw new Error(`${name}: ${String(error)}`); } finally { rmSync(w.root, { recursive: true, force: true }); }
      ctx.recorder.event('busy-spot', { scene: name });
    }
    return { ok: true };
  },
}];
