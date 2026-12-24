import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

// Keep the simulation fail-closed, but distinguish a missing test prerequisite from a regression.
const candidates = process.env.ELANOUS_TEST_POWERSHELL
  ? [process.env.ELANOUS_TEST_POWERSHELL]
  : process.platform === 'win32' ? ['powershell.exe', 'pwsh.exe'] : ['pwsh', 'powershell'];
const hasPowerShell = candidates.some(candidate => spawnSync(process.platform === 'win32' ? 'where.exe' : 'which', [candidate]).status === 0);

test.skipIf(!hasPowerShell)('supervisors/WIN-UPDATE-INSTALLS-ONCE executes the installer scenes in both engines', async () => {
  const packRoot = resolve(import.meta.dir, '../../worlds');
  const runDir = mkdtempSync(join(tmpdir(), 'win-update-sim-'));
  try {
    const result = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'WIN-UPDATE-INSTALLS-ONCE', seed: 1,
      engine: 'both', expectFile: join(packRoot, 'expect/supervisors/WIN-UPDATE-INSTALLS-ONCE.json'),
      expectBaseFile: null, runDir,
    });
    expect(result.rows.map(row => [row.engine, row.actual, row.verdict, row.diffFirstLine])).toEqual([
      ['legacy', 'pass', 'pass', null], ['graph', 'pass', 'pass', null],
    ]);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120_000);
