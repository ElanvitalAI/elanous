import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('isolated CLI launches are seatless and fence pinned providers', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-seat-cwd-'));
  try {
    const result = await runSimKit({
      ref: 'simkit/test-universe-seat-cwd',
      seeds: [1],
      isolate: 'inline',
      // This scene uses synthetic providers and never binds a port.
      isolationDeps: { lockParent: parent, portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    expect(result.graphStatus, JSON.stringify(result.receipt)).toBe('done');
    expect(result.receipt.verdict, JSON.stringify(result.receipt)).toBe('green');
    expect(result.receipt.scenes).toEqual(['TEST-UNIVERSE-SEAT-CWD-LEAK']);
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 90_000);
