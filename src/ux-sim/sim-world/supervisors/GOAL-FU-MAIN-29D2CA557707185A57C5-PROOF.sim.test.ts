import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './GOAL-FU-MAIN-29D2CA557707185A57C5-PROOF.js';

const scene = 'GOAL-FU-MAIN-29D2CA557707185A57C5-PROOF';
const root = join(import.meta.dir, '../../../..');

test('recovery proof runs the named tests and simulates retry and PR harvest', async () => {
  const pack = readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${scene}.yaml`), 'utf8');
  const expected = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${scene}.json`), 'utf8'));
  expect(pack).toContain(`id: ${scene}`);
  expect(expected.entries[`supervisors/${scene}`].expect).toBe('green');
  expect(simWorldScenarios.map(item => item.id)).toEqual([scene]);
  const universeRoot = mkdtempSync(join(tmpdir(), 'fu-29d-proof-'));
  const events: Array<{ kind: string; data: unknown }> = [];
  try {
    const outcome = await simWorldScenarios[0]!.run({ universeRoot, recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as never);
    expect(outcome).toEqual({ ok: true });
    expect(events.map(event => event.kind)).toEqual(['recovery.tests', 'recovery.conductor']);
    expect(events[1]?.data).toMatchObject({ simulated: true, checks: { first: true, failed: true, pinned: true, harvested: true } });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 200_000);
