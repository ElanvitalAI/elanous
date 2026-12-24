import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sceneModule, simWorldScenes } from '../../../kit/requirement-judge/sim-evidence.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios as quotaScenarios } from './GOAL-RELAY-QUOTA-REPLY-FALLBACK-PROOF.js';
import { simWorldScenarios as poolSeatsScenarios } from './RELAY-POOL-SEATS.js';
import { simWorldScenarios as restartWaitScenarios } from './RELAY-RESTART-WAIT.js';

const SCENES = [
  { id: 'RELAY-RESTART-WAIT', module: 'src/ux-sim/sim-world/supervisors/RELAY-RESTART-WAIT.ts', scenarios: restartWaitScenarios },
  { id: 'GOAL-RELAY-QUOTA-REPLY-FALLBACK-PROOF', module: 'src/ux-sim/sim-world/supervisors/GOAL-RELAY-QUOTA-REPLY-FALLBACK-PROOF.ts', scenarios: quotaScenarios },
  { id: 'RELAY-POOL-SEATS', module: 'src/ux-sim/sim-world/supervisors/RELAY-POOL-SEATS.ts', scenarios: poolSeatsScenarios },
] as const;

test('all three relay proof scenes resolve in supervisors world and expect green', () => {
  const registered = simWorldScenes('supervisors');
  for (const entry of SCENES) {
    const ref = `supervisors/${entry.id}`;
    expect(registered?.has(entry.id)).toBe(true);
    expect(sceneModule('supervisors', entry.id)).toBe(entry.module);
    const expectJson = JSON.parse(readFileSync(resolve(import.meta.dir, `../../worlds/expect/supervisors/${entry.id}.json`), 'utf8'));
    expect(expectJson.entries[ref]?.expect).toBe('green');
    expect(entry.scenarios[0]!.id).toBe(entry.id);
  }
});

for (const entry of SCENES) {
  test(entry.scenarios[0]!.title, async () => {
    const universeRoot = mkdtempSync(join(tmpdir(), `sim-${entry.id.toLowerCase()}-`));
    try {
      const events: unknown[] = [];
      const ctx = { universeRoot, seed: 1, recorder: { event: (_k: string, d: unknown) => events.push(d) } } as unknown as SimWorldScenarioContext;
      expect(await entry.scenarios[0]!.run(ctx)).toEqual({ ok: true });
      expect(events.length).toBeGreaterThan(0);
    } finally {
      rmSync(universeRoot, { recursive: true, force: true });
    }
  }, 180_000);
}
