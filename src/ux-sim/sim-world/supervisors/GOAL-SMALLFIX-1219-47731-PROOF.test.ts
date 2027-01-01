import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const sourceLoadingTest = 'src/land-graph/train/green-intake.test.ts';

test('existing policy source-loading test passes', () => {
  const result = spawnSync(process.execPath, ['test', sourceLoadingTest], { cwd: root, encoding: 'utf8' });
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  console.log(`$ bun test ${sourceLoadingTest}\n${output}exit code: ${result.status}`);
  if (result.error || result.status !== 0) throw new Error(`${sourceLoadingTest}: ${result.error ?? ''}\n${output}`);
  expect(output).toMatch(/Ran [1-9]\d* tests? across 1 file/);
  expect(output).toMatch(/\b0 fail\b/);
}, 60_000);

test('existing train policy source-loading scene passes on both engines', async () => {
  const packRoot = join(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'train-source-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', only: 'HOT-FILE-SPLIT-LAND-TRAIN-44D10D', packRoot, runDir,
      seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/hot-file-split-land-train-44d10d.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 60_000);
