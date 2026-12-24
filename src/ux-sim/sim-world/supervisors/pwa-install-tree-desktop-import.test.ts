import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('installed PWA scene reports an unpack failure through the world runner', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pwa-install-proof-'));
  const oldPath = process.env.PATH;
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'tar'), '#!/bin/sh\necho synthetic-unpack-failure >&2\nexit 17\n', { mode: 0o755 });
  process.env.PATH = `${bin}:${oldPath ?? ''}`;
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const out = await runSimWorldPackInProcess({
      world: 'supervisors', packRoot, only: 'PWA-INSTALL-TREE-DESKTOP-IMPORT',
      seed: 1, engine: 'legacy', expectFile: join(packRoot, 'expect/supervisors/pwa-install-tree-desktop-import.json'),
      expectBaseFile: null, runDir: join(root, 'run'),
    });
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]!.actual).toBe('fail');
    expect(out.rows[0]!.verdict).toBe('regression');
    expect(out.rows[0]!.diffFirstLine).toContain('unpack failed (17):');
    expect(out.rows[0]!.diffFirstLine).toContain('synthetic-unpack-failure');
  } finally {
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
