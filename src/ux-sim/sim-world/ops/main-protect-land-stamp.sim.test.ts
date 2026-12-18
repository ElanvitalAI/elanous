import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('MAIN-PROTECT-LAND-STAMP: train merge stamps first · hand stamp refused (door · sync and async gateway · bypass forms) · failed stamp never blocks the merge', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'main-protect-land-stamp-'));
  try {
    const summary = await runSimWorlds({
      worldId: 'ops', seed: 1, engine: 'both', only: 'MAIN-PROTECT-LAND-STAMP',
      expectBaseFile: null, runId: 'main-protect-land-stamp', stateRoot, isolate: 'inline',
    });
    expect(summary.scenarios.map((row) => row.verdict)).toEqual(['pass', 'pass']);
    const events = readFileSync(join(summary.scenarios[0]!.dir, 'events.jsonl'), 'utf8');
    expect(events).toContain('"stamp":"ok"');
    expect(events).toContain('"stamp":"FAILED"');
    expect(events).toContain('gh-gateway');
    expect(events).toContain('"async":true');
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
});
