import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runSimWorldPackInProcess } from '../kernel.js';

test('HQ backup edge scene executes the real chain in both engines', async () => {
  const runDir = mkdtempSync(join(tmpdir(), 'hq-edge-sim-'));
  try {
    const packRoot = resolve(import.meta.dir, '../../worlds');
    const result = await runSimWorldPackInProcess({ world: 'ops', packRoot, only: 'HQ-BACKUP-CHAIN-EDGE-HARDEN', seed: 1, engine: 'both', expectFile: join(packRoot, 'expect/ops/hq-backup-chain-edge-harden.json'), expectBaseFile: null, runDir });
    expect(result.rows.map(r => `${r.engine}:${r.actual}:${r.verdict}`)).toEqual(['legacy:pass:pass', 'graph:pass:pass']);
  } finally { rmSync(runDir, { recursive: true, force: true }); }
}, 120000);
