import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './rehearsal-mac-sign-check.js';

const id = 'REHEARSAL-MAC-SIGN-CHECK';
const ref = `supervisors/${id}`;

test('REHEARSAL-MAC-SIGN-CHECK proof resolves to registered module and green expectation', () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/rehearsal-mac-sign-check.ts');
  const expectDoc = JSON.parse(
    readFileSync(resolve(import.meta.dir, '../../worlds/expect/supervisors/rehearsal-mac-sign-check.json'), 'utf8'),
  );
  expect(expectDoc.entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test(simWorldScenarios[0]!.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'rehearsal-mac-sign-sim-'));
  try {
    const events: unknown[] = [];
    const ctx = {
      universeRoot,
      seed: 1,
      recorder: { event: (_k: string, d: unknown) => events.push(d) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
