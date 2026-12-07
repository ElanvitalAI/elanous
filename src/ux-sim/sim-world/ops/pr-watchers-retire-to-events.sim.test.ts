import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('the registered mirror scene records synthetic PR ref events', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-pr-watchers-'));
  try {
    const result = await runSimWorlds({
      worldId: 'ops', seed: 33, engine: 'legacy', only: 'PR-WATCHERS-RETIRE-TO-EVENTS-MIRROR',
      stateRoot: root, runId: 'pr-watchers', expectBaseFile: null, isolate: 'inline',
    });
    expect(result.scenarios.map(row => [row.scenario, row.verdict])).toEqual([
      ['PR-WATCHERS-RETIRE-TO-EVENTS-MIRROR', 'pass'],
    ]);
    expect(result.ok).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
