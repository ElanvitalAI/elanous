import { describe, expect, test } from 'bun:test';
import { inspectPipelineGraph } from './pipeline-shape.js';

describe('pipeline graph entry declaration', () => {
  test('empty graph reports the missing entry instead of passing vacuously', () => {
    expect(inspectPipelineGraph({})).toEqual([{ kind: 'missing-entry', node: 'implement' }]);
  });

  test('missing custom entry is reported even if other nodes exist', () => {
    expect(inspectPipelineGraph({ done: [] }, 'start')).toContainEqual({ kind: 'missing-entry', node: 'start' });
  });

  test('a declared single terminal entry is valid', () => {
    expect(inspectPipelineGraph({ start: [] }, 'start')).toEqual([]);
  });
});
