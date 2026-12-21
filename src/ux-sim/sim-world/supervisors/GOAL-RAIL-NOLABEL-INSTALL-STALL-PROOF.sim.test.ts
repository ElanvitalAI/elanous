import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF dispatches labeled rails and refuses unlabeled emits', async () => {
  const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/goal-rail-nolabel-install-stall-proof.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(pack).toContain('id: GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF');
  expect(expectJson.entries?.['supervisors/GOAL-RAIL-NOLABEL-INSTALL-STALL-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'rail-nolabel-install-stall-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => undefined } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
