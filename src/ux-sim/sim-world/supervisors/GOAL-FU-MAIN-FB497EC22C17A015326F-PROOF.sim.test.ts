import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-FB497EC22C17A015326F-PROOF.js';

const REPO_ROOT = join(import.meta.dir, '../../../..');

test('GOAL-FU-MAIN-FB497EC22C17A015326F-PROOF forwards codexHomePorts, re-places after abort, and harvests with PR open', async () => {
  const pack = readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/packs/supervisors/GOAL-FU-MAIN-FB497EC22C17A015326F-PROOF.yaml'), 'utf8');
  const expectJson = JSON.parse(readFileSync(join(REPO_ROOT, 'src/ux-sim/worlds/expect/supervisors/goal-fu-main-fb497ec22c17a015326f-proof.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(pack).toContain('id: GOAL-FU-MAIN-FB497EC22C17A015326F-PROOF');
  expect(expectJson.entries?.['supervisors/GOAL-FU-MAIN-FB497EC22C17A015326F-PROOF']?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-main-fb497ec2-'));
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: () => undefined } } as never);
    if (!outcome.ok) console.log((outcome as { diff?: string }).diff);
    expect(outcome).toEqual({ ok: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
