import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './HQ-STATE-HUB-V1.js';

const id = 'HQ-STATE-HUB-V1';
const ref = `supervisors/${id}`;

test('HQ-STATE-HUB-V1 resolves to registered module and green expectation', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/HQ-STATE-HUB-V1.ts');
  expect(read('src/ux-sim/worlds/expect/supervisors/HQ-STATE-HUB-V1.json').entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test(simWorldScenarios[0]!.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hq-state-hub-v1-'));
  try {
    const events: unknown[] = [];
    const ctx = {
      universeRoot,
      seed: 1,
      engine: 'legacy',
      recorder: { event: (_k: string, d: unknown) => events.push(d) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(5);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 60000);
