import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('remote subagent scene runs in both engines', async () => {
  const root = mkdtempSync(join(tmpdir(), 'remote-subagent-scene-'));
  try {
    const result = await runSimWorlds({ worldId: 'elan-organ', only: 'M5-SUBAGENT-REMOTE-TAB', engine: 'both',
      seed: 1, runId: 'remote-subagent', stateRoot: root, expectBaseFile: null, isolate: 'inline' });
    expect(result.scenarios.map(r => [r.engine, r.verdict, r.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120_000);
