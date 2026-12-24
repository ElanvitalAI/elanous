import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { lendSeats, residenceOf, seatHost } from '../../../kit/fleet-conductor/seat-lease.js';
import type { SimWorldScenario } from '../types.js';
import { runGrid } from './world.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{ id: 'GREEN-GRID-CHECK-GETS-A-PLACE', title: 'A check gets one place within the fleet share', async run(ctx) {
  const lines: string[] = [];
  const seen = await runGrid(ctx.universeRoot, 10, 'five', { say: line => lines.push(line) });
  assert.ok(!lines.some(line => line.includes('no seat for a check: one captain has at most')), 'seed 10: own share must not block a check');
  const dir = join(ctx.universeRoot, 'check-ledger'); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
  const now = Date.parse('2026-12-24T00:00:00Z'), hosts = ['a', 'b', 'c', 'd'], policy = loadFleetConductorPolicy();
  const ports = { clock: () => now, hosts: () => hosts, market: () => 'spot', resourceRoom: (_h: string, _n: unknown, _b: unknown, bodies: unknown[]) => ({ cap: 4, left: Math.max(0, 4 - (bodies?.length ?? 0)), slots: 4 }), batchHost: (h: string) => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(now).toISOString() }), sandbox: () => true, preemptible: () => false, goingAway: () => false, accountPin: () => ({ account: null, why: 'sim' }) } as unknown as ConductorPorts;
  const d: ConductorDeps = { dir, now: new Date(now), liveNow: () => new Date(now), runId: 'sim', policy, ports }, until = now + 600_000;
  const own = await lendSeats(d, 'one', { batch: 'work', want: 4, until }); assert.equal(own.seats.reduce((n, s) => n + s.places, 0), 4);
  const home = seatHost(d, own.seats[0]!.seat, own.seats[0]!.epoch)!;
  const ask = { batch: 'check', want: 1, until, check: true as const, without: [residenceOf(home)] };
  const check = await lendSeats(d, 'one', ask); assert.equal(check.seats.length, 1); assert.notEqual(seatHost(d, check.seats[0]!.seat, check.seats[0]!.epoch), home);
  assert.equal((await lendSeats(d, 'one', ask)).seats.length, 0, 'at most one check');
  const capped = { ...d, policy: { ...policy, grid: { ...policy.grid, allShare: 0 } } };
  assert.equal((await lendSeats(capped, 'two', { ...ask, batch: 'check-two' })).seats.length, 0, 'fleet share still applies');
  ctx.recorder.event('green-grid', { seen }); return { ok: true };
} }];
