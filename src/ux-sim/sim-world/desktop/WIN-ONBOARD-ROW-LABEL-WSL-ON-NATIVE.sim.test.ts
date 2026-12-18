import { expect, test } from 'bun:test';
import { simWorldScenarios } from './WIN-ONBOARD-ROW-LABEL-WSL-ON-NATIVE.js';

test('native rows hide WSL and a finished doctor has no partial line', async () => {
  expect(simWorldScenarios).toHaveLength(1);
  await simWorldScenarios[0]!.run({} as never);
});
