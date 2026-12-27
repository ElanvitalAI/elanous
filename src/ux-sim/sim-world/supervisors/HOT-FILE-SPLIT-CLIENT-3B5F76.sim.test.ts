import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { createSimWorldRecorder } from '../recorder.js';
import { productReader } from '../product-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './HOT-FILE-SPLIT-CLIENT-3B5F76.js';
import { simWorldScenarios as mainTypesScenarios } from './goal-main-types-702a35e8f918-proof.js';

test('main types scenario returns a promise and reports the real result', async () => {
  const root = mkdtempSync(join(tmpdir(), 'main-types-promise-'));
  try {
    const recorder = createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: 'GOAL-MAIN-TYPES-702A35E8F918-PROOF', engine: 'legacy', seed: 1 });
    const context: SimWorldScenarioContext = {
      world: 'supervisors', scenarioId: 'GOAL-MAIN-TYPES-702A35E8F918-PROOF', seed: 1,
      engine: 'legacy', universeRoot: root, random: () => 0.5,
      device: () => { throw new Error('unused'); },
      readProduct: productReader(resolve(import.meta.dir, '../../../..'), recorder, new Set()), recorder,
    };
    const result = mainTypesScenarios[0]!.run(context);
    expect(result).toBeInstanceOf(Promise);
    expect(await result).toEqual({ ok: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);

const id = 'HOT-FILE-SPLIT-CLIENT-3B5F76';
const ref = `supervisors/${id}`;

test('HOT-FILE-SPLIT-CLIENT-3B5F76 proof resolves to registered module and green expectation', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  expect(read(`src/ux-sim/worlds/expect/supervisors/${id}.json`).entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test('HOT-FILE-SPLIT-CLIENT-3B5F76 scene is green on 5 seeds', async () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const root = mkdtempSync(join(tmpdir(), 'hot-file-split-client-'));
    try {
      const events: string[] = [];
      const recorder = { ...createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: id, engine: 'legacy', seed }), event(name: string) { events.push(name); } };
      const out = await simWorldScenarios[0]!.run({
        world: 'supervisors',
        scenarioId: id,
        seed,
        engine: 'legacy',
        universeRoot: root,
        random: () => 0.5,
        device: () => { throw new Error('unused'); },
        readProduct: productReader(join(import.meta.dir, '../../../..'), recorder, new Set()),
        recorder,
      });
      expect(out).toEqual({ ok: true });
      expect(events).toContain('hot-file-split.client');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 60_000);
