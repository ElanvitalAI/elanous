import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-85681F982E95BE815667-PROOF.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('GOAL-FU-MAIN-85681F982E95BE815667-PROOF verifies unique scene IDs in contract-proof-owner and FU-MAIN-85681F982E95BE815667 recovery harvest', async () => {
  const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/GOAL-FU-MAIN-85681F982E95BE815667-PROOF.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/GOAL-FU-MAIN-85681F982E95BE815667-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(pack).toContain('id: GOAL-FU-MAIN-85681F982E95BE815667-PROOF');
  expect(expectJson.entries?.['supervisors/GOAL-FU-MAIN-85681F982E95BE815667-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-main-85681f98-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => undefined } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 180_000);
