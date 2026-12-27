import { expect, test } from 'bun:test';
import { exercisePlayOperator } from './play-operator-scene';

test('operator visibility in the real graph editor', async () => {
  expect(await exercisePlayOperator()).toEqual({ unknown: 0, customer: { play: 0, panel: 0, ab: 0, graph: 'weave-play-demo' },
    customerKeyRequests: 0, saves: 1, savedYaml: true, operator: { play: 1, ab: 1 }, operatorKeyRequests: 0, operatorPanel: 1, abRequests: 3, afterDemotion: { play: 0, panel: 0, ab: 0 } });
});
