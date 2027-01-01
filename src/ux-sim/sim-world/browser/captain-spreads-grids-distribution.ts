import assert from 'node:assert/strict';
import { acquireLease, cellWriterLeasePath, fileLeaseStore, type CellWriterLease } from '../../../nexus/cell-writer-lease.js';
import { createGridLedger, type GridCaps, type GridLeaseInput } from '../../grid-ledger.js';
import type { SimWorldScenarioContext } from '../types.js';

const GRID_ID = 'grid-captain-distribution';
const VERSION = 'distribution-v1';
const CONFLICTING_CELL = 'src/shared/conflict.ts';
const NOW = Date.parse('2026-12-27T18:00:00.000Z');
const SILENCE_MINUTES = 10;
const HOSTS = ['server-east', 'server-west'] as const;
const BODY_IDS = ['body-1', 'body-2', 'body-3', 'body-4'] as const;
const BODY_HOSTS = ['server-east', 'server-east', 'server-west', 'server-west'] as const;
const CAPS: GridCaps = { trainShards: 1, gatePods: 1, taPods: 1, taParents: 1, remoteGateSlots: 1 };

export interface DistributionProof {
  readonly bodyIds: readonly string[];
  readonly bodyHosts: readonly string[];
  readonly grid: string;
  readonly acceptedWriters: number;
  readonly refusedWriters: number;
  readonly writerOrder: readonly string[];
  readonly holderAfterConflict: string;
  readonly hostCounts: readonly number[];
}

function bodyLease(id: string, host: string): GridLeaseInput {
  return {
    fp: `distribution:${id}`,
    grid: GRID_ID,
    host,
    lane: 'hand',
    mission: { cell: 'ELAN-ASK-RUN-E49849FA-AC23-4299-B132-83B549B2BD2C-1' },
  };
}

function writerLease(seat: string, host: string) {
  return {
    version: VERSION,
    cell: CONFLICTING_CELL,
    seat,
    worktree: `/fleet/${host}/${seat.toLowerCase()}`,
    head: `${seat.toLowerCase()}-head`,
    nowMs: NOW,
    assignment: { worker: seat.toLowerCase(), brain: 'codex', host, door: 'fleet' } as const,
  };
}

export async function runCaptainSpreadsGridsDistribution(ctx: SimWorldScenarioContext): Promise<{ ok: true; proof: DistributionProof } | { ok: false; reason: string; diff: string }> {
  try {
    const ledger = createGridLedger({ now: () => NOW, heartbeatTtlMs: 60_000 });
    ledger.registerGrid({ id: GRID_ID, hosts: HOSTS.map(host => ({ host, capacity: 2 })), caps: CAPS });
    for (let i = 0; i < BODY_IDS.length; i += 1) ledger.createLease(bodyLease(BODY_IDS[i]!, BODY_HOSTS[i]!));

    const store = fileLeaseStore(cellWriterLeasePath(ctx.universeRoot));
    const first = acquireLease(store, writerLease('writer-a', 'server-east'), SILENCE_MINUTES);
    const second = acquireLease(store, writerLease('writer-b', 'server-west'), SILENCE_MINUTES);
    const rows = store.read();
    const holder = rows.at(-1);
    const hostCounts = HOSTS.map(host => ledger.who({ host }).leases.filter(row => row.state === 'active').length);
    const proof: DistributionProof = {
      bodyIds: [...BODY_IDS],
      bodyHosts: [...BODY_HOSTS],
      grid: GRID_ID,
      acceptedWriters: Number(first.ok) + Number(second.ok),
      refusedWriters: Number(!first.ok) + Number(!second.ok),
      writerOrder: first.ok && !second.ok ? [first.lease.seat, second.holder.seat] : [],
      holderAfterConflict: holder?.seat ?? '',
      hostCounts,
    };

    assert.deepEqual(proof.bodyIds, ['body-1', 'body-2', 'body-3', 'body-4']);
    assert.deepEqual(proof.bodyHosts, ['server-east', 'server-east', 'server-west', 'server-west']);
    assert.equal(proof.grid, 'grid-captain-distribution');
    assert.deepEqual(proof.hostCounts, [2, 2]);
    assert.equal(proof.acceptedWriters, 1);
    assert.equal(proof.refusedWriters, 1);
    assert.deepEqual(proof.writerOrder, ['WRITER-A', 'WRITER-A']);
    assert.equal(proof.holderAfterConflict, 'WRITER-A');
    assert.equal(first.ok, true);
    assert.equal(second.ok, false);
    if (second.ok || second.reason !== 'held' || second.holder.seat !== 'WRITER-A') throw new Error('the second conflicting writer was not held by the first writer');
    if (rows.length !== 1 || !holder || holder.cell !== CONFLICTING_CELL || holder.version !== VERSION) throw new Error('conflicting writers did not stay in one serialized cell lease');

    ctx.recorder.event('captain-spreads-grids-distribution', {
      bodies: proof.bodyIds,
      servers: proof.bodyHosts,
      grid: proof.grid,
      accepted: proof.acceptedWriters,
      refused: proof.refusedWriters,
      writerOrder: proof.writerOrder,
    });
    return { ok: true, proof };
  } catch (error) {
    return { ok: false, reason: 'distribution proof failed', diff: String(error instanceof Error ? error.stack : error).replace(/\s+/gu, ' ').slice(0, 1800) };
  }
}

export const simWorldScenarios: readonly [{ id: 'CAPTAIN-SPREADS-GRIDS-DISTRIBUTION'; title: string; run: (ctx: SimWorldScenarioContext) => ReturnType<typeof runCaptainSpreadsGridsDistribution> }] = [{
  id: 'CAPTAIN-SPREADS-GRIDS-DISTRIBUTION',
  title: 'Four bodies across two servers return one accepted result with serialized conflicting writers',
  run: runCaptainSpreadsGridsDistribution,
}];

export type DistributionLeaseRow = CellWriterLease;
