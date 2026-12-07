import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveSimKitPackRef } from '../../simkit/pack-ref.js';
import { simWorldScenarios } from './mission-workbench.js';

test('the mission workbench scene exercises the owner route and the shared approval store', async () => {
  expect(resolveSimKitPackRef('desktop/mission-workbench')?.scenes).toEqual(['DESKTOP-MISSION-WORKBENCH']);
  const universeRoot = mkdtempSync(join(tmpdir(), 'mission-workbench-'));
  const checks: unknown[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({
      universeRoot, recorder: { event: (_kind: string, data: unknown) => checks.push(data) },
    } as never);
    expect(result).toEqual({ ok: true });
    expect(checks).toEqual([{
      preflight: true, ownerOnly: true, progress: true, terminal: true, approval: true, completed: true, artifact: true,
    }]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
