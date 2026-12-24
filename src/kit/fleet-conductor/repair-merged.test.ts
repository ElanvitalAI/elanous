import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveDeps } from './graph-nodes.js';
import { repairAgainDoor, repairAgainManyDoor } from './repair-again.js';

test('merged is settled, unreadable and other states are refused, in both repair doors', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-merged-'));
  try {
    const base = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } });
    const d = { ...base, ports: { ...base.ports, prView: (pr: number) => pr === 1 ? { state: 'MERGED', head: 'a'.repeat(40), isDraft: false } : pr === 2 ? null : { state: pr === 3 ? 'CLOSED' : 'UNKNOWN', head: '', isDraft: false } } };
    const asks = [1, 2, 3, 4].map(pr => ({ pr, head: 'b'.repeat(40), why: 'red', by: 'OP' }));
    expect((await Promise.all(asks.map(a => repairAgainDoor(d, a, root, 100)))).map(r => r.outcome)).toEqual(['merged', 'refused', 'refused', 'refused']);
    expect((await repairAgainManyDoor(d, asks, root, 100)).map(r => r.outcome)).toEqual(['merged', 'refused', 'refused', 'refused']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
