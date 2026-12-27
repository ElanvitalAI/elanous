import { expect, test } from 'bun:test';
import { runDspShareScene } from './DSP-SETS-THE-FLEET-SHARES.js';

test('fleet/DSP-SETS-THE-FLEET-SHARES passes with two seeds', async () => {
  expect(await runDspShareScene(1)).toMatchObject({ seed: 1, proof: 'stage_share', protected: 'feature_share', floor: 0.1 }); // 출처: #59613 graphs/policies/fleet-conductor.yaml share_control.floors
  expect(await runDspShareScene(2)).toMatchObject({ seed: 2, proof: 'stage_share', protected: 'feature_share', floor: 0.1 }); // 출처: #59613 graphs/policies/fleet-conductor.yaml share_control.floors
});
