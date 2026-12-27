import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './MAIN-STATUS-SEES-THE-WEB-BUILD.js';

const ID = 'MAIN-STATUS-SEES-THE-WEB-BUILD', SEED = 1, RANDOM = 0.5; // not-policy: deterministic scene inputs
const TEST_TIMEOUT = 120_000; // not-policy: allow the scene's local git and goal writes

test('the shared type import and broken main are visible to the supervisor', async () => {
  const project = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(project, `src/ux-sim/worlds/packs/supervisors/${ID}.yaml`), 'utf8')).toContain(`id: ${ID}`);
  const expected = JSON.parse(readFileSync(join(project, `src/ux-sim/worlds/expect/supervisors/${ID}.json`), 'utf8')) as { entries: Record<string, { expect: string }> };
  expect(expected.entries[`supervisors/${ID}`]?.expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'main-web-scene-'));
  try {
    const ctx = { world: 'supervisors', scenarioId: ID, seed: SEED, engine: 'graph', universeRoot,
      recorder: { event: () => {} }, random: () => RANDOM, device: () => { throw Error('no device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, TEST_TIMEOUT);
