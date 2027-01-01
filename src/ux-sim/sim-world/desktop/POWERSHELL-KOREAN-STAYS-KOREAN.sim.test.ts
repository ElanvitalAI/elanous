import { expect, test } from 'bun:test';
import { simWorldScenarios } from './POWERSHELL-KOREAN-STAYS-KOREAN.js';

test('PowerShell Korean scene', async () => {
  const outcome = await simWorldScenarios[0]!.run({ recorder: { event() {} } } as never);
  expect(outcome).toEqual({ ok: true });
});
