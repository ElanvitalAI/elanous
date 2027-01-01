import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, saveFleet, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

/** 1 January 11:43: the guardian had refused 7,484 times to let a spot go («demand protects spot supply»). 14 goals waited, 56 seats were free.
 *  The shipped guardian graph runs here whole, from its facts to the end of a machine. Cloud, clock and the ledgers' numbers are played. */
type Spot = { idleH?: number; ageH?: number; leaving?: true };
type Round = { ended: string[]; bought: number; back: string[]; why: Record<string, string>; left: number };
const H = 3_600_000;

/** Shared with THE-SAME-DEMAND-BUYS-NOTHING-AFTER-AN-END. `line` = every queued check as the stage numbers count it. */
export function pool(root: string, spots: readonly Spot[], o: { goals?: number; seats: number; checks?: readonly string[]; month?: number; line?: number }) {
  const w = spotWorld(root, { leavesSlowly: true, ...(o.month ? { monthlyKrw: 1, runRateUsd: () => 50 } : {}) });
  const base = w.deps(), offer = base.policy.offers.find(x => x.provider === 'gcp' && x.market === 'spot')!, hand = base.policy.onboard.hand!;
  const ago = (hours: number) => new Date(+w.now - hours * H).toISOString(), name = (i: number) => `spot-gcp-sim-${i}`;
  const proof = join(w.root, 'spot-workers', hand.proofDir ?? 'hand-proof'), conductor = join(root, 'conductor'), desk = join(root, 'state');
  for (const dir of [proof, conductor, join(desk, 'gate-desk')]) mkdirSync(dir, { recursive: true });
  const checks = (o.checks ?? []).map((why, i) => ({ key: `check-${i}`, why }));
  for (const s of spots.keys()) { w.cloud[name(s)] = { state: 'running' }; w.registry[name(s)] = {}; w.load[name(s)] = spots[s]!.idleH === undefined ? 8 : 0; }
  saveFleet(base, { ...emptyFleet(), workers: spots.map((s, i): SpotWorker => ({ host: name(i), stage: 'judge', offerId: offer.id, provider: offer.provider, region: offer.region,
    zone: offer.zone, type: offer.type, market: 'spot', instanceId: `i-${i}`, publicIp: null, tailnetIp: null, hourlyUsd: 0.31, roles: ['gate', 'test', hand.role],
    state: s.leaving ? 'draining' : 'ready', launchedAt: ago(s.ageH ?? 10), stateAt: ago((s.ageH ?? 10) - 0.1), firstWorkAt: ago((s.ageH ?? 10) - 0.2), lastBusyAt: ago(s.idleH ?? 0.1),
    lastDeskObservationAt: ago(0.1), ...(s.idleH === undefined ? {} : { zeroWorkSince: ago(s.idleH), idleSince: ago(s.idleH) }),
    ...(s.leaving ? { why: 'Stage demand fell', burstDraining: true, parkJobs: [], leftReadyAt: ago(0.2) } : {}) } as SpotWorker)) });
  const family = offer.imageFamily!;
  writeFileSync(join(proof, `${family}.json`), JSON.stringify({ imageFamily: family, host: name(0), at: w.now.toISOString(), branch: 'sim' }));
  async function round(tick = 0): Promise<Round> {
    if (tick) w.tick(tick);
    w.setPressure(false);
    writeFileSync(join(conductor, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
    writeFileSync(join(conductor, 'place-stuck.json'), JSON.stringify({ at: w.now.toISOString(), ids: [], placeable: o.goals ?? 0, placeableRepairs: 0 }));
    const now = w.deps(), busy = spots.flatMap((s, i) => s.idleH === undefined ? [name(i)] : []);
    const d: SpotDeps = { ...now, stateRoot: desk, conductorDir: conductor, launchHosts: () => [], placedBatches: () => Object.fromEntries(busy.map(h => [h, 1])), worldHosts: () => Object.keys(w.cloud),
      // Seats: three on an idle spot; the busy ones share `seats` free ones beside the goal they run.
      goalSeats: () => Object.fromEntries(spots.map((s, i) => [name(i), s.idleH !== undefined ? 3 : Math.floor(o.seats / busy.length) + (busy.indexOf(name(i)) < o.seats % busy.length ? 1 : 0)])),
      stageSlots: () => ({ at: w.now.toISOString(), stages: { impl: { queueDepth: o.goals ?? 0, localRoom: 0, fleetRoom: 0 }, ...(o.line ? { test: { queueDepth: o.line, localRoom: 0, fleetRoom: 0 } } : {}) } }) as never, relayRoom: async () => ({ slots: 56 }) as never,
      deskWaits: () => new Map(checks.map(c => [c.key, c.why])), deskJobs: () => checks.map(c => ({ key: c.key, status: 'queued', kind: 'pregate-light', updatedAt: w.now.toISOString() })) as never };
    const before = w.calls.length, states = new Map(w.fleet().workers.map(x => [x.host, x.state]));
    await w.walk('guardian-spot-workers', d);
    const file = JSON.parse(readFileSync(join(w.root, 'spot-workers/candidates.json'), 'utf8')) as { candidates: { host: string; action: string; allowed: boolean; deny?: string }[] };
    return { bought: w.calls.slice(before).filter(c => c.startsWith('launch:')).length, ended: w.calls.slice(before).filter(c => c.startsWith('terminate:')).map(c => c.slice('terminate:spot-gcp-sim-'.length)).sort(),
      back: w.fleet().workers.filter(x => x.state === 'ready' && states.get(x.host) === 'draining').map(x => x.host.slice('spot-gcp-sim-'.length)),
      why: Object.fromEntries(file.candidates.filter(c => c.action === 'retire' && !c.allowed).map(c => [c.host.slice('spot-gcp-sim-'.length), c.deny ?? ''])),
      left: w.fleet().workers.filter(x => x.state === 'ready').length };
  }
  return { round, done: () => w.restoreEnv() };
}

export const busy = (n: number): Spot[] => Array.from({ length: n }, () => ({}));

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'A-WAITING-GOAL-HOLDS-ONLY-THE-SPOTS-IT-NEEDS',
  title: 'Waiting goals take the free seats first; a spot nobody needs leaves, slowly',
  async run(ctx) {
    const wrong: string[] = [];
    const play = async (what: string, spots: Spot[], o: Parameters<typeof pool>[2], look: (round: (tick?: number) => Promise<Round>) => Promise<unknown>, want: unknown) => {
      const p = pool(join(ctx.universeRoot, what.replace(/\W+/g, '-')), spots, o);
      try {
        const got = await look(p.round);
        ctx.recorder.event(what, { got });
        if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
      } catch (error) { wrong.push(`${what}: ${String(error)}`); } finally { p.done(); }
    };
    const ends = async (round: (tick?: number) => Promise<Round>) => (await round()).ended;
    const first = async (round: (tick?: number) => Promise<Round>) => { const r = await round(); return [r.ended, Object.entries(r.why).find(([h]) => h === '10')?.[1]]; };
    await play('14 goals wait and 56 seats are free: the spot idle for 2 h goes, the busy ones stay', [...busy(10), { idleH: 2.2 }], { goals: 14, seats: 56 }, ends, ['10']);
    await play('14 goals wait and no seat is free: nobody goes', [...busy(10), { idleH: 2.2 }], { goals: 14, seats: 0 }, first, [[], '14 goals wait and find no other free seat']);
    await play('4 goals find 2 free seats: one of two idle spots is enough for the rest', [...busy(10), { idleH: 2.2 }, { idleH: 3 }], { goals: 4, seats: 2 }, ends, ['11']);
    await play('without work for 1.5 h: it stays', [...busy(10), { idleH: 1.5 }], { seats: 20 }, first, [[], '1.5 h without work; it leaves after 2']);
    await play('two hours idle, 2.5 h old: it stays', [...busy(10), { idleH: 2.2, ageH: 2.5 }], { seats: 20 }, first, [[], '2.5 h old; it stays 3']);
    await play('at most two in an hour, the longest idle first, and eight always stay', [...busy(7), { idleH: 2.5 }, { idleH: 5 }, { idleH: 4 }, { idleH: 3 }, { idleH: 2.2 }], { seats: 20 },
      async round => {
        const out: unknown[] = []; let last = await round();
        for (let min = 0; ; last = await round(10)) { if (last.ended.length) out.push([min, last.ended]); if ((min += 10) > 130) return [...out, last.left]; }
      }, [[0, ['8', '9']], [60, ['10', '7']], 8]);
    await play('the month is over its money: no faster way out', [...busy(9), { idleH: 1 }, { idleH: 1 }], { seats: 20, month: 1 }, ends, []);
    await play('checks that wait for something no machine cures hold nobody', [...busy(10), { idleH: 2.2 }], { seats: 20, checks: Array.from({ length: 60 }, (_, i) => i % 2 ? 'background: another job of its lane waits' : 'waiting for same-head PR file list') }, ends, ['10']);
    await play('a check that waits for room holds one', [...busy(10), { idleH: 2.2 }], { seats: 20, checks: ['no lane room'] }, first, [[], '1 checks wait for a machine']);
    await play('on its way out and needed again: it comes back', [...busy(10), { idleH: 0.5, leaving: true }], { goals: 14, seats: 0 }, async round => (await round()).back, ['10']);
    await play('on its way out, the goals have seats: it goes on leaving', [...busy(10), { idleH: 2.5, leaving: true }], { goals: 14, seats: 56 }, async round => (await round()).back, []);
    return wrong.length ? { ok: false, reason: 'the pool did not follow the need', diff: wrong.join(' | ') } : { ok: true };
  },
}];
