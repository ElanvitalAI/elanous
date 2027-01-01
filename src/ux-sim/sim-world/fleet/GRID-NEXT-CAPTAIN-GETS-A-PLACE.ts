// A replacement captain needs one real place even while its bodies still hold its share.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { lendSeats, renewSeats, returnSeats, seatHost } from '../../../kit/fleet-conductor/seat-lease.js';
import { nextCaptainWant, placeNextCaptain } from '../../../kit/grid/carry-live.js';
import { carryOnce } from '../../../kit/grid/carry.js';
import { chunkOf } from './grid-borrows.js';
import type { SimWorldScenario } from '../types.js';

const T = Date.parse('2026-12-24T00:00:00Z'), END = T + 36000000;
export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GRID-NEXT-CAPTAIN-GETS-A-PLACE', title: 'A replacement captain gets one place', async run(ctx) {
  const dir = join(ctx.universeRoot, 'ledger', 'loop-agents', 'fleet-conductor'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  const hosts = ['a', 'b', 'c', 'd'], state = { cap: 4, blocked: false };
  const policy = loadFleetConductorPolicy();
  const ports = { clock: () => T, hosts: () => hosts, market: () => 'spot',
    resourceRoom: (_h: string, _n: unknown, _b: unknown, bodies: unknown[]) => ({ cap: state.cap, left: state.blocked ? 0 : Math.max(0, state.cap - (bodies?.length ?? 0)), slots: state.cap }),
    batchHost: (h: string) => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(T).toISOString() }),
    sandbox: () => true, preemptible: () => false, goingAway: () => false, machineEnded: () => false, accountPin: () => ({ account: null, why: 'sim' }) } as unknown as ConductorPorts;
  const d = (): ConductorDeps => ({ dir, now: new Date(T), liveNow: () => new Date(T), runId: 'sim', policy, ports });
  const otherDir = join(ctx.universeRoot, 'one-place'); mkdirSync(otherDir, { recursive: true });
  writeFileSync(join(otherDir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  // With its share free, the next captain goes on with as many bodies at once as the chunk had, and never past the share.
  const open = await lendSeats({ ...d(), dir: otherDir }, 'fresh', nextCaptainWant({ batch: 'fresh', until: END, chunk: { places: 3 } }, []));
  assert.equal(open.seats.reduce((n, s) => n + s.places, 0), 3);
  assert.equal(readLedger({ ...d(), dir: otherDir }).lent![open.seats[0]!.seat]!.reason, undefined);
  const rest = await lendSeats({ ...d(), dir: otherDir }, 'fresh', { batch: 'fresh', want: 20, until: END, nextCaptain: true });
  assert.equal(rest.seats.reduce((n, s) => n + s.places, 0), 1);
  const body = await lendSeats(d(), 'one', { batch: 'work', want: 4, until: END });
  assert.equal(body.seats.reduce((n, s) => n + s.places, 0), 4);
  const ordinary = await lendSeats(d(), 'one', { batch: 'work', want: 1, until: END });
  assert.equal(ordinary.seats.length, 0);
  const ask = nextCaptainWant({ batch: 'work', until: END, chunk: { places: 4 } }, []);
  assert.equal(ask.want, 4); assert.equal(ask.nextCaptain, true);
  const replacement = await lendSeats(d(), 'one', { ...ask, want: 20 });
  assert.equal(replacement.seats.reduce((n, s) => n + s.places, 0), 1);
  ctx.recorder.event('row', { point: 1, result: 'one place, ordinary share unchanged' });
  const row = readLedger(d()).lent![replacement.seats[0]!.seat]!;
  assert.equal(row.reason, 'next captain over its share');
  ctx.recorder.event('row', { point: 4, result: row.reason });
  state.cap = 8;
  const more = await lendSeats(d(), 'one', { batch: 'work', want: 1, until: END });
  assert.equal(more.seats.reduce((n, s) => n + s.places, 0), 1);
  ctx.recorder.event('row', { point: 3, result: 'ordinary ask lends more when share permits' });
  state.blocked = true;
  const full = await lendSeats(d(), 'two', nextCaptainWant({ batch: 'other', until: END, chunk: { places: 4 } }, []));
  assert.equal(full.seats.length, 0); assert.match(full.short!, /room/u);
  state.blocked = false; state.cap = 4;
  const allPolicy = { ...policy, grid: { ...policy.grid, allShare: 0 } };
  const capped = await lendSeats({ ...d(), policy: allPolicy }, 'two', nextCaptainWant({ batch: 'other', until: END, chunk: { places: 4 } }, []));
  assert.equal(capped.seats.length, 0); assert.match(capped.short!, /captains have at most/u);
  ctx.recorder.event('row', { point: 2, result: 'all share and room limit the place' });
  const c = await chunkOf(ctx.universeRoot, 'round', { pieces: 1, want: 0, hosts: 2 });
  let places = 0, began = 0, first = true; const unfit = new Set<string>(); state.blocked = true;
  Object.assign(c.book, { want: 4, seats: body.seats, running: { body: { host: 'a', seat: body.seats[0]!.seat, epoch: body.seats[0]!.epoch, goal: 'work', misses: 0 } } });
  const original = c.book.at;
  Object.assign(c.carry, { renew: () => renewSeats(d(), 'one', 'work'), look: () => first ? { out: [], keep: [], without: [], ended: false, quiet: 0, running: false } : null, machineEnded: () => true, place: (estate: Parameters<typeof placeNextCaptain>[1], past: string[]) => placeNextCaptain(c.book, estate, past, unfit, {
    lend: ask => lendSeats(d(), c.book.captain, ask), back: seats => returnSeats(d(), c.book.captain, seats),
    host: (seat, epoch) => seatHost(d(), seat, epoch), settle: (_at, _dir, _estate, n) => { places = n; return null; }, workDir: '~/work',
  }), begin: () => { began++; return true; } });
  await carryOnce(c.book, c.carry); assert.equal(began, 1); assert.equal(c.book.at, original); assert.equal(c.book.restarted, original);
  first = false; const said = await carryOnce(c.book, c.carry);
  assert.match(said.note!, /no place.*room.*next look in one minute/u); assert.equal(c.book.over, undefined);
  c.w.now += 7 * 3600000; const again = await carryOnce(c.book, c.carry);
  assert.match(again.note!, /next look in one minute/u); assert.equal(c.book.over, undefined);
  ctx.recorder.event('row', { point: 5, result: 'the next round is named and the chunk waits' });
  state.blocked = false; await carryOnce(c.book, c.carry);
  assert.equal(began, 2); assert.notEqual(c.book.at, original); assert.equal(places, 1); assert.ok(c.book.own); assert.ok(c.book.running.body);
  // ELANS-SIDE-BY-SIDE: three elans and a server with one place. The two other places are asked for elsewhere, and no longer once a server has all three.
  const three = await chunkOf(ctx.universeRoot, 'three-elans', { pieces: 3, want: 0, hosts: 2 }), wide = join(ctx.universeRoot, 'wide-ledger'); mkdirSync(wide, { recursive: true }); writeFileSync(join(wide, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  Object.assign(three.book, { chunk: { ...three.book.chunk, places: 3 } }); const w = (): ConductorDeps => ({ ...d(), dir: wide }), sent: (number | undefined)[][] = [];
  const place = async () => { const got = await placeNextCaptain(three.book, { turn: 1, chunk: three.book.chunk, rows: [], jobs: [], seats: [], commits: [], questions: [] } as unknown as Parameters<typeof placeNextCaptain>[1], [], new Set(), { lend: ask => lendSeats(w(), 'three', ask), back: seats => returnSeats(w(), 'three', seats),
    host: (seat, epoch) => seatHost(w(), seat, epoch), settle: (_at, _dir, estate, n) => { sent.push([n, estate.chunk.want]); return null; }, workDir: '~/work' }); assert.ok('seat' in got, JSON.stringify(got)); await returnSeats(w(), 'three', [got.seat!]); };
  state.cap = 1; await place(); assert.deepEqual([sent.at(-1), three.book.want], [[1, 2], 2]); await place(); assert.deepEqual([sent.at(-1), three.book.want], [[1, 2], 2], 'a second placement asks for more');
  state.cap = 4; await place(); assert.deepEqual([sent.at(-1), three.book.want, three.book.short], [[3, 0], 0, undefined]);
  ctx.recorder.event('row', { point: 6, result: 'the places a server lacks are asked for elsewhere' });
  return { ok: true };
} }];
