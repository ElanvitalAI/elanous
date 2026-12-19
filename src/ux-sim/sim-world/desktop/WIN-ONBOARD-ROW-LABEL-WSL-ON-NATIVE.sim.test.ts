import { expect, test } from 'bun:test';
import { simWorldScenarios } from './WIN-ONBOARD-ROW-LABEL-WSL-ON-NATIVE.js';

test('both onboarding scenarios are registered', () => {
  expect(simWorldScenarios.map(scene => scene.id)).toEqual([
    'WIN-ONBOARD-ROW-LABEL-WSL-ON-NATIVE',
    'WIN-ONBOARD-ROW-LABEL-WSL-ON-NATIVE-SCREEN',
  ]);
});

for (const scene of simWorldScenarios) {
  test(scene.id, async () => { await scene.run({} as never); });
}
