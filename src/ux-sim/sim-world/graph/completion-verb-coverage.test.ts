import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

const packRoot = resolve(import.meta.dir, '../../worlds');

test('HETERO-M1-VERBS-DEFAULT-1: the registered catalog scene reaches every verb family', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'completion-verb-coverage-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'graph',
      only: 'HETERO-M1-VERBS-DEFAULT-1',
      seed: 1,
      engine: 'both',
      packRoot,
      expectFile: join(packRoot, 'expect/graph/verbs-by-default.json'),
      expectBaseFile: null,
      runDir,
    });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.actual, row.diffFirstLine ?? undefined).toBe('pass');
      expect(row.verdict).toBe('pass');
    }
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 20_000);
