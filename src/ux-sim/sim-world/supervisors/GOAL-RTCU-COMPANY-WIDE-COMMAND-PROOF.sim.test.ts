import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './GOAL-RTCU-COMPANY-WIDE-COMMAND-PROOF.js';

for (const scene of simWorldScenarios) test(scene.id, async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'company-command-'));
  const events: string[] = [];
  const recorder = { event(name: string) { events.push(name); } } as unknown as SimWorldScenarioContext['recorder'];
  try {
    expect(await scene.run({ world: 'supervisors', scenarioId: scene.id, engine: 'legacy', seed: 1,
      universeRoot, random: () => 0, device: () => { throw Error('No native device needed'); }, recorder,
    })).toEqual({ ok: true });
    expect(events).toEqual(['supervisors.company-command']);
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});
