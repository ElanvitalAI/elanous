// SEATS-GO-ON-WITHOUT-THE-TURN — a captain keeps and gives back its seats while another process holds the conductor's ledger.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, saveLedger, type ConductorDeps, type ConductorPorts, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { lendSeats, reclaimSeats, renewSeats, returnSeats, seatHost } from '../../../kit/fleet-conductor/seat-lease.js';
import { endTurn, tryTurn } from '../../../kit/fleet-conductor/turn.js';
import type { SimWorldScenario } from '../types.js';

const CELL = 'SEATS-GO-ON-WITHOUT-THE-TURN', T0 = Date.parse('2026-12-29T00:00:00Z'), MIN = 60_000;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: CELL,
  title: 'A captain keeps and gives back its seats while another process holds the ledger, and no word of it is lost',
  async run(ctx) {
    const policy = loadFleetConductorPolicy(), end = T0 + 6 * 60 * MIN;
    const world = async (name: string) => {
      const dir = join(ctx.universeRoot, name, 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
      const w = { now: T0, waits: 0, away: new Set<string>() };
      const ports = { clock: () => w.now, hosts: (_p: string, r?: { candidates: { host: string }[] }) => r ? r.candidates.map(c => c.host) : ['desk', 'other', 'third', 'fourth'], market: () => 'local',
        resourceRoom: (_h: string, _n: number, _b: unknown, bodies?: unknown[]) => ({ cap: 8, left: Math.max(0, 8 - (bodies?.length ?? 0)), slots: 8 }),
        batchHost: (h: string) => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(w.now).toISOString() }),
        sandbox: () => true, preemptible: () => false, goingAway: (h: string) => w.away.has(h), busyFolders: async () => [], accountPin: () => ({ account: null, why: 'sim' }) } as unknown as ConductorPorts;
      // A wait for the turn is counted, and ends the scene's wait at once.
      const d = (runId = 'captain'): ConductorDeps => ({ dir, now: new Date(w.now), liveNow: () => new Date(w.now), runId, policy: { ...policy, lock: { ...policy.lock, turnWaitSec: 0 } }, ports, waitTurn: async () => { w.waits++; } } as ConductorDeps);
      const got = await lendSeats(d(), 'one', { batch: 'b1', want: 8, until: end });
      assert.equal(got.seats.length, 2, got.short);
      return { ...w, w, dir, d, seats: got.seats };
    };
    const onDisk = (dir: string): Ledger => JSON.parse(readFileSync(join(dir, 'ledger.json'), 'utf8')) as Ledger;

    // C1: Another process holds the turn and has the old ledger in its memory. The captain renews one seat and gives the other back, at once.
    {
      const { w, dir, d, seats: [a, b] } = await world('c1'), round = d('round');
      assert.ok(tryTurn(round)); const old = readLedger(round);
      w.now += 10 * MIN;
      assert.equal(await returnSeats(d(), 'one', [b!]), 1);
      const on = await renewSeats(d(), 'one', 'b1');
      assert.deepEqual(on.map(s => [s.seat, s.until]), [[a!.seat, w.now + policy.grid.seatMin * MIN]]);
      assert.equal(await returnSeats(d(), 'one', [b!]), 0, 'a seat is given back once');
      assert.equal(seatHost(d(), b!.seat, b!.epoch), null, 'a seat that was given back is not used any more');
      // The round writes its whole old ledger: the captain's word stands on the disk.
      saveLedger(round, old); endTurn(round);
      const l = onDisk(dir); assert.equal(l.lent![b!.seat], undefined); assert.equal(l.lent![a!.seat]!.until, on[0]!.until);
      assert.equal(w.waits, 0, 'nobody waited');
      // Past the old time the seat still belongs to the captain; past the new one it goes back as before.
      w.now = a!.until + MIN; assert.ok(seatHost(d(), a!.seat, a!.epoch)); assert.deepEqual(await reclaimSeats(d()), []);
      w.now = on[0]!.until + 1; assert.equal((await renewSeats(d(), 'one', 'b1')).length, 0, 'it does not come alive again'); assert.deepEqual(await reclaimSeats(d()), [a!.seat]);
    }
    // C2: A server leaves: its seat ends by a note too, stays counted, and an older word does not make it longer.
    {
      const { w, dir, d, seats: [a, b] } = await world('c2'), host = seatHost(d(), a!.seat, a!.epoch)!;
      w.now += MIN; w.away.add(host);
      assert.deepEqual((await renewSeats(d(), 'one', 'b1')).map(s => s.seat), [b!.seat]);
      const l = readLedger(d()); assert.equal(l.lent![a!.seat]!.until, w.now); assert.equal(l.lent![a!.seat]!.places, a!.places, 'counted until it is seen empty');
      saveLedger(d(), l); assert.equal(onDisk(dir).lent![a!.seat]!.until, w.now);
    }
    // C3: Old numbers and lost rows: a note never makes a seat, and an old number neither renews nor gives back.
    {
      const { dir, d, seats: [a, b] } = await world('c3');
      assert.equal(await returnSeats(d(), 'one', [{ seat: a!.seat, epoch: a!.epoch + 7 }]), 0);
      assert.equal(await returnSeats(d(), 'two', [a!]), 0, 'only its own captain gives a seat back');
      await returnSeats(d(), 'one', [a!, b!]); saveLedger(d(), readLedger(d()));
      const next = await lendSeats(d(), 'two', { batch: 'b2', want: 1, until: end });
      assert.ok(seatHost(d(), next.seats[0]!.seat, next.seats[0]!.epoch), 'the next loan is not touched by the old notes');
      // C4: Notes the ledger has for long are cleared; a half-written one is passed over.
      const notes = join(dir, 'seat-notes'), hour = new Date(Date.now() - 2 * 60 * MIN);
      for (const f of readdirSync(notes)) utimesSync(join(notes, f), hour, hour);
      writeFileSync(join(notes, `${next.seats[0]!.seat}-${next.seats[0]!.epoch}.on`), '{"seat":');
      const l = readLedger(d()); saveLedger(d(), l);
      assert.deepEqual(readdirSync(notes), [`${next.seats[0]!.seat}-${next.seats[0]!.epoch}.on`]); assert.ok(readLedger(d()).lent![next.seats[0]!.seat]);
    }
    // C5: The note cannot be written: the turn is taken as before, and the reason is in the events.
    {
      const { w, dir, d, seats: [a] } = await world('c5');
      rmSync(join(dir, 'seat-notes'), { recursive: true, force: true }); writeFileSync(join(dir, 'seat-notes'), 'not a folder');
      w.now += MIN; assert.equal((await renewSeats(d(), 'one', 'b1')).length, 2);
      assert.equal(onDisk(dir).lent![a!.seat]!.until, w.now + policy.grid.seatMin * MIN);
      assert.equal(await returnSeats(d(), 'one', [a!]), 1); assert.equal(onDisk(dir).lent![a!.seat], undefined);
      assert.ok(readFileSync(join(dir, 'events.jsonl'), 'utf8').includes('"kind":"seat-note-failed"'));
    }
    return { ok: true };
  },
}];
