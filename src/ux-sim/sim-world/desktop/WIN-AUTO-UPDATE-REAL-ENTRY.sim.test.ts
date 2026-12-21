import { expect, test } from 'bun:test';
import { simWorldScenarios } from './WIN-AUTO-UPDATE-REAL-ENTRY.js';

test('main startup promotes the installed CLI and prints both doctor rows', async () => {
  const events: unknown[] = [];
  await simWorldScenarios[0]!.run({ seed: 1, recorder: { event: (_: string, data: unknown) => events.push(data) } } as never);
  expect(events).toEqual([expect.objectContaining({
    from: '0.4.16', cliBefore: '0.4.16', installedBefore: '0.4.16',
    to: '0.4.17', cliAfter: '0.4.17', installedAfter: '0.4.17',
    rows: [expect.stringContaining('Update: 0.4.17'), expect.stringContaining('python: ')],
  })]);
}, 180_000);
