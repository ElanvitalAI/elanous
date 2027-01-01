import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resourceLedgerPath } from '../resource-ledger/resource-ledger.js';
import { bodyRoomScene } from '../ux-sim/sim-world/supervisors/GOAL-GUARDIAN-BODY-ROOM-TABLE-PROOF.js';
import { liveDeps } from './spot-workers.js';

// 1 January 15:21: the shipped guardian read its free seats from a ledger that held none, while every test handed it a filled list. Nothing is
// handed over here: the placing door answers, the answer goes through the world ledger, and the guardian's own live reader takes it from there.
const read = async (edge: 'open' | 'shut' | 'unmeasured') => {
  const root = mkdtempSync(join(tmpdir(), 'free-seats-'));
  try {
    await bodyRoomScene(root, edge, true, resourceLedgerPath(root));
    return liveDeps({ input: { vars: { stateRoot: root, seatState: join(root, 'seats') } } }).goalSeats!();
  } finally { rmSync(root, { recursive: true, force: true }); }
};

test('a server with room has the seats the placing door gives it, a full one has none', async () => {
  const seats = await read('open');
  expect(!!seats['spot-c']).toBe(true);
  expect([seats['desk-a'], seats['fixed-b']]).toEqual([0, 0]);
}, 60_000);

test('full servers are known as full, and one nobody measured is left out', async () => {
  expect(await read('shut')).toEqual({ 'desk-a': 0, 'fixed-b': 0 });
  expect(await read('unmeasured')).toEqual({ 'desk-a': 0 });
}, 60_000);
