import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, type ConductorDeps, type ConductorPorts } from '../fleet-conductor/graph-nodes.js';
import { lendOnLedger } from '../fleet-conductor/seat-lease.js';
import type { ChunkRow } from '../fleet-conductor/lend-policy.js';
import { readReceiptRows } from '../receipt/index.js';
import { writeJobReceiptIfComplete } from './job-receipt.js';
import { simWorldScenarios } from '../../ux-sim/sim-world/supervisors/grid-of-grids.js';

const T0 = Date.parse('2026-12-26T00:00:00Z');

test('writeJobReceiptIfComplete writes one PASS receipt once, and refuses incomplete, duplicate, or empty jobs', () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-job-receipt-'));
  try {
    const ledger = join(root, 'job-receipts.jsonl');
    expect(writeJobReceiptIfComplete({ ledgerPath: ledger, job: 'job-1', expectedGoals: [], rows: [], now: T0 }).written).toBe(false);

    const active: ChunkRow = { batch: 'b1', captain: 'c1', at: new Date(T0).toISOString(), until: T0 + 60_000, goals: { A: 'e1' }, job: 'job-1' };
    expect(writeJobReceiptIfComplete({ ledgerPath: ledger, job: 'job-1', expectedGoals: ['A', 'B'], rows: [active], now: T0 }).written).toBe(false);

    const n = 1, z = 0;
    const endRow = { at: new Date(T0).toISOString(), why: 'done', pieces: n, results: n, green: n, read: z, awayMin: z, captains: n };
    const dup1: ChunkRow = { ...active, end: endRow, ended: { A: 'h1' } };
    const dup2: ChunkRow = { batch: 'b2', captain: 'c2', at: new Date(T0).toISOString(), until: T0 + 60_000, goals: { A: 'e1', B: 'e2' }, job: 'job-1', end: endRow, ended: { A: 'h1', B: 'h2' } };
    expect(writeJobReceiptIfComplete({ ledgerPath: ledger, job: 'job-1', expectedGoals: ['A', 'B'], rows: [dup1, dup2], now: T0 })).toEqual({
      written: false,
      reason: 'duplicate goal completion: A',
    });

    const ok1: ChunkRow = { ...dup1, servers: ['r-1'], subscriptions: ['agy'] };
    const ok2: ChunkRow = { ...dup2, goals: { B: 'e2' }, ended: { B: 'h2' }, servers: ['r-2'], subscriptions: ['claude'] };
    expect(writeJobReceiptIfComplete({ ledgerPath: ledger, job: 'job-1', expectedGoals: ['A', 'B'], rows: [ok1, ok2], now: T0 })).toEqual({ written: true });
    expect(writeJobReceiptIfComplete({ ledgerPath: ledger, job: 'job-1', expectedGoals: ['A', 'B'], rows: [ok1, ok2], now: T0 })).toEqual({
      written: false,
      reason: 'already recorded',
    });
    expect(readReceiptRows(ledger)).toHaveLength(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('independent jobs and legacy chunks share spare seats but a shared job does not', () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-shared-host-'));
  try {
    const policy = loadFleetConductorPolicy();
    const fullShare = 1, roomCap = 8;
    const d: ConductorDeps = {
      dir: root, now: new Date(T0), liveNow: () => new Date(T0), runId: 'test',
      policy: { ...policy, grid: { ...policy.grid, captainShare: fullShare, allShare: fullShare } },
      ports: {
        hosts: () => ['srv-1'], market: () => 'local' as never,
        resourceRoom: (_h: string, _n: number, _b: string, bodies?: readonly unknown[]) => ({ cap: roomCap, left: Math.max(0, roomCap - (bodies?.length ?? 0)), slots: roomCap }),
        batchHost: (h: string) => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(T0).toISOString() }),
        sandbox: () => true, accountPin: () => ({ account: 'sub-1', why: 'ok' }),
      } as unknown as ConductorPorts,
    };
    const chunk = (batch: string, captain: string, job?: string): ChunkRow => ({ batch, captain, at: new Date(T0).toISOString(), until: T0 + 600_000, goals: {}, ...(job ? { job } : {}) });
    const l = { goals: {}, batches: {}, pregates: {}, chunks: {
      b1: chunk('b1', 'c1', 'job-1'), b2: chunk('b2', 'c2', 'job-2'),
      b3: chunk('b3', 'c3'), b4: chunk('b4', 'c4', 'job-1'),
    } };
    const ask = (batch: string, captain: string) => lendOnLedger(d, l, captain, { batch: `${batch}-captain`, want: 1, until: T0 + 600_000, nextCaptain: true });
    const first = ask('b1', 'c1');
    const independent = ask('b2', 'c2');
    const legacy = ask('b3', 'c3');
    const sibling = ask('b4', 'c4');
    expect(first.seats).toHaveLength(1);
    expect(independent.seats).toHaveLength(1);
    expect(legacy.seats).toHaveLength(1);
    expect(independent.seats[0]?.residence).toBe(first.seats[0]?.residence);
    expect(legacy.seats[0]?.residence).toBe(first.seats[0]?.residence);
    expect(sibling.seats).toHaveLength(0);
    expect(sibling.short).toBeTruthy();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('GRID-OF-GRIDS real three-server scene', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'grid-of-grids-test-'));
  try {
    const events: unknown[] = [];
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string, data: unknown) => events.push({ name, data }) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events.length).toBeGreaterThan(0);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('lendOnLedger places three captains on three distinct servers when nextCaptain is requested', () => {
  const root = mkdtempSync(join(tmpdir(), 'grid-three-captains-'));
  try {
    const policy = loadFleetConductorPolicy();
    const fullShare = 1, roomCap = 8;
    const d: ConductorDeps = {
      dir: root,
      now: new Date(T0),
      liveNow: () => new Date(T0),
      runId: 'test',
      policy: { ...policy, grid: { ...policy.grid, captainShare: fullShare, allShare: fullShare } },
      ports: {
        hosts: () => ['srv-1', 'srv-2', 'srv-3'],
        market: () => 'local' as never,
        resourceRoom: (_h: string, _n: number, _b: string, bodies?: readonly unknown[]) => ({ cap: roomCap, left: Math.max(0, roomCap - (bodies?.length ?? 0)), slots: roomCap }),
        batchHost: (h: string) => ({ hostname: h, cpus: 16, load1: 1, totalRamMb: 131072, freeRamMb: 120000, measuredAt: new Date(T0).toISOString() }),
        sandbox: () => true,
        accountPin: (h: string) => ({ account: `sub-${h}`, why: 'ok' }),
      } as unknown as ConductorPorts,
    };
    const l = { goals: {}, batches: {}, pregates: {} };
    Object.assign(l, { chunks: Object.fromEntries(['b1', 'b2', 'b3'].map((batch, i) => [batch, { batch, captain: `c${i + 1}-captain`, at: new Date(T0).toISOString(), until: T0 + 600_000, goals: {}, job: 'shared-job' }])) });
    const s1 = lendOnLedger(d, l, 'c1-captain', { batch: 'b1-captain', want: 1, until: T0 + 600_000, nextCaptain: true });
    const s2 = lendOnLedger(d, l, 'c2-captain', { batch: 'b2-captain', want: 1, until: T0 + 600_000, nextCaptain: true });
    const s3 = lendOnLedger(d, l, 'c3-captain', { batch: 'b3-captain', want: 1, until: T0 + 600_000, nextCaptain: true });
    expect(new Set([s1.seats[0]?.residence, s2.seats[0]?.residence, s3.seats[0]?.residence]).size).toBe(3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
