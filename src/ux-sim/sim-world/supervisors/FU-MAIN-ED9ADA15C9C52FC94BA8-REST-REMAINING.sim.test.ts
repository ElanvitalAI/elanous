import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorlds } from '../kernel.js';

test('no-rows recovery scene passes through the world pack on both engines', async () => {
  const stateRoot = mkdtempSync(join(tmpdir(), 'judge-recovery-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const id = 'FU-MAIN-ED9ADA15C9C52FC94BA8-REST-REMAINING';
    const result = await runSimWorlds({ worldId: 'supervisors', seed: 1, engine: 'both', only: id,
      expectBaseFile: null, runId: id, stateRoot, packRoot,
      expectFile: join(packRoot, 'expect/supervisors', `${id}.json`), isolate: 'inline' });
    expect(result.scenarios.map(s => [s.engine, s.actual, s.verdict])).toEqual([
      ['legacy', 'pass', 'pass'], ['graph', 'pass', 'pass'],
    ]);
  } finally { rmSync(stateRoot, { recursive: true, force: true }); }
}, 120_000);
