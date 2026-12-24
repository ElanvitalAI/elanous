import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios, testPassed } from './GOAL-FU-MAIN-3239AF1A677BE2C8D6B6-PROOF.js';
import { loadSimWorldPack } from '../pack-loader.js';
import { DEFAULT_SIM_WORLD_PACK_ROOT } from '../world-registry.js';

test('the real supervisors pack discovers the proof shard', () => {
  const rows = loadSimWorldPack('supervisors', DEFAULT_SIM_WORLD_PACK_ROOT).scenarios.filter(row => row.id === 'GOAL-FU-MAIN-3239AF1A677BE2C8D6B6-PROOF');
  expect(rows).toEqual([{ id: 'GOAL-FU-MAIN-3239AF1A677BE2C8D6B6-PROOF', module: 'src/ux-sim/sim-world/supervisors/GOAL-FU-MAIN-3239AF1A677BE2C8D6B6-PROOF.ts' }]);
});

test('the recovery scene runs the actual agent tests', async () => {
  const events: Record<string, unknown>[] = [];
  const ctx = { recorder: { event: (_name: string, data: Record<string, unknown>) => events.push(data) } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events).toHaveLength(1);
  expect(events[0]!.output).toContain('src/skills/tools/agent.test.ts');
});

test('missing, failed and empty runs are not green', () => {
  expect(testPassed(0, '0 pass\n0 fail')).toBe(false);
  expect(testPassed(null, '21 pass\n0 fail')).toBe(false);
  expect(testPassed(1, '21 pass\n0 fail')).toBe(false);
  expect(testPassed(0, '21 pass\n1 fail')).toBe(false);
  expect(testPassed(0, '')).toBe(false);
  expect(testPassed(0, '21 pass\n0 fail')).toBe(true);
});
