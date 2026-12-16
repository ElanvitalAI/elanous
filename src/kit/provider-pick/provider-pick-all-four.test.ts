import { expect, test } from 'bun:test';
import { loadProviderPickPolicy } from './model.js';

test('the shared policy exposes all four 3D choices including a class code', () => {
  const policy = loadProviderPickPolicy();
  expect(policy.capabilities.gen3d?.choices).toEqual(['meshy', 'runpod', 'higgsfield', 'code']);
});
