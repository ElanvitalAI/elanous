import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { loadHqReliefPolicy } from './hq.js';
import { reliefPolicyPath as lazyPath } from './paths.js';
import { reliefPolicyPath as livePath } from './live.js';

test('the lazy HQ policy door resolves the same shipped policy repeatedly', () => {
  expect(lazyPath()).toBe(livePath());
  expect(lazyPath()).toEndWith(join('graphs', 'policies', 'host-load-relief.yaml'));
  expect(loadHqReliefPolicy().steps.rest.gapMin).toBe(120);
  expect(loadHqReliefPolicy().steps.rest.gapMin).toBe(120);
  expect(() => loadHqReliefPolicy('/nonexistent/host-load-relief.yaml')).toThrow();
});
