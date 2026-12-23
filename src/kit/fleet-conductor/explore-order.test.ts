import { expect, test } from 'bun:test';
import { dispatchPath } from './execution-yield.js';

test('the better path goes first, and the other one still gets its share', () => {
  const paths = Array.from({ length: 100 }, (_, i) => dispatchPath('mission', i, 0.05));
  expect(paths.slice(0, 19)).toEqual(Array(19).fill('mission'));
  expect(paths[19]).toBe('capsule');
  expect(paths.filter(p => p === 'capsule')).toHaveLength(5);
  expect(dispatchPath('capsule', 0, 0)).toBe('capsule');
});
