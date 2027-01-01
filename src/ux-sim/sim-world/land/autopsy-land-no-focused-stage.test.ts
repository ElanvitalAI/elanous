// Focused proof for AUTOPSY-LAND-NO-FOCUSED-STAGE. The scene runs the real light-pregate script and decide()
// on a synthetic code diff (no sibling test), a covered sibling, and a doc diff — three seeds, isolated universe.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './autopsy-land-no-focused-stage.js';
import type { SimWorldScenarioContext } from '../types.js';

test('three seeds: code without a focused test is RED no-focused-stage; a sibling test and a doc diff are not', async () => {
  const root = mkdtempSync(join(tmpdir(), 'no-focused-stage-'));
  try {
    const pack = readFileSync(join(import.meta.dir, '../../worlds/packs/land/autopsy-land-no-focused-stage.yaml'), 'utf8');
    const expectRow = JSON.parse(readFileSync(join(import.meta.dir, '../../worlds/expect/land/autopsy-land-no-focused-stage.json'), 'utf8')) as { entries: Record<string, { expect: string }> };
    expect(pack).toContain('id: AUTOPSY-LAND-NO-FOCUSED-STAGE');
    expect(expectRow.entries['land/AUTOPSY-LAND-NO-FOCUSED-STAGE']?.expect).toBe('green');
    expect(simWorldScenarios.map((s) => s.id)).toEqual(['AUTOPSY-LAND-NO-FOCUSED-STAGE', 'SCENE-PR-FINDS-ITS-PACK', 'EMPTY-TEST-IS-NO-TEST']);
    for (const seed of [1, 2, 3]) {
      const events: string[] = [];
      const universeRoot = join(root, `seed-${seed}`);
      const ctx = { universeRoot, seed, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
      const result = await simWorldScenarios[0]!.run(ctx);
      expect(result, JSON.stringify(result)).toEqual({ ok: true });
      expect(events).toEqual(['land.no-focused-stage']);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 120000);

test('a PR of scenes finds the pack that names its file', async () => { expect(await simWorldScenarios[1]!.run({} as SimWorldScenarioContext)).toEqual({ ok: true }); }, 120000);

test('an empty test file is no test of a change', async () => { const universeRoot = mkdtempSync(join(tmpdir(), 'empty-test-')); try { expect(await simWorldScenarios[2]!.run({ universeRoot } as SimWorldScenarioContext)).toEqual({ ok: true }); } finally { rmSync(universeRoot, { recursive: true, force: true }); } }, 120000);
