import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('stopped hands use the steward in both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'stopped-hands-real-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', only: 'STOPPED-HANDS-ARE-HELPED-BY-THE-REAL-ROAD', seed: 1, engine: 'both', stateRoot: root, runId: 'stopped-hands-real', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.engine, r.verdict, r.observedReason])).toEqual([['legacy', 'pass', null], ['graph', 'pass', null]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 240_000);
