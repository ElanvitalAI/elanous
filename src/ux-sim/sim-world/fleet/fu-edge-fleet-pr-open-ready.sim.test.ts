import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test.each(['FU-EDGE-FLEET-PR-OPEN-READY', 'FU-EDGE-FLEET-PR-OPEN-READY-REST-REMAINING'])('%s: ready and missing pregate shipping and salvage pass on both engines', async (scenario) => {
  const root = mkdtempSync(join(tmpdir(), 'fleet-pr-ready-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only: scenario, stateRoot: root, runId: 'ready-repair', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.observedReason])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120000);
