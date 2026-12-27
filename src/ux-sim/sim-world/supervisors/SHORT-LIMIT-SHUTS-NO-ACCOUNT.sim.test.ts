import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { isMomentLimit } from '../../../llm/brain-relay/server.js';
import { simWorldScenarios } from './SHORT-LIMIT-SHUTS-NO-ACCOUNT.js';

for (const s of simWorldScenarios) test(s.title, async () => {
  expect(await s.run({ recorder: { event() {} } } as never)).toEqual({ ok: true });
});

test('only a limit on how many ask at once is a momentary one', () => {
  const e = (message: string, status = 429) => Object.assign(new Error(message), { status });
  expect(['rate_limit_exceeded', 'Rate limit reached, try again in 3s'].map(m => isMomentLimit(e(m)))).toEqual([true, true]);
  expect(['usage_limit_reached', 'insufficient_quota: rate limit', 'rate limit: resets in 3 hours', 'Too Many'].map(m => isMomentLimit(e(m)))).toEqual([false, false, false, false]);
  expect(isMomentLimit(e('socket closed', 502))).toBe(false);
});

test('the pack and the expected results name the same cases as run here', () => {
  const read = (kind: string) => readFileSync(new URL(`../../worlds/${kind}`, import.meta.url), 'utf8'), ran = simWorldScenarios.map(s => s.id).sort();
  expect([...read('packs/supervisors/SHORT-LIMIT-SHUTS-NO-ACCOUNT.yaml').matchAll(/id: (SHORT-LIMIT-[A-Z-]+), module/g)].map(m => m[1]!).sort()).toEqual(ran);
  expect(Object.keys((JSON.parse(read('expect/supervisors/SHORT-LIMIT-SHUTS-NO-ACCOUNT.json')) as { entries: object }).entries).map(k => k.replace('supervisors/', '')).sort()).toEqual(ran);
});
