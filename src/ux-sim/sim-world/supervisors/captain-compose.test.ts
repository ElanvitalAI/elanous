import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';
import { simWorldScenarios } from './captain-compose.js';

for (const { id } of simWorldScenarios) test(id, async () => {
  const root = mkdtempSync(join(tmpdir(), 'captain-compose-'));
  try {
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id, stateRoot: root, runId: 'captain-compose', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => [s.verdict, s.verdict === 'pass' ? '' : JSON.stringify(s)])).toEqual([['pass', ''], ['pass', '']]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 60_000);
