import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('judge scene runs through SimKit with its registered green expectation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-input-sim-'));
  try {
    const result = await runSimWorlds({ worldId: 'judge', only: 'REVIEW-INPUT-TRUNCATED-BY-CHANNEL',
      stateRoot: root, runId: 'review-input', engine: 'both', seed: 1, isolate: 'inline',
      expectBaseFile: join(process.cwd(), 'src/ux-sim/worlds/expect/judge/review-input-truncated-by-channel.json') });
    expect(result.scenarios.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null], ['graph', 'pass', null],
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 30000);
