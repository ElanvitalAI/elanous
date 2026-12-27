import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-51215-PROOF.js';

const id = 'GOAL-LAND-REPAIR-51215-PROOF';
const ref = `supervisors/${id}`;

test(`${id} is registered with a green expectation`, () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  expect(read(`src/ux-sim/worlds/expect/supervisors/${id}.json`).entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test(`${id} proves loading, refusal, conflict, and same-head landing`, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'goal-land-repair-51215-'));
  try {
    const events: unknown[] = [];
    const ctx = {
      world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot,
      random: () => 0.5, device: () => { throw new Error('unused'); },
      recorder: { event: (_kind: string, data: unknown) => events.push(data) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60_000);
