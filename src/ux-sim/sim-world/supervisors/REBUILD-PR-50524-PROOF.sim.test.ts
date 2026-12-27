import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REBUILD-PR-50524-PROOF.js';

test('relay account proof is registered and exercises the audit boundaries', async () => {
  const id = 'REBUILD-PR-50524-PROOF';
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  const expected = JSON.parse(readFileSync(resolve(import.meta.dir, `../../worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(expected.entries[`supervisors/${id}`].expect).toBe('green');
  const events: unknown[] = [];
  const ctx = { seed: 1, recorder: { event: (_name: string, detail: unknown) => events.push(detail) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events.length).toBe(1);
});
