import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../src/ux-sim/sim-world/kernel.js';

test('chat outcome repair scene runs through both simulation engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-66205-'));
  try {
    const root = join(import.meta.dir, '../src/ux-sim/worlds');
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot: root,
      only: 'CHAT-SAYS-WHAT-THE-TOOL-SAID',
      seed: 1,
      engine: 'both',
      expectFile: join(root, 'expect/supervisors/chat-says-what-the-tool-said.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.map(row => [row.engine, row.actual, row.verdict]), JSON.stringify(out.rows)).toEqual([
      ['legacy', 'pass', 'pass'],
      ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
// source: #66205
}, 240_000);
