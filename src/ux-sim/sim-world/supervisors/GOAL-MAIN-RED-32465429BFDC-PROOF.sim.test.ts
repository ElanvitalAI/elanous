import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-MAIN-RED-32465429BFDC-PROOF.js';

test('case-twin recovery proof is registered and checks both real indexes', async () => {
  const id = 'GOAL-MAIN-RED-32465429BFDC-PROOF';
  const root = resolve(import.meta.dir, '../../../..');
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  const table = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'case-twin-proof-'));
  try {
    const events: unknown[] = [];
    const ctx = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot, recorder: { event: (...args: unknown[]) => events.push(args) }, random: () => 0.5, device: () => { throw Error('unexpected device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);

test('case-twin proof can run twice without leaving scratch repositories', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'case-twin-repeat-'));
  try {
    const events: unknown[] = [];
    const ctx = { world: 'supervisors', scenarioId: 'GOAL-MAIN-RED-32465429BFDC-PROOF', seed: 1, engine: 'graph', universeRoot, recorder: { event: (...args: unknown[]) => events.push(args) }, random: () => 0.5, device: () => { throw Error('unexpected device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(2);
    expect(readdirSync(universeRoot)).toEqual([]);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
