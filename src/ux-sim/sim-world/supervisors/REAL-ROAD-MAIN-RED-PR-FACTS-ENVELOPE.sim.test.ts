import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './REAL-ROAD-MAIN-RED-PR-FACTS-ENVELOPE.js';

const id = 'REAL-ROAD-MAIN-RED-PR-FACTS-ENVELOPE';
test('real-road scene is registered and green', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  expect(JSON.parse(readFileSync(`src/ux-sim/worlds/expect/supervisors/${id}.json`, 'utf8')).entries[`supervisors/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'pr-facts-road-'));
  try {
    const events: unknown[] = [];
    const ctx = { universeRoot, seed: 1, recorder: { event: (_: string, data: unknown) => events.push(data) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 60_000);
