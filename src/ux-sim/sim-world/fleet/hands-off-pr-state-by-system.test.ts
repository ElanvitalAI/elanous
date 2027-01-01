import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { simWorldScenarios } from './hands-off-pr-state-by-system.js';
import type { SimWorldScenarioContext } from '../types.js';

test('the cell scene runs both registered fleet PR state proof scenes', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'hands-off-pr-state-'));
  try {
    const scenario = simWorldScenarios[0];
    expect(scenario).toBeDefined();
    if (!scenario) return;
    const events: string[] = [];
    const context = {
      world: 'fleet',
      scenarioId: scenario.id,
      seed: 1,
      engine: 'legacy',
      universeRoot,
      readProduct: (relativePath: string) => readFileSync(join(resolve(import.meta.dir, '../../../..'), relativePath), 'utf8'),
      random: () => 0.5,
      recorder: { event: (name: string) => { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'],
      device: () => { throw new Error('no devices expected'); },
    } satisfies SimWorldScenarioContext;
    expect(await scenario.run(context)).toEqual({ ok: true });
    expect(events).toContain('fleet.pr-open-ready');
  } finally {
    rmSync(universeRoot, { recursive: true, force: true });
  }
}, 120_000);
