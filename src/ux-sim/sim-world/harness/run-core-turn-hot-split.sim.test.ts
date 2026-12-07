import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './run-core-turn-hot-split.js';

test('records the core turn split measurement once at the seven-day boundary', async () => {
  const events: Array<{ kind: string; data: Readonly<Record<string, unknown>> | undefined }> = [];
  const context = {
    recorder: { event: (kind, data) => { events.push({ kind, data }); } },
  } satisfies {
    recorder: Pick<SimWorldScenarioContext['recorder'], 'event'>;
  };
  const scenario = simWorldScenarios[0]!;
  expect(await scenario.run(context as SimWorldScenarioContext)).toEqual({ ok: true });
  expect(events.filter(({ data }) => data?.event === 'measured')).toEqual([{
    kind: 'feature-overlap.hot-split',
    data: expect.objectContaining({
      cell: scenario.id,
      file: 'src/core-turn/run-core-turn.ts',
      at: '2026-12-14T00:00:00.000Z',
      before: 10.3,
      after: 3.75,
      decreased: true,
    }),
  }]);
});
