import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { existingRequest, loadRepairOwnerPolicy } from '../../../land-graph/review-reject-owner.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('room handoff findings stay closed on two seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sim-room-findings-'));
  try {
    const result = await runSimKit({ ref: 'land/OPEN-FINDINGS-CLOSED-REPAIR-NO-ROOM-NOT-COUNTED', seeds: [1, 2], isolate: 'inline',
      isolationDeps: { lockParent: parent, portFree: async () => true }, parent, publish: () => null, sourceHead: null });
    expect(result.receipt.why).toEqual([]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 2, pass: 2, failures: 0 });
  } finally { rmSync(parent, { recursive: true, force: true }); }
}, 240_000);

test('room refusals do not hide or inflate other refusal counts', () => {
  const root = mkdtempSync(join(tmpdir(), 'room-count-'));
  const policy = loadRepairOwnerPolicy();
  const head = 'abcdef1234567890';
  const add = (i: number, summary: string) => {
    const dir = join(root, policy.launch.dir, `rro-60041-abcdef12-202601010000${String(i).padStart(2, '0')}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'batch.log'), JSON.stringify({ envelopes: [{ state: 'refused', summary }] }));
  };
  try {
    for (let i = 0; i < 6; i++) add(i, 'waiting for room');
    expect(existingRequest(root, policy, 60041, head)?.refusedTries).toBe(0);
    for (let i = 6; i < 11; i++) add(i, 'repair branch lease is held');
    expect(existingRequest(root, policy, 60041, head)?.refusedTries).toBe(5);
    add(11, 'waiting for room');
    expect(existingRequest(root, policy, 60041, head)?.refusedTries).toBe(5);
    add(12, 'repair branch lease is held');
    expect(existingRequest(root, policy, 60041, head)?.refusedTries).toBe(6);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
