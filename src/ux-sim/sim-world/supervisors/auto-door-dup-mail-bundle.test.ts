import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

test('Automatic doors deduplicate assignments and bundle pregate PRs', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'sim-pregate-reuse-'));
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot,
      only: 'AUTO-DOOR-DUP-MAIL-BUNDLE',
      seed: 1,
      engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/auto-door-dup-mail-bundle.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.map((row) => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null],
      ['graph', 'pass', 'pass', null],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 30_000);
