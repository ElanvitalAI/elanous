import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('agent startup writes its debug event only under the selected state root', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-agent-debug-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'agent',
      packRoot: join(import.meta.dir, '../../worlds'),
      expectFile: join(import.meta.dir, '../../worlds/sim-world-expect.json'),
      only: 'ELN-AGENT-DEBUG-LOG-IN-WORKDIR',
      engine: 'both',
      seed: 1,
      expectBaseFile: null,
      runDir,
    });
    expect(rows.map(row => [row.engine, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', null],
      ['graph', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);
