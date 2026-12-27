import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import { createSimWorldRecorder } from '../recorder.js';
import { productReader } from '../product-files.js';
import { simWorldScenarios } from './GOAL-FAIL-STRUCT-7D43B2BBC5B81B8B8A60-1345-PROOF.js';

const id = 'GOAL-FAIL-STRUCT-7D43B2BBC5B81B8B8A60-1345-PROOF';
const ref = `supervisors/${id}`;

test('GOAL-FAIL-STRUCT-7D43B2BBC5B81B8B8A60-1345-PROOF resolves to registered module and green expectation', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  expect(read(`src/ux-sim/worlds/expect/supervisors/${id}.json`).entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test('GOAL-FAIL-STRUCT-7D43B2BBC5B81B8B8A60-1345-PROOF scene is green on 5 seeds', async () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const root = mkdtempSync(join(tmpdir(), 'goal-fail-struct-1345-'));
    try {
      const events: Array<{ name: string; data: unknown }> = [];
      const recorder = {
        ...createSimWorldRecorder({ dir: root, world: 'supervisors', scenario: id, engine: 'legacy', seed }),
        event(name: string, data: unknown) {
          events.push({ name, data });
        },
      };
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
      const frozen = events.find(e => e.name === 'transport-frozen')?.data as {
        checks?: Record<string, boolean>;
        healMail?: number;
      } | undefined;
      expect(frozen?.checks?.oneRow).toBe(true);
      expect(frozen?.checks?.countOne).toBe(true);
      expect(frozen?.checks?.unknownPinned).toBe(true);
      expect(frozen?.checks?.routedOnce).toBe(true);
      expect(frozen?.checks?.mailedOnce).toBe(true);
      expect(frozen?.checks?.e1Red).toBe(true);
      expect(frozen?.healMail).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
}, 60_000);
