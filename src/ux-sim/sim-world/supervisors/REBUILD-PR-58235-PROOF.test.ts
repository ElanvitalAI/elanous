import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REBUILD-PR-58235-PROOF.js';

test('registered proof exercises light checks and their recovery boundaries', async () => {
  expect(simWorldScenes('supervisors')?.has('REBUILD-PR-58235-PROOF')).toBe(true);
  expect(sceneModule('supervisors', 'REBUILD-PR-58235-PROOF')).toBe('src/ux-sim/sim-world/supervisors/REBUILD-PR-58235-PROOF.ts');
  const universeRoot = mkdtempSync(join(tmpdir(), 'rebuild-58235-'));
  const events = new Map<string, unknown>();
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event(name: string, value: unknown) { events.set(name, value); } } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events.get('quality.light-checks')).toMatchObject({ sequential: true, sequentialScans: 1, concurrent: true, concurrentScans: 1, recovered: true, corrupt: true });
    expect(events.get('quality.main-cache')).toEqual({ reused: true, counts: true, rejected: true });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
