import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import { runSimWorldPackInProcess } from '../kernel.js';

function isolatedRunDir(): string {
  const base = isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir();
  return mkdtempSync(join(base, 'sim-work-next-peek-'));
}

test('WORK-NEXT-PEEK-WRITES · legacy & graph · pack and expect drive real walk without ledger writes on peek', async () => {
  const root = resolve(import.meta.dir, '../../worlds');
  const expectFile = join(root, 'expect/supervisors/work-next-peek-writes.json');
  const packFile = join(root, 'packs/supervisors/work-next-peek-writes.yaml');
  expect(readFileSync(packFile, 'utf8')).toContain('id: WORK-NEXT-PEEK-WRITES');
  expect(JSON.parse(readFileSync(expectFile, 'utf8')).entries?.['supervisors/WORK-NEXT-PEEK-WRITES']?.expect).toBe('green');
  const runDir = isolatedRunDir();
  try {
    const out = await runSimWorldPackInProcess({
      world: 'supervisors',
      packRoot: root,
      only: 'WORK-NEXT-PEEK-WRITES',
      seed: 1,
      engine: 'both',
      expectFile,
      expectBaseFile: null,
      runDir,
    });
    expect(out.rows.filter((r) => r.actual !== 'pass').map((r) => [r.engine, r.diffFirstLine])).toEqual([]);
    expect(out.rows.map((r) => r.engine)).toEqual(['legacy', 'graph']);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
