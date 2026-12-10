import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import {
  OUTSIDE_INPUT,
  TODAY_BASELINE_REDS,
  balanceBaseline,
  simWorldScenarios,
} from './main-green-balance.js';

test('MAIN-GREEN-BALANCE-1 detects and narrows the four baseline reds and keeps an outside input', async () => {
  const replay = balanceBaseline([...TODAY_BASELINE_REDS, OUTSIDE_INPUT]);
  expect(replay.reds.map((row) => row.kind)).toEqual([
    'dependency-impact',
    'shard-gap',
    'prior-bundle',
    'wobble',
  ]);
  expect(replay.reds.every((row) => row.detected)).toBe(true);
  expect(replay.reds.map((row) => row.narrowedTo)).toEqual([
    ['dep-graph'],
    ['post-land-shard'],
    ['bundle-n-1'],
    ['wobble-isolate'],
  ]);
  expect(replay.kept).toEqual([
    { id: 'unrelated-green', kind: 'outside', detected: false, narrowedTo: [], kept: true },
  ]);

  const unmatched = balanceBaseline([{ kind: 'prior-bundle', id: 'no-prior' }]);
  expect(unmatched.reds).toEqual([]);
  expect(unmatched.kept).toEqual([
    { id: 'no-prior', kind: 'prior-bundle', detected: false, narrowedTo: [], kept: true },
  ]);

  const events: Array<{ kind: string; data: unknown }> = [];
  const ctx = {
    world: 'supervisors',
    scenarioId: 'MAIN-GREEN-BALANCE',
    seed: 1,
    engine: 'legacy',
    recorder: { event: (kind: string, data: unknown) => { events.push({ kind, data }); } },
  } as unknown as SimWorldScenarioContext;
  expect(simWorldScenarios.map((scene) => scene.id)).toEqual(['MAIN-GREEN-BALANCE']);
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  expect(events[0]?.kind).toBe('main-green-balance');
  expect((events[0]?.data as { reds: number }).reds).toBe(4);
});
