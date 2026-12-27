import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimKit } from '../../simkit/run.js';

test('install watch scene runs on the host with two green seeds', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'install-watch-simkit-'));
  try {
    const { receipt } = await runSimKit({
      ref: 'supervisors/INSTALL-WATCH-TELLS-SLOW-FROM-BROKEN',
      seeds: [1, 2], engine: 'both', isolate: 'inline', parent,
      parallel: 1, publish: () => null, sourceHead: null,
      isolationDeps: { lockParent: parent, portFree: async () => true },
    });
    expect(receipt.verdict).toBe('green');
    expect(receipt.runs.map(({ scene, seed, verdicts }) => ({ scene, seed, verdicts }))).toEqual([
      { scene: 'INSTALL-WATCH-TELLS-SLOW-FROM-BROKEN', seed: 1, verdicts: { legacy: 'pass', graph: 'pass' } },
      { scene: 'INSTALL-WATCH-TELLS-SLOW-FROM-BROKEN', seed: 2, verdicts: { legacy: 'pass', graph: 'pass' } },
    ]);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}, 30_000);
