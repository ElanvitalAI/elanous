import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePlan } from './goal.js';
import { simWorldScenarios } from '../ux-sim/sim-world/supervisors/GOAL-M5-COPILOT-ADVANCED-FLEET-PATTERNS-PROOF.js';
import type { SimWorldScenarioContext } from '../ux-sim/sim-world/types.js';

const parts = [
  { id: 'end', kind: 'data', brief: 'Publish evidence', checks: ['result'] },
  { id: 'a', kind: 'data', brief: 'Produce a' },
  { id: 'b', kind: 'data', brief: 'Produce b' },
];
test('fleet rejects malformed topology before any worker can run', () => {
  const parse = (fleet: unknown, rows = parts) => parsePlan(JSON.stringify({ parts: rows, fleet }));
  for (const fleet of [null, [], {}, { pattern: 'unknown' }, { pattern: 'competition', finalizer: 'missing' },
    { pattern: 'validator', finalizer: 'end' }]) expect(parse(fleet)).toHaveProperty('error');
  expect(parse({ pattern: 'competition', finalizer: 'end' }, [parts[0]!, parts[1]!])).toHaveProperty('error');
  expect(parse({ pattern: 'map-reduce', finalizer: 'end' }, parts.map((p) => ({ ...p, dependsOn: ['end'] })))).toHaveProperty('error');
  expect(parse({ pattern: 'competition', finalizer: 'end' }, parts.map((p) => ({ ...p, checks: [] })))).toHaveProperty('error');
  expect(parsePlan(JSON.stringify({ parts }))).toBeArray(); // ordinary plans retain their existing contract
});

const expectations = JSON.parse(readFileSync(new URL('../ux-sim/worlds/expect/supervisors/M5-COPILOT-ADVANCED-FLEET-PATTERNS.json', import.meta.url), 'utf8'));
for (const scene of simWorldScenarios) {
  test(scene.id, async () => {
    expect(expectations.entries[`supervisors/${scene.id}`].expect).toBe('green');
    const root = mkdtempSync(join(tmpdir(), 'copilot-fleet-test-'));
    try {
      const ctx = { universeRoot: root, recorder: { event: () => undefined } } as unknown as SimWorldScenarioContext;
      expect(await scene.run(ctx)).toEqual({ ok: true });
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 60_000);
}
