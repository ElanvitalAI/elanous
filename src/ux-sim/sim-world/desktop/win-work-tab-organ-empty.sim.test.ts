import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('Work loads the same organ’s Kanban card and artifact after the run', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'simkit-work-organ-'));
  try {
    const result = await runSimKit({
      ref: 'desktop/win-work-tab-organ-empty',
      seeds: [1],
      isolate: 'inline',
      engine: 'graph',
      // The scene calls handlers in process and never opens a socket.
      isolationDeps: { lockParent: join(parent, 'ports'), portFree: async () => true },
      parent,
      publish: () => null,
      sourceHead: null,
    });
    if (result.receipt.verdict !== 'green') {
      throw new Error(JSON.stringify(result.receipt, null, 2));
    }
    expect(result.graphStatus).toBe('done');
    expect(result.receipt.scenes).toEqual(['WIN-WORK-TAB-ORGAN-EMPTY']);
    expect(result.receipt.totals).toMatchObject({ runs: 1, pass: 1, failures: 0 });
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 120_000);
