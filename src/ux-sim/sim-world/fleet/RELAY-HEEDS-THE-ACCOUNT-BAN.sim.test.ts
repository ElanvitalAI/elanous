import { expect, test } from 'bun:test';
import { simWorldScenarios } from './RELAY-HEEDS-THE-ACCOUNT-BAN.js';
import type { SimWorldScenarioContext } from '../types.js';

test('fleet/RELAY-HEEDS-THE-ACCOUNT-BAN', async () => {
  expect(await simWorldScenarios[0]!.run({} as SimWorldScenarioContext)).toEqual({ ok: true });
});
