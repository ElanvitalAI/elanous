import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const only = 'GOAL-BROWSER-AGENT-PROFILE-ISOLATION-DEFAULT-PROOF';
test(only, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'agent-profile-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only, engine: 'graph', seed: 1,
      runId: 'agent-profile-proof', stateRoot, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.verdict, row.diffFirstLine])).toEqual([[only, 'pass', null]]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
});
