import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const cell = 'HOT-FILE-SPLIT-USER-CONFIG-84EDB7';

test('the release pack records the synthetic seven-day before and after receipt', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'user-config-hot-split-'));
  const worlds = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'release', seed: 1, engine: 'graph', only: cell, runDir,
      packRoot: worlds,
      expectFile: join(worlds, 'expect', 'release', 'user-config-hot-split.json'),
      expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ verdict: 'pass', scenario: cell })]);
    const records = readFileSync(join(runDir, cell, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    const measured = records.filter(row => row.kind === 'feature-overlap.hot-split' && row.data.event === 'measured');
    expect(measured).toEqual([expect.objectContaining({
      data: expect.objectContaining({ cell, file: 'src/user-config.ts', before: 13.59, after: 1.2, decreased: true }),
    })]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
