import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-8B6DD7AF16FB385E06D4-PROOF.js';

const id = 'GOAL-FU-MAIN-8B6DD7AF16FB385E06D4-PROOF';
test('recovery proof reproduces the original failure and runs the repaired named test', async () => {
  const repo = join(import.meta.dir, '../../../..');
  const pack = readFileSync(join(repo, `src/ux-sim/worlds/packs/supervisors/${id}.yaml`), 'utf8');
  const expected = JSON.parse(readFileSync(join(repo, `src/ux-sim/worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(pack).toContain(`id: ${id}`);
  expect(expected.entries[`supervisors/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-main-8b6dd7af-'));
  const events: string[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string) => events.push(name) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(['original-test-red', 'named-test-green']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
