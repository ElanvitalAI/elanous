import { expect, test } from 'bun:test';
import { readFileSync, readdirSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule } from '../../../kit/requirement-judge/sim-evidence-scenes.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-MAIN-RED-C9B46D64BCD0-PROOF.js';

const id = 'GOAL-MAIN-RED-C9B46D64BCD0-PROOF';
const root = resolve(import.meta.dir, '../../../..');

test('PWA main-red proof is registered and checks current and removed-repair results', async () => {
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  const pack = readFileSync(join(root, `src/ux-sim/worlds/packs/supervisors/${id}.yaml`), 'utf8');
  const table = JSON.parse(readFileSync(join(root, `src/ux-sim/worlds/expect/supervisors/${id}.json`), 'utf8'));
  expect(pack).toContain(`id: ${id}`);
  expect(table.entries[`supervisors/${id}`].expect).toBe('green');

  const universeRoot = mkdtempSync(join(tmpdir(), 'main-red-c9-proof-test-'));
  try {
    const events: unknown[] = [];
    const context = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot, recorder: { event: (...args: unknown[]) => events.push(args) }, random: () => 0.5, device: () => { throw Error('unexpected device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
    expect(events).toEqual([['main-red-c9b46.proof', {
      current: '19 pass / 0 fail',
      removedRepair: '18 pass / 1 fail',
      failureName: 'app-only dependency installation > stages app dependencies for repository imports when no ancestor node_modules exists',
    }]]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);

test('PWA main-red proof can run twice without leaving scratch repositories', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'main-red-c9-proof-repeat-'));
  try {
    const events: unknown[] = [];
    const context = { world: 'supervisors', scenarioId: id, seed: 1, engine: 'graph', universeRoot, recorder: { event: (...args: unknown[]) => events.push(args) }, random: () => 0.5, device: () => { throw Error('unexpected device'); } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
    expect(await simWorldScenarios[0]!.run(context)).toEqual({ ok: true });
    expect(events).toHaveLength(2);
    expect(readdirSync(universeRoot)).toEqual([]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
