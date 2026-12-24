import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-2B4EF7533B208D4A0BF4-PROOF.js';

const repo = join(import.meta.dir, '../../../..');
test('PWA recovery scene runs the test and retries and harvests a simulated PR', async () => {
  const pack = readFileSync(join(repo, 'src/ux-sim/worlds/packs/supervisors/GOAL-FU-MAIN-2B4EF7533B208D4A0BF4-PROOF.yaml'), 'utf8');
  const expected = JSON.parse(readFileSync(join(repo, 'src/ux-sim/worlds/expect/supervisors/GOAL-FU-MAIN-2B4EF7533B208D4A0BF4-PROOF.json'), 'utf8'));
  expect(pack).toContain('id: GOAL-FU-MAIN-2B4EF7533B208D4A0BF4-PROOF');
  expect(expected.entries['supervisors/GOAL-FU-MAIN-2B4EF7533B208D4A0BF4-PROOF'].expect).toBe('green');
  const root = mkdtempSync(join(tmpdir(), 'fu-main-2b4ef-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: root, recorder: { event: () => undefined } } as never)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});
