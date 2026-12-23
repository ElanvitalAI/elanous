import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './HOT-FILE-SPLIT-CLIENT-3B5F76.js';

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
      const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
      const out = await simWorldScenarios[0]!.run({
        world: 'supervisors',
        scenarioId: id,
        seed,
        engine: 'legacy',
        universeRoot: root,
        random: () => 0.5,
        device: () => { throw new Error('unused'); },
        recorder,
      });
      expect(out).toEqual({ ok: true });
      expect(events).toContain('hot-file-split.client');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 60_000);
