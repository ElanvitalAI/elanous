import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-9E52A5954C30026D5A31-PROOF.js';

const id = 'GOAL-FU-MAIN-9E52A5954C30026D5A31-PROOF';
test('named recovery tests run and conductor handles a retry and synthetic open PR', async () => {
  const repo = join(import.meta.dir, '../../../..');
  expect(readFileSync(join(repo, `src/ux-sim/worlds/packs/supervisors/${id}.yaml`), 'utf8')).toContain(`id: ${id}`);
  const expected = JSON.parse(readFileSync(join(repo, `src/ux-sim/worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(expected.entries[`supervisors/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-main-9e52-'));
  const events: string[] = [];
  try {
    const result = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (name: string) => events.push(name) } } as never);
    expect(result).toEqual({ ok: true });
    expect(events).toEqual(['recovery.named-test-green', 'recovery.named-test-green', 'recovery.simulated-replacement-and-pr']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 180_000);
