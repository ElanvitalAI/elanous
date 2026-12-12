import { expect, test } from 'bun:test';
import { parseLandUnitTrainPolicy } from './graph-yaml-land-policy.js';
import type { GraphParseIssue } from './graph-yaml.js';

test('the landing policy parser reports malformed declarations at the supplied path', () => {
  const errors: GraphParseIssue[] = [];
  expect(parseLandUnitTrainPolicy([], 'fixture/policy', errors)).toBeUndefined();
  expect(errors).toMatchObject([{ path: 'fixture/policy', message: expect.any(String) }]);
});
