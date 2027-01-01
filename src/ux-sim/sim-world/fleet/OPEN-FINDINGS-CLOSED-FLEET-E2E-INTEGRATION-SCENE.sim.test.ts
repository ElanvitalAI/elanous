import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './OPEN-FINDINGS-CLOSED-FLEET-E2E-INTEGRATION-SCENE.js';

test('fleet/OPEN-FINDINGS-CLOSED-FLEET-E2E-INTEGRATION-SCENE passes with two seeds and is registered green', async () => {
  const root = resolve(import.meta.dir, '../../../..');
  expect(readFileSync(join(root, 'src/ux-sim/worlds/packs/fleet/OPEN-FINDINGS-CLOSED-FLEET-E2E-INTEGRATION-SCENE.yaml'), 'utf8')).toContain('id: OPEN-FINDINGS-CLOSED-FLEET-E2E-INTEGRATION-SCENE');
  const doc = JSON.parse(readFileSync(join(root, 'src/ux-sim/worlds/expect/fleet/OPEN-FINDINGS-CLOSED-FLEET-E2E-INTEGRATION-SCENE.json'), 'utf8')) as { entries?: Record<string, { expect?: string }> };
  expect(doc.entries?.['fleet/OPEN-FINDINGS-CLOSED-FLEET-E2E-INTEGRATION-SCENE']?.expect).toBe('green');

  for (const seed of [1, 2]) {
    const universeRoot = mkdtempSync(join(tmpdir(), `sim-open-findings-${seed}-`));
    try {
      const ctx = {
        world: 'fleet',
        scenarioId: 'OPEN-FINDINGS-CLOSED-FLEET-E2E-INTEGRATION-SCENE',
        seed,
        engine: 'fleet',
        universeRoot,
        recorder: { event: () => {} },
        random: () => 0.5,
        device: () => { throw new Error('no device'); },
      } as unknown as SimWorldScenarioContext;
      expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }
}, 120_000);

test('deferred launch records attribution for each refusal and acceptance', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'sim-open-findings-observations-'));
  const events: Array<{ name: string; data: any }> = [];
  try {
    const ctx = {
      world: 'fleet',
      scenarioId: 'OPEN-FINDINGS-CLOSED-FLEET-E2E-INTEGRATION-SCENE',
      seed: 3,
      engine: 'fleet',
      universeRoot,
      recorder: { event: (name: string, data: unknown) => events.push({ name, data }) },
      random: () => 0.5,
      device: () => { throw new Error('no device'); },
    } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
    expect(events).toHaveLength(1);
    expect(events[0]!.name).toBe('open-findings-55268');
    expect(events[0]!.data['refused-not-started']).toEqual({ calls: 1, outcome: 'refused', status: 'verified', batch: null, host: null, stage: 'verify', reason: 'tsc-crash', owner: 'worker-a' });
    expect(events[0]!.data.accepted).toMatchObject({ calls: 1, outcome: 'placed', status: 'placed', host: 'worker-a', stage: null, reason: null, owner: null });
    expect(events[0]!.data['refused-started']).toMatchObject({ calls: 1, outcome: 'refused', status: 'verified', stage: null, reason: null, owner: null });
    expect(events[0]!.data['refused-no-prior']).toMatchObject({ calls: 1, outcome: 'refused', status: 'verified', stage: null, reason: null, owner: null });
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
