import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-MAIN-RED-DDBB3752DF99-PROOF.js';

test('resource facts load-order repair passes and the stale test fails in an isolated checkout', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  const pack = readFileSync(resolve(root, 'src/ux-sim/worlds/packs/supervisors/GOAL-MAIN-RED-DDBB3752DF99-PROOF.yaml'), 'utf8');
  const row = JSON.parse(readFileSync(resolve(root, 'src/ux-sim/worlds/expect/supervisors/GOAL-MAIN-RED-DDBB3752DF99-PROOF.json'), 'utf8'));
  expect(pack).toContain('id: GOAL-MAIN-RED-DDBB3752DF99-PROOF');
  expect(row.entries['supervisors/GOAL-MAIN-RED-DDBB3752DF99-PROOF'].expect).toBe('green');
  const events: { kind: string; data: unknown }[] = [];
  const ctx = { recorder: { event: (kind: string, data: unknown) => events.push({ kind, data }) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toEqual([
    { kind: 'facts-load.proof', data: { greenStatus: 0, redStatus: 1 } },
    {
      kind: 'main-ratchet.proof',
      data: {
        mainRatchetStatus: 0,
        removedGetRepairStatus: 1,
        ratchetRedStatus: 1,
        requiredScenes: ['apps/desktop/scripts/boot-smoke.test.ts'],
      },
    },
  ]);
}, 120_000);
