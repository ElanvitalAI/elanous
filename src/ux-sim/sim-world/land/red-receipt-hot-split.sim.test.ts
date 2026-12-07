import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const cell = 'HOT-FILE-SPLIT-RED-RECEIPT-736136';

test('the land pack records the synthetic seven-day before and after receipt', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'land-hot-split-'));
  const worlds = resolve(import.meta.dir, '../../worlds');
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'land', seed: 1, engine: 'graph', only: cell, runDir,
      packRoot: worlds,
      expectFile: join(worlds, 'expect', 'land', 'red-receipt-hot-split.json'),
      expectBaseFile: null,
    });
    expect(rows).toEqual([expect.objectContaining({ verdict: 'pass', scenario: cell })]);
    const records = readFileSync(join(runDir, cell, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line));
    const measured = records.filter(row => row.kind === 'feature-overlap.hot-split' && row.data.event === 'measured');
    expect(measured).toEqual([expect.objectContaining({
      data: expect.objectContaining({ cell, file: 'src/land-graph/red-receipt.ts', before: 15.11, after: 0.5, decreased: true }),
    })]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
