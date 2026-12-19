import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LLM-USAGE-PARTICIPATION-CURVE-PROOF.js';

test('supervisors participation proof is registered and detects the disabled step', async () => {
  const scene = simWorldScenarios[0]!;
  const shard = (dir: string, ext: string) => readFileSync(join(import.meta.dir, '../../worlds', dir, 'supervisors', scene.id + ext), 'utf8');
  expect(parse(shard('packs', '.yaml')).scenarios).toEqual([{ id: scene.id, module: `src/ux-sim/sim-world/supervisors/${scene.id}.ts` }]);
  expect(JSON.parse(shard('expect', '.json')).entries['supervisors/' + scene.id].expect).toBe('green');
  const events: unknown[] = [];
  const ctx = { world: 'supervisors', scenarioId: scene.id, seed: 1,
    recorder: { event: (_kind: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
  expect(await scene.run(ctx)).toEqual({ ok: true });
  expect(events).toContainEqual(expect.objectContaining({ control: 'RED-as-expected', step: 1 }));
});
