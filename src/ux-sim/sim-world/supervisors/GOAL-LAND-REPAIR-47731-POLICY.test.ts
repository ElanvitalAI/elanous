import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { composeTrain, parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import { parseLandTrainPolicy as directParser } from '../../../land-graph/train/policy.js';

test('both policy entry points load actual fragments and reject invalid imports', () => {
  const source = readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8');
  expect(parseLandTrainPolicy).toBe(directParser);
  expect(parseLandTrainPolicy(source)).toEqual(directParser(source));
  expect(() => directParser('schema: 1\nimports: [../outside.yaml]')).toThrow('invalid module filename');
  expect(() => directParser('schema: 1\nimports: [land-train-nonexistent-test-fragment.yaml]')).toThrow();
});

test('extracted policy preserves main planner unread and unknown-file results', () => {
  const source = readFileSync(new URL('../../../../graphs/policies/land-train.yaml', import.meta.url), 'utf8');
  const policy = directParser(source);
  const unknown: Car = { pr: 1, head: '1', files: null, changedLines: 0, priorRefusals: 0, receipt: 'r/1' };
  const known: Car = { pr: 2, head: '2', files: ['a.ts'], changedLines: 0, priorRefusals: 0, receipt: 'r/2' };
  expect(composeTrain([], policy)).toEqual({ train: [], deferred: [], cls: null, pGreen: 1, unread: [] });
  const result = composeTrain([unknown, known], policy);
  expect(result.train.map(car => car.pr)).toEqual([1]);
  expect(result.deferred).toEqual([{ pr: 2, reason: 'files-unknown' }]);
  expect(result.unread).toEqual([]);
});
