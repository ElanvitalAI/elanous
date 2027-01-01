import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess, SIM_WORLD_PACK_ROOT } from '../kernel.js';

test('message preview refuses real unapproved starts on both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'message-preview-'));
  try {
    const output = await runSimWorldPackInProcess({ world: 'graph', packRoot: SIM_WORLD_PACK_ROOT,
      only: 'PLAY-SHOWS-A-MESSAGE-WITHOUT-SENDING', seed: 1, engine: 'both',
      expectFile: join(SIM_WORLD_PACK_ROOT, 'expect/graph/play-shows-a-message-without-sending.json'),
      expectBaseFile: null, runDir });
    expect(output.rows.map(({ engine, actual, verdict }) => [engine, actual, verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 180_000);
