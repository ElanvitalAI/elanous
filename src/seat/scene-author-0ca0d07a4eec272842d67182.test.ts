import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runSimWorldPackInProcess } from '../ux-sim/sim-world/kernel.js';

const only = 'GOAL-ELN-OP-TUI-RESTART-NEW-BUILD-PROOF';
test(only, async () => {
  const packRoot = join(import.meta.dir, '../ux-sim/worlds');
  const { seed } = parse(readFileSync(join(packRoot, 'packs', 'supervisors', only + '.yaml'), 'utf8'));
  const runDir = mkdtempSync(join(tmpdir(), 'director-resume-'));
  try {
    const { rows } = await runSimWorldPackInProcess({
      world: 'supervisors', only, packRoot, runDir, seed, engine: 'both',
      expectFile: join(packRoot, 'expect', 'supervisors', only + '.json'), expectBaseFile: null,
    });
    for (const row of rows) if (row.actual !== 'pass') console.error(row.engine, row.diffFirstLine);
    expect(rows.map(row => [row.scenario, row.engine, row.actual, row.verdict])).toEqual([
      [only, 'legacy', 'pass', 'pass'], [only, 'graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}, 120_000);
