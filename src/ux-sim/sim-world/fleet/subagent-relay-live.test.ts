import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

for (const only of ['SUBAGENT-RELAY-LIVE-HANDS-OVER', 'SUBAGENT-RELAY-LIVE-TOOL-RUNNING', 'SUBAGENT-RELAY-LIVE-OTHER-PROCESS', 'SUBAGENT-RELAY-LIVE-OFF']) test(`${only} passes in both SimKit engines`, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'relay-live-'));
  try {
    const result = await runSimWorlds({ worldId: 'fleet', seed: 1, engine: 'both', only, stateRoot, runId: 'relay-live', expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(s => s.verdict), JSON.stringify(result.scenarios).slice(0, 3000)).toEqual(['pass', 'pass']);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
