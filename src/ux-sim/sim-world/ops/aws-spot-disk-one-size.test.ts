import { expect, test } from 'bun:test';
import type { SimWorldScenarioContext } from '../types.js';
import { simWorldScenarios } from './aws-spot-disk-one-size.js';

test('AWS-SPOT-DISK-ONE-SIZE · amd64 and arm64 get the policy disk, deleted with the machine', async () => {
  const ctx = { recorder: { event() {} } } as unknown as SimWorldScenarioContext;
  expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
});
