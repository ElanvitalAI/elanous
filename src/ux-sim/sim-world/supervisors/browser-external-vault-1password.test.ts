import { expect, test } from 'bun:test';
import { cases, runOpScene } from './browser-external-vault-1password.js';

for (const kind of cases) test(`op browser real fill entry: ${kind}`, async () => {
  expect(await runOpScene(kind)).toEqual({
    fills: kind === 'fill' ? 1 : 0, exactValue: kind === 'fill', beforeConsent: false,
    present: true, unknown: false, called: !['missing-token', 'deny'].includes(kind),
    failed: kind !== 'fill', leaked: 0,
  });
});
