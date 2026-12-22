import { expect, test } from 'bun:test';
import { simWorldScenarios } from './GOAL-RTCU-REMOTE-SUPPORT-TAILNET-PROOF.js';

test('remote support CLI connects to one synthetic viewer and fails closed on connection errors', async () => {
  const checks: { name: string; pass: boolean }[] = [];
  const result = await simWorldScenarios[0]!.run({
    recorder: { event: (_event: string, data: { name: string; pass: boolean }) => checks.push(data) },
  } as never);
  expect(checks.filter(check => !check.pass)).toEqual([]);
  expect(checks.map(check => check.name)).toContain('one viewer connection through the real CLI');
  expect(result).toEqual({ ok: true });
});
