import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './goal-office-kpi-fed-proof.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'office-kpi-'));
  const events: string[] = [];
  try {
    expect(await scene.run({ world: 'desktop', scenarioId: scene.id, engine: 'legacy', seed: 1,
      universeRoot, random: () => 0, device: () => { throw Error('No native device needed'); },
      readProduct: () => { throw new Error('Unexpected product read'); },
      recorder: { event: (name: string) => events.push(name) } as unknown as SimWorldScenarioContext['recorder'],
    })).toEqual({ ok: true });
    expect(events).toEqual(['desktop.office-kpi']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
