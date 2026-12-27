import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

for (const seed of [1, 2]) test(`recovery real road seed ${seed}`, async () => {
  const only = 'OPEN-FINDINGS-CLOSED-FU-RECOVERY-ED73E9CB7F4D3799AC1C-14';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'recovery-real-road-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only, seed, engine: 'legacy', runDir,
      expectFile: join(packRoot, 'expect/supervisors', only.toLowerCase() + '.json'), expectBaseFile: null });
    expect(result.rows.map(r => [r.actual, r.verdict])).toEqual([['pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 300_000);

test('land repair proof keeps the recovery road and clears proof-only', async () => {
  const only = 'GOAL-LAND-REPAIR-60037-PROOF';
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'land-repair-60037-'));
  try {
    const result = await runSimWorldPackInProcess({ world: 'supervisors', packRoot, only, seed: 1, engine: 'legacy', runDir,
      expectFile: join(packRoot, 'expect/supervisors', only.toLowerCase() + '.json'), expectBaseFile: null });
    expect(result.rows.map(r => [r.actual, r.verdict])).toEqual([['pass', 'pass']]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 300_000);
