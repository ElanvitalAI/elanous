import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './MAIN-RED-PR-FACTS-ENVELOPE.js';

const id = 'MAIN-RED-PR-FACTS-ENVELOPE';
const ref = `supervisors/${id}`;

test('MAIN-RED-PR-FACTS-ENVELOPE is registered in supervisors world pack and expect file', () => {
  const read = (path: string) => parse(readFileSync(resolve(import.meta.dir, '../../../..', path), 'utf8'));
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe('src/ux-sim/sim-world/supervisors/MAIN-RED-PR-FACTS-ENVELOPE.ts');
  expect(read('src/ux-sim/worlds/expect/supervisors/MAIN-RED-PR-FACTS-ENVELOPE.json').entries[ref]?.expect).toBe('green');
  expect(simWorldScenarios[0]!.id).toBe(id);
});

test(simWorldScenarios[0]!.title, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'main-red-pr-facts-envelope-'));
  try {
    const events: string[] = [];
    const ctx = {
      universeRoot,
      seed: 1,
      recorder: { event: (kind: string) => events.push(kind) },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toEqual([
      'pr-facts.envelope.verify',
      'pr-facts.envelope.test',
      'pr-facts.port.e1',
    ]);
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
});
