import { expect, test } from 'bun:test';
import { simWorldScenarios } from './secretary-reads-a-real-calendar.js';

test('Secretary real calendar scene', async () => {
  const result = await simWorldScenarios[0]!.run({} as never);
  expect(result).toEqual({ ok: true });
});
