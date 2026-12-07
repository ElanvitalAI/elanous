import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const cell = 'CHAIN-CUT-MAIL-QUEUE-KIND-1';

test('the registered mail-queue scene closes a receipt and skips its replay', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'mail-queue-close-replay-'));
  const worlds = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'loop-agent', seed: 1, engine: 'graph', only: cell, runDir,
      packRoot: worlds,
      expectFile: join(worlds, 'expect', 'loop-agent', 'mail-queue-leaf-contract.json'),
      expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ scenario: cell, verdict: 'pass' })]);
    const events = readFileSync(join(runDir, cell, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line) as { kind: string; data: unknown });
    expect(events.filter(event => event.kind.startsWith('mail-queue.receipt.'))).toEqual([
      expect.objectContaining({ kind: 'mail-queue.receipt.arrived', data: expect.objectContaining({ id: 1 }) }),
      expect.objectContaining({ kind: 'mail-queue.receipt.closed', data: expect.objectContaining({ ids: [1], rule: 'close' }) }),
      expect.objectContaining({ kind: 'mail-queue.receipt.replayed', data: { id: 1, plannedActions: 0 } }),
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
