import { describe, expect, test } from 'bun:test';
import { UnitNotFoundError } from '../../self-implement/graph-unit-resolver.js';
import type { GraphTemplateSpec } from '../../self-implement/graph-yaml.js';
import {
  bindUnitInput,
  resolveUnitInputBinding,
  validateUnitCallsWithResolver,
  type ResolvedUnit,
} from './subgraph.js';

describe('RUNNER-SPLIT-SUBGRAPH (src/graph-runner/runner/subgraph.ts)', () => {
  test('resolveUnitInputBinding resolves $input, dotted paths, $node.result, and blocks prototype traversal', () => {
    const graphInput = { repo: { name: 'elanous' } };
    const outputs = {
      fetch: { result: { sha: 'abc123' }, evidence: 'ok' },
      'step.one': { result: { count: 'two' } },
    };

    expect(resolveUnitInputBinding('$input', outputs, graphInput)).toEqual(graphInput);
    expect(resolveUnitInputBinding('$input.repo.name', outputs, graphInput)).toBe('elanous');
    expect(resolveUnitInputBinding('$fetch.result.sha', outputs, graphInput)).toBe('abc123');
    expect(resolveUnitInputBinding('$fetch.evidence', outputs, graphInput)).toBe('ok');
    expect(resolveUnitInputBinding('$step.one.result.count', outputs, graphInput)).toBe('two');
    expect(resolveUnitInputBinding('$input.__proto__', outputs, graphInput)).toBeUndefined();
    expect(resolveUnitInputBinding('$fetch.constructor', outputs, graphInput)).toBeUndefined();
  });

  test('bindUnitInput passes plain values as written, fills in references inside lists and maps, and names the ones that lead to nothing', () => {
    const missing: string[] = [], outputs = { a: { result: { x: 1 } } };
    const bind = (v: unknown) => bindUnitInput(v, outputs, { y: 'why' }, missing);
    for (const v of [7, 0, false, null, '', 'Is it done?', '$5 a day', [], {}]) expect(bind(v)).toEqual({ value: v, optional: false });
    expect(bind({ l: ['$a.result.x', { m: '$input.y' }] }).value).toEqual({ l: [1, { m: 'why' }] });
    expect(missing).toEqual([]);
    expect(bind('$a.result.none?')).toEqual({ value: undefined, optional: true });
    bind(['$a.result.none']);
    expect(missing).toEqual(['$a.result.none']);
  });

  test('validateUnitCallsWithResolver validates matching unit contracts and rejects cycles or mismatches', () => {
    const childTemplate = {
      graphId: 'child-unit',
      entryNode: 'start',
      terminalNodes: ['done'],
      nodes: [{ nodeId: 'start', kind: 'agent', recipe: 'none' }],
      edges: [],
      unit: { inputs: ['pr'], outputs: ['verdict'], exits: ['pass'] },
    } as unknown as GraphTemplateSpec;

    const parentTemplate = {
      graphId: 'parent-graph',
      entryNode: 'call-child',
      terminalNodes: ['finish'],
      nodes: [
        {
          nodeId: 'call-child',
          kind: 'subgraph',
          recipe: 'none',
          call: 'units/child',
          contract: { inputs: ['pr'], outputs: ['verdict'] },
        },
      ],
      edges: [{ from: 'call-child', on: 'outcome', map: { pass: 'finish' } }],
    } as unknown as GraphTemplateSpec;

    const resolvedChild: ResolvedUnit = {
      path: '/tmp/units/child/graph.yaml',
      template: childTemplate,
      hash: 'test-hash',
      definition: 'standalone',
    };

    const validated = validateUnitCallsWithResolver(
      parentTemplate,
      '/tmp/parent/graph.yaml',
      [],
      undefined,
      () => resolvedChild,
    );
    expect(validated.get('call-child')?.template.graphId).toBe('child-unit');

    expect(() =>
      validateUnitCallsWithResolver(parentTemplate, '/tmp/parent/graph.yaml', ['parent-graph'], undefined, () => resolvedChild),
    ).toThrow(/unit cycle/);

    const missing: string[] = [];
    validateUnitCallsWithResolver(
      parentTemplate,
      '/tmp/parent/graph.yaml',
      [],
      (call) => missing.push(call),
      () => { throw new UnitNotFoundError('units/child'); },
    );
    expect(missing).toEqual(['units/child']);
  });
});
