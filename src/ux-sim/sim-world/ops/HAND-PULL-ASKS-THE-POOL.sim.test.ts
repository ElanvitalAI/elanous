import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { expect, test } from 'bun:test';
import { isInsideOpsRoot, setOpsRootsForTesting } from '../../../instance/test-write-guard.js';
import { simWorldScenarios } from './HAND-PULL-ASKS-THE-POOL.js';

test('HAND-PULL-ASKS-THE-POOL · real work next', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hand-pull-pool-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('HAND-PULL-ASKS-THE-POOL · operational universe falls back to an isolated root', async () => {
  const base = isInsideOpsRoot(tmpdir()) ? join(sep, 'tmp') : tmpdir();
  const universeRoot = mkdtempSync(join(base, 'hand-pull-ops-like-'));
  const priorTmp = process.env.TMPDIR;
  setOpsRootsForTesting([universeRoot]);
  try {
    process.env.TMPDIR = universeRoot;
    expect(isInsideOpsRoot(universeRoot)).toBe(true);
    expect(await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => {} } } as never)).toEqual({ ok: true });
    expect(readdirSync(universeRoot)).toEqual([]);
  } finally {
    if (priorTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = priorTmp;
    setOpsRootsForTesting(null);
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
