import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-LAND-REPAIR-51593-PROOF.js';

const id = 'GOAL-LAND-REPAIR-51593-PROOF';

test('the registered proof exercises both Windows runner behaviors and same-head landing', async () => {
  expect(simWorldScenes('supervisors')?.has(id)).toBe(true);
  expect(sceneModule('supervisors', id)).toBe(`src/ux-sim/sim-world/supervisors/${id}.ts`);
  const doc = JSON.parse(readFileSync(resolve(import.meta.dir, '../../worlds/expect/supervisors', id + '.json'), 'utf8'));
  expect(doc.entries['supervisors/' + id].expect).toBe('green');
  const universeRoot = mkdtempSync(join(tmpdir(), 'land-repair-51593-'));
  const events: string[] = [];
  try {
    const ctx = { universeRoot, seed: 1, recorder: { event: (name: string) => events.push(name) } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toContain('win-standing-executor');
    expect(events).toContain('win-hostless-during-backoff');
    expect(events).toContain('land.repair.51593');
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
}, 120_000);
