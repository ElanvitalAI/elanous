import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './ROOM-HOLD-BEFORE-THE-LIST.js';

const id = 'ROOM-HOLD-BEFORE-THE-LIST';
const ref = `supervisors/${id}`;

test('ROOM-HOLD-BEFORE-THE-LIST proof resolves to registered module and green expectation', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/ROOM-HOLD-BEFORE-THE-LIST.ts');
  expect(read('src/ux-sim/worlds/expect/supervisors/ROOM-HOLD-BEFORE-THE-LIST.json').entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test(simWorldScenarios[0]!.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'room-hold-'));
  try {
    const events: string[] = [];
    const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
    const res = await simWorldScenarios[0]!.run({
      world: 'supervisors',
      scenarioId: id,
      engine: 'legacy',
      seed: 1,
      universeRoot,
      random: () => 0,
      device: () => { throw new Error('no device'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder,
    });
    expect(res).toEqual({ ok: true });
    expect(events).toContain('room.cut');
    expect(events).toContain('room.kept-time');
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
