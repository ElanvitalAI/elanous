import { expect, test } from 'bun:test';
import { parseUnionCall } from './union-call.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { resolveUnionUnit } from './union-unit.js';

test('Union calls accept exactly the six ways at boundary major one', () => {
  for (const way of ['sequential', 'orchestrator-workers', 'handoff', 'generator-verifier', 'group-chat', 'blackboard'] as const) {
    expect(parseUnionCall(`union:${way}@^1`).way).toBe(way);
    expect(parseUnionCall(`union:${way}@1`).way).toBe(way);
  }
  for (const call of ['union:debate@^1', 'union:group-chat@^2', 'union:group-chat', 'elan:group-chat@^1']) {
    expect(() => parseUnionCall(call)).toThrow(`union unit refused: ${call}`);
  }
});

test('Union Weave frame resolves repeated calls with all exits', () => {
  const file = join(import.meta.dir, '../../../graphs/unions/templates/weave/union-unit-frame.yaml');
  expect(parse(readFileSync(file, 'utf8')).apiVersion).toBe('elanous.dev/graph/v2');
  const first = resolveUnionUnit('union:group-chat@1');
  const second = resolveUnionUnit('union:group-chat@1');
  expect(first.hash).toBe(second.hash);
  expect(first.path).toBe(second.path);
  expect(first.template.graphId).toBe('union-unit-group-chat');
  expect(first.template.unit?.exits).toEqual(['done', 'open', 'failed']);
  expect(first.template.edges[0]?.map).toEqual({ done: 'done', open: 'open', failed: 'failed' });
  expect(first.template.nodes[0]?.input).toEqual({ way: 'group-chat' });
});
