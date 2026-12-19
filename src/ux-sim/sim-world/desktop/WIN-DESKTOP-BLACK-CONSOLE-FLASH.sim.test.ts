import { expect, test } from 'bun:test';
import { simWorldScenarios } from './WIN-DESKTOP-BLACK-CONSOLE-FLASH.js';

test('a console-less Windows daemon hides timer and onboarding children', async () => {
  expect(simWorldScenarios).toHaveLength(1);
  await simWorldScenarios[0]!.run({} as never);
});
