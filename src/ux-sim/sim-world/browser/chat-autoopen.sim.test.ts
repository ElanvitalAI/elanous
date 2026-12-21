import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

const only = 'BROWSER-DEFAULT-TOOL-CHAT-AUTOOPEN';
for (const seed of [1, 2]) test(only + ' seed ' + seed, async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'chat-open-'));
  try {
    const result = await runSimWorlds({ worldId: 'browser', only, engine: 'graph', seed,
      runId: 'chat-open-' + seed, stateRoot, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(row => [row.scenario, row.verdict, row.diffFirstLine])).toEqual([[only, 'pass', null]]);
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
  }
}, 30000);
