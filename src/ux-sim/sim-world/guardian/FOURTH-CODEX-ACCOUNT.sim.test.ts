import { expect, test } from 'bun:test';
import { simWorldScenarios } from './FOURTH-CODEX-ACCOUNT.js';

for (const s of simWorldScenarios) test(s.title, async () => {
  expect(await s.run({ recorder: { event: () => {} } } as never)).toEqual({ ok: true });
});
