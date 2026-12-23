import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-624814BF296047E50629-PROOF.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('GOAL-FU-MAIN-624814BF296047E50629-PROOF verifies unresolved recovery failure guard and FU-MAIN-624814BF296047E50629 recovery harvest', async () => {
  const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/GOAL-FU-MAIN-624814BF296047E50629-PROOF.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/GOAL-FU-MAIN-624814BF296047E50629-PROOF.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(pack).toContain('id: GOAL-FU-MAIN-624814BF296047E50629-PROOF');
  expect(expectJson.entries?.['supervisors/GOAL-FU-MAIN-624814BF296047E50629-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-main-624814bf-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => undefined } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
