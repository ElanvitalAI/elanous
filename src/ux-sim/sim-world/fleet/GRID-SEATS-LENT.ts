// GRID-SEATS-LENT — a captain borrows seats on several residences from the conductor's ledger.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeRefill } from '../../../kit/fleet-conductor/refill.js';
import { lendSeats, reclaimSeats, renewSeats, residenceOf, returnSeats, seatFolder, seatHost } from '../../../kit/fleet-conductor/seat-lease.js';
import { turnHolder } from '../../../kit/fleet-conductor/turn.js';
import { fleetInflight } from '../../../kit/stage-slots/live.js';
import { goal } from './fleet-place-in-two-minutes.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as replacementPlace } from './GRID-NEXT-CAPTAIN-GETS-A-PLACE.js';

const CELL = 'GRID-SEATS-LENT', T0 = Date.parse('2026-12-24T00:00:00Z'), MIN = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'Seats on several residences are lent to a captain once, end with it, and come back only when they are empty',
  async run(ctx) {
    const world = (name: string, o: { cap?: number; goals?: number } = {}) => {
      const dir = join(ctx.universeRoot, name, 'loop-agents', 'fleet-conductor');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: Object.fromEntries(Array.from({ length: o.goals ?? 0 }, (_g, i) => [`G${i}`, goal(`G${i}`, 'verified')])), batches: {}, pregates: {} }));
      const w = { now: T0, hosts: ['desk', 'spot-a', 'spot-b', 'paid'], markets: { desk: 'local', paid: 'paid' } as Record<string, string>, away: new Set<string>(), off: new Set<string>(), noTools: new Set<string>(), noBrain: new Set<string>(),
        busy: new Set<string>(), silent: new Set<string>(), started: [] as string[], asked: [] as string[], cap: o.cap ?? 8, d: (runId = 'sim'): ConductorDeps => deps(runId), dir };
      const base = loadFleetConductorPolicy();
      const ports = (): Partial<ConductorPorts> => ({
        clock: () => w.now, hosts: (_p, r) => (r ? r.candidates.map(c => c.host) : [...w.hosts]), market: h => (w.markets[h] ?? 'spot') as never,
        resourceRoom: (_h, _n, _b, bodies) => ({ cap: w.cap, left: Math.max(0, w.cap - (bodies?.length ?? 0)), slots: w.cap }),
        batchHost: h => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(w.now).toISOString() }),
        sandbox: h => !w.noTools.has(h), preemptible: () => false, goingAway: h => w.away.has(h), machineEnded: h => w.off.has(h),
        busyFolders: async (h, own) => w.silent.has(h) ? null : own.filter(f => w.busy.has(f)),
        accountPin: h => { w.asked.push(h); return { account: null, why: 'sim', ...(w.noBrain.has(h) ? { wait: 'every account is full' } : {}) }; },
        throughput: () => ({ lands: null, target: null }), boards: () => [], mail: () => true, brain: async () => 'brief', readBatch: () => null, endedBatches: async () => [],
        launch: (h, _b, goals) => { w.started.push(...goals.map(() => h)); return { ok: true, detail: 'started' }; },
      });
      const deps = (runId: string): ConductorDeps => ({ dir, now: new Date(w.now), liveNow: () => new Date(w.now), runId, policy: base, ports: ports() as ConductorPorts });
      return w;
    };
    await replacementPlace[0]!.run({ ...ctx, universeRoot: join(ctx.universeRoot, 'replacement-place') });
    const p = loadFleetConductorPolicy().grid, end = T0 + 6 * 60 * MIN;

    // C1: 32 seats on four residences. A captain asks for eight: rows on two residences, the local one first, and no server name in them.
    {
      const w = world('c1'), got = await lendSeats(w.d(), 'one', { batch: 'b1', want: 8, until: end });
      assert.deepEqual(got.seats.map(s => [s.residence, s.places]), [[residenceOf('desk'), p.residencePlaces], [residenceOf('spot-a'), p.residencePlaces]]);
      assert.ok(!JSON.stringify(got).includes('spot-a') && !JSON.stringify(got).includes('desk'), 'the captain reads no server name');
      assert.equal(seatHost(w.d(), got.seats[0]!.seat, got.seats[0]!.epoch), 'desk');
      // C2: the same seats are counted as taken wherever room is counted.
      assert.equal(fleetInflight(readLedger(w.d())).get('desk')?.length, p.residencePlaces);
      // C3: one captain has at most a quarter, all together at most half.
      const more = await lendSeats(w.d(), 'one', { batch: 'b1', want: 4, until: end });
      assert.equal(more.seats.length, 0); assert.match(more.short!, /one captain/u);
      const two = await lendSeats(w.d(), 'two', { batch: 'b2', want: 20, until: end });
      assert.equal(two.seats.reduce((n, s) => n + s.places, 0), 8);
      const three = await lendSeats(w.d(), 'three', { batch: 'b3', want: 20, until: end });
      assert.equal(three.seats.length, 0); assert.match(three.short!, /the captains/u);
      assert.equal(new Set([...got.seats, ...two.seats].map(s => s.epoch)).size, 4, 'every row has its own number');
    }

    // C4 · E1: The conductor fills its seats while two captains borrow at the same moment. No server gets more than it holds.
    {
      const w = world('c4', { cap: 2, goals: 12 });
      const [a, b] = await Promise.all([lendSeats(w.d('a'), 'one', { batch: 'b1', want: 2, until: end }), lendSeats(w.d('b'), 'two', { batch: 'b2', want: 2, until: end }), nodeRefill(w.d('refill'), [])]);
      const l = readLedger(w.d()), used = fleetInflight(l);
      for (const h of w.hosts) assert.ok((used.get(h)?.length ?? 0) <= 2, `${h}: ${used.get(h)?.length}`);
      assert.ok(a.seats.length + b.seats.length > 0, 'the captains got seats');
      await nodeRefill(w.d('again'), []);
      for (const h of w.hosts) assert.ok((fleetInflight(readLedger(w.d())).get(h)?.length ?? 0) <= 2, `after another pass: ${h}`);
    }

    // C8: A full fleet. Goals run on 30 of 32 light seats: a captain that waits still gets the two free ones, since a quarter is a quarter of all 32.
    {
      const w = world('c8'), file = join(w.dir, 'ledger.json'), l = JSON.parse(readFileSync(file, 'utf8')) as { batches: Record<string, unknown> };
      w.hosts.forEach((host, h) => { for (let i = 0; i < (h ? 8 : 6); i++) l.batches[`run-${h}-${i}`] = { host, goals: [`R${h}-${i}`], state: 'placed', at: new Date(T0).toISOString(), resourceBody: 'subagent' }; });
      writeFileSync(file, JSON.stringify(l));
      assert.equal([...fleetInflight(readLedger(w.d())).values()].flat().length, 30);
      const got = await lendSeats(w.d(), 'one', { batch: 'b1', want: 3, until: end });
      assert.equal(got.seats.reduce((n, s) => n + s.places, 0), 2, got.short);
      assert.match(got.short!, /no more residence/u);
      assert.equal((await lendSeats(w.d(), 'two', { batch: 'b2', want: 1, until: end })).seats.length, 0, 'and no seat is made out of nothing');
    }

    // C9 · E3: What the servers and the accounts say is read before the turn, so other work goes on meanwhile. A server that leaves after it was read is not lent.
    {
      const w = world('c9'), d = w.d(), held: boolean[] = [], pin = d.ports.accountPin;
      let rooms = 0;
      const ports: ConductorPorts = { ...d.ports, accountPin: h => { held.push(!!turnHolder(d)); w.away.add('spot-a'); return pin(h); }, roomReader: () => { rooms++; held.push(!!turnHolder(d)); return d.ports.resourceRoom!; } };
      const got = await lendSeats({ ...d, ports }, 'one', { batch: 'b1', want: 8, until: end });
      assert.equal(rooms, 1, 'the facts are read once for all servers');
      assert.ok(held.length > 1 && held.every(h => !h), 'nothing was read while the ledger was held');
      assert.ok(got.seats.length > 0 && !got.seats.some(s => s.residence === residenceOf('spot-a')), 'a server that left is not lent');
    }

    // C5 · E2: The captain dies. Its rows end by themselves, are not used any more, and go back when the server has no body of them. A silent server keeps them.
    {
      const w = world('c5'), got = await lendSeats(w.d(), `dies-${ctx.seed}`, { batch: 'b1', want: 8, until: end }), [first, second] = got.seats;
      w.now = T0 + 10 * MIN;
      assert.equal((await renewSeats(w.d(), `dies-${ctx.seed}`, 'b1')).length, 2);
      w.now += (p.seatMin + 1) * MIN;
      assert.equal(seatHost(w.d(), first!.seat, first!.epoch), null, 'past its time nothing is put there');
      assert.equal((await renewSeats(w.d(), `dies-${ctx.seed}`, 'b1')).length, 0, 'and it does not come alive again');
      w.busy.add(seatFolder(first!)); w.silent.add('spot-a');
      assert.deepEqual(await reclaimSeats(w.d()), [], 'a body still runs on one, and the other does not answer');
      assert.equal(fleetInflight(readLedger(w.d())).get('desk')?.length, p.residencePlaces, 'so it is still counted');
      w.busy.clear();
      assert.deepEqual(await reclaimSeats(w.d()), [first!.seat]);
      w.off.add('spot-a');
      assert.deepEqual(await reclaimSeats(w.d()), [second!.seat], 'a server that is off holds nothing');
      const next = await lendSeats(w.d(), 'next', { batch: 'b9', want: 4, until: end });
      assert.ok(next.seats[0]!.epoch > second!.epoch, 'the next loan has a later number');
      assert.equal(await returnSeats(w.d(), 'next', [first!]), 0, 'an old number gives nothing back');
      assert.equal(await returnSeats(w.d(), 'next', next.seats), 1);
    }

    // C6 · E3: One residence is taken away. Its row only leaves the answer; the captain borrows another one in its place.
    {
      const w = world('c6'), got = await lendSeats(w.d(), 'one', { batch: 'b1', want: 8, until: end });
      w.away.add('spot-a');
      const left = await renewSeats(w.d(), 'one', 'b1');
      assert.deepEqual(left.map(s => s.seat), [got.seats[0]!.seat]);
      w.off.add('spot-a'); await reclaimSeats({ ...w.d(), now: new Date(w.now + 1) });
      const other = await lendSeats(w.d(), 'one', { batch: 'b1', want: 4, until: end });
      assert.equal(other.seats.length, 1); assert.notEqual(other.seats[0]!.residence, residenceOf('spot-a'));
    }

    // C7 · E4: No tools, no brain, nothing free: such a residence is not offered, and the answer says why it is short.
    {
      const w = world('c7'); w.noTools.add('desk'); w.noBrain.add('spot-a').add('spot-b');
      const got = await lendSeats(w.d(), 'one', { batch: 'b1', want: 5, until: end });
      assert.deepEqual(got.seats.map(s => s.residence), [residenceOf('paid')]); assert.match(got.short!, /2 without a brain/u);
      const full = world('c7b', { cap: 0 }), none = await lendSeats(full.d(), 'one', { batch: 'b1', want: 5, until: end });
      assert.equal(none.seats.length, 0); assert.ok(none.short);
      // Who may think there is a command on the server: a full one is not asked it, a free one once.
      assert.deepEqual(full.asked, []); const free = world('c7c'); await lendSeats(free.d(), 'one', { batch: 'b1', want: 1, until: end }); assert.deepEqual(free.asked, free.hosts);
      assert.ok(readFileSync(join(w.dir, 'events.jsonl'), 'utf8').includes('"kind":"seats-lent"'));
      // The end of the chunk is the end of every row.
      const late = await lendSeats(w.d(), 'two', { batch: 'b2', want: 1, until: T0 + 5 * MIN });
      assert.ok(late.seats.every(s => s.until === T0 + 5 * MIN));
    }
    return { ok: true };
  },
}];
