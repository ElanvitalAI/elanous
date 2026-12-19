import { expect, setSystemTime, test } from 'bun:test';
import { tmpdir } from 'node:os';
import { isInsideOpsRoot } from '../../../instance/test-write-guard.js';
import type { SimWorldScenarioContext } from '../types.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { scene, simWorldScenarios } from './GOAL-READINESS-RECOVERY-CHAIN-SLOW-PROOF.js';

test('supervisors/GOAL-READINESS-RECOVERY-CHAIN-SLOW-PROOF', async () => {
  const ctx = { universeRoot: isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir() } as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});

test('the first slot admits a worker when transition and probe share a millisecond', async () => {
  const ctx = { universeRoot: isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir() } as SimWorldScenarioContext;
  setSystemTime(new Date());
  try {
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { setSystemTime(); }
});

test('a second down → ready during SSH voids the probe even within the same millisecond', () => {
  const root = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'recovery-flap-'));
  setSystemTime(new Date());
  try {
    const result = scene(root, true);
    expect(result.calls.slice(0, 3)).toEqual(['ssh sim-returning', 'applied down', 'applied ready']);
    expect(result.first).toContain('sim-returning readiness=ready reaper=measured');
    expect(result.probeAt).toBe(new Date().toISOString());
    expect(result.currentAfterProbe).toBeUndefined();
    expect(result.calls).toContain('live admitted=false');
  } finally {
    setSystemTime();
    rmSync(root, { recursive: true, force: true });
  }
});
