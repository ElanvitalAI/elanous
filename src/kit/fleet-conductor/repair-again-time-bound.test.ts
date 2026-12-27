import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveDeps } from './graph-nodes.js';
import { repairAgainDoor } from './repair-again.js';

test('single repair bounds the PR read and refuses an unreadable PR', async () => {
  const root = mkdtempSync(join(tmpdir(), 'repair-bound-'));
  try {
    const d = liveDeps({ input: { vars: { stateRoot: root, seatState: root } } });
    const waits: (number | undefined)[] = [];
    const fake = { ...d, ports: { ...d.ports, prView: (_pr: number, ms?: number) => { waits.push(ms); return null; } } };
    const ask = { pr: 49508, head: '21990978ccd4' + 'a'.repeat(28), by: 'COS', why: 'pregate RED' };
    expect(await repairAgainDoor(fake, ask, root, 45000)).toEqual({ outcome: 'refused', why: 'PR #49508 could not be read' });
    expect(waits).toEqual([45000]);
    expect((await repairAgainDoor(fake, ask, root, 0)).outcome).toBe('refused');
    expect(waits).toEqual([45000]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
