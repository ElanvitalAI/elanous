import { expect, test } from 'bun:test';
import { simWorldScenarios } from './ACCOUNT-BAN-EXCEPTION-FOR-ONE-USE.js';
import type { SimWorldScenarioContext } from '../types.js';

test('fleet/ACCOUNT-BAN-EXCEPTION-FOR-ONE-USE', async () => {
  expect(await simWorldScenarios[0]!.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
});
