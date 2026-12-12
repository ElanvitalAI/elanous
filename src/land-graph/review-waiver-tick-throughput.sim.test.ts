import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

test('REVIEW-WAIVER-TICK-THROUGHPUT: green', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-waiver-tick-throughput-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'judge', seed: 1, engine: 'both', only: 'REVIEW-WAIVER-TICK-THROUGHPUT',
      expectBaseFile: null, runId: 'review-waiver-tick-throughput', stateRoot, isolate: 'inline',
    });
    expect(summary.scenarios.map(row => row.verdict === 'pass' ? 'pass'
      : readFileSync(join(row.dir, 'events.jsonl'), 'utf8').slice(-2000))).toEqual(['pass', 'pass']);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);
