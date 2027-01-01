import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('relay ships finished work with or without an authored heading through the real product path', async () => {
  const packRoot = join(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-58209-title-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', only: 'FLEET-PR-TITLE-IS-THE-GOAL-HEADING', packRoot, runDir, seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/fleet-pr-title-is-the-goal-heading.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('land repair 58209 keeps both supervisor registration paths through the real product functions', async () => {
  const packRoot = join(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-58209-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', only: 'GOAL-LAND-REPAIR-58209-PROOF', packRoot, runDir, seed: 1, engine: 'both',
      expectFile: join(packRoot, 'expect/supervisors/GOAL-LAND-REPAIR-58209-PROOF.json'), expectBaseFile: null,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
