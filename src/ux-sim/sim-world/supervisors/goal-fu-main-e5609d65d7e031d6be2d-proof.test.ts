import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { simWorldScenarios } from './goal-fu-main-e5609d65d7e031d6be2d-proof.js';

test('real scene typechecks and its old return type reproduces the diagnostic', async () => {
  const result = await simWorldScenarios[0]!.run({ readProduct: (path: string) => readFileSync(path, 'utf8'), recorder: { event() {} } } as never);
  expect(result).toEqual({ ok: true });
}, 60_000);
