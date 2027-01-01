import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './OPEN-FINDINGS-CLOSED-REHEARSAL-MAC-SIGN-CHECK.js';
import { runMacSignCheckRehearsalProbe } from '../supervisors/rehearsal-mac-sign-check.js';

const id = 'OPEN-FINDINGS-CLOSED-REHEARSAL-MAC-SIGN-CHECK';
test('scene is registered green', () => {
  expect(simWorldScenes('release')?.has(id)).toBe(true);
  expect(sceneModule('release', id)).toBe(`src/ux-sim/sim-world/release/${id}.ts`);
  const doc = JSON.parse(readFileSync(resolve(import.meta.dir, `../../worlds/expect/release/${id}.json`), 'utf8'));
  expect(doc.entries[`release/${id}`].expect).toBe('green');
});
for (const seed of [1, 2]) test(`refusal reaches receipt, seed ${seed}`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'mac-refusal-scene-'));
  try {
    const ctx = { universeRoot, seed, recorder: { event: () => {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('successful signing runs in the session and reaches the rehearsal receipt', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'mac-success-scene-'));
  try {
    const result = await runMacSignCheckRehearsalProbe(universeRoot, true);
    expect(result.done).toBe(true);
    expect(result.hardStop).toBeNull();
    expect(result.ok).toBe(true);
    expect(result.macRow?.exit).toBe(0);
    expect(result.macRow?.status).toBe('done');
    expect(result.launchEvents).toContain('bootstrap');
    expect(result.launchEvents).toContain('bootout');
    expect(result.signingCommands).toContain('codesign');
    expect(result.unlocks).toBeGreaterThan(0);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
