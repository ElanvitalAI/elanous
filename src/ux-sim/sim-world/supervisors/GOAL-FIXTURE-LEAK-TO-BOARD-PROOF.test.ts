import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getElanousConfigDirOverride, getElanousConfigDirOverrideSource, resetElanousConfigDir, setElanousConfigDir } from '../../../elanous-config-dir.js';
import { isInsideOpsRoot, setOpsRootsForTesting, TestOpsWriteRefusedError } from '../../../instance/test-write-guard.js';
import { createSimWorldRecorder } from '../recorder.js';
import { attemptWrite, simWorldScenarios } from './GOAL-FIXTURE-LEAK-TO-BOARD-PROOF.js';

test('bun test refuses a real checklist add at the operational root', () => {
  const ops = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'fixture-ops-'));
  const previous = getElanousConfigDirOverride();
  const source = getElanousConfigDirOverrideSource();
  try {
    setOpsRootsForTesting([ops]);
    setElanousConfigDir(ops);
    expect(attemptWrite).toThrow(TestOpsWriteRefusedError);
  } finally {
    setOpsRootsForTesting(null);
    if (previous) setElanousConfigDir(previous, source);
    else resetElanousConfigDir();
    rmSync(ops, { recursive: true, force: true });
  }
});

test('SimKit refuses live writes across restart and work next skips owned and unowned fixtures once each', async () => {
  const universeRoot = mkdtempSync(join(isInsideOpsRoot(tmpdir()) ? '/tmp' : tmpdir(), 'fixture-pull-'));
  try {
    const scene = simWorldScenarios[0]!;
    const options = { world: 'supervisors', seed: 1, engine: 'legacy' } as const;
    expect(await scene.run({ ...options, universeRoot, scenarioId: scene.id, random: () => 0.5,
      recorder: createSimWorldRecorder({ ...options, dir: universeRoot, scenario: scene.id }),
      device: () => { throw new Error('No device required'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
    })).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 35000);
