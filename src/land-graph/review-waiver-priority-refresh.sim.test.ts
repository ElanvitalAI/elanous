import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../ux-sim/sim-world/kernel.js';

const only = 'LATEST-REFRESH-STARVED-WAIVER-HELD';

test(`${only}: green`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'review-waiver-priority-refresh-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops', seed: 1, engine: 'both', only, expectBaseFile: null, runId: `rw-refresh-${only.toLowerCase()}`, stateRoot, isolate: 'inline',
    });
    const failed = summary.scenarios.filter((row) => row.verdict !== 'pass');
    expect(failed.map((row) => `${row.verdict}: ${readFileSync(join(row.dir, 'events.jsonl'), 'utf8').slice(-600)}`)).toEqual([]);
    expect(summary.scenarios.length).toBeGreaterThan(0);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 180_000);
