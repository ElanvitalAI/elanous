import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CarryBook } from '../../../kit/grid/carry.js';
import type { ChunkShipment, ChunkShipmentResult, LendPorts } from '../../../kit/fleet-conductor/lend-chunk.js';
import { world } from './CONDUCTOR-LENDS-A-CHUNK.js';

// Exercise the conductor entry and its real settle logic; the captain and landing
// service are simulated. This is not evidence that goal-flow checks or merges a PR.
for (const outcome of ['landed', 'retry'] as const) {
  test(`a ${outcome} gathered shipment reaches its captain before the row ends`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'grid-shipment-'));
    try {
      const a = world(root, outcome, i => i === 0 ? { settled: 'taken', head: 'b'.repeat(40) } : null, { pieces: 1 });
      const carry = a.p.carry, shipments: ChunkShipment[] = [], notices: Array<[ChunkShipment, ChunkShipmentResult]> = [], saved: CarryBook[] = [];
      const result: ChunkShipmentResult = outcome === 'landed'
        ? { outcome, pr: 42, head: 'a'.repeat(40), detail: 'landed' }
        : { outcome, pr: 42, head: 'a'.repeat(40), detail: 'red check' };
      Object.assign(a.p, {
        carry: async (...args: Parameters<LendPorts['carry']>) => {
          const book = await carry(...args);
          return { ...book, gathered: { branch: `grid/${book.batch}`, head: 'a'.repeat(40) } };
        },
        shipChunk: async (shipment: ChunkShipment) => { shipments.push(shipment); return result; },
        notifyCaptain: (shipment: ChunkShipment, answer: ChunkShipmentResult) => { notices.push([shipment, answer]); },
        saveBook: (_batch: string, book: CarryBook) => { saved.push(book); },
      });
      if (outcome === 'landed') expect((await a.whole()).over).toBeDefined();
      else await expect(a.whole()).rejects.toThrow('red check');
      expect(shipments).toHaveLength(1);
      const shipment = shipments[0]!;
      expect(shipment.branch).toBe(`grid/${shipment.batch}`);
      expect(shipment.goals).toEqual(['CELL-0']);
      expect(shipment.captain).toBe(a.rows()[0]!.captain);
      expect(notices).toEqual([[shipment, result]]);
      if (outcome === 'retry') {
        expect(a.rows()[0]!.end).toBeUndefined();
        expect(saved).toHaveLength(1);
        expect(saved[0]!.over).toBeUndefined();
        expect(saved[0]!.gathered).toEqual({ branch: shipment.branch, head: shipment.head });
      } else {
        expect(a.rows()[0]!.end).toBeDefined();
        expect(saved).toHaveLength(0);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 120_000);
}
