// CANVAS-SCOPE-REGEN proof — a canvas selection becomes a chat chip (node ids ⊕ YAML slice ⊕ boundary edges);
// a diff touching any node, edge or policy outside the scope is refused with the count; boundary exit names are kept.
import { expect, test } from 'bun:test';
import { parse } from 'yaml';
import { authorGraph } from './author.js';
import { checkScope, outsideScopeCount, scopeChip } from './scope-lock.js';

// Six nodes, scope = three (fetch · summarize · route).
const six = `apiVersion: elanous.dev/graph/v2
graph: { id: six-step, version: 1.0.0, layer: flow, purpose: Six step pipeline }
allow: { capabilities: [notify] }
entry: intake
terminal: [done, failed]
nodes:
  - { id: intake, type: gate }
  - { id: fetch, type: gate }
  - { id: summarize, type: gate }
  - { id: route, type: gate }
  - { id: archive, type: gate }
  - { id: notify, type: gate }
edges:
  - { from: intake, to: fetch }
  - { from: fetch, to: summarize }
  - { from: summarize, to: route }
  - { from: route, on: outcome, map: { ok: archive, fail: notify } }
  - { from: archive, to: notify }
  - { from: notify, to: done }
`;
const scope = ['fetch', 'summarize', 'route'];
// 출처: 내부 문서 `WORKFLOW-CANVAS` §7a — 저작 문이 재시도 1회를 쥐고, 엔진 자체 재시도는 끈다
const deps = (yaml: string) => ({ callLLM: async () => `\`\`\`yaml\n${yaml}\`\`\``, existingIds: () => new Set<string>(), maxAttempts: 1 });

test('C1: the chat chip carries node ids, the YAML slice and boundary edges (in and out)', () => {
  const chip = scopeChip(six, scope);
  expect(chip.nodeIds).toEqual(scope);
  expect(chip.boundaryEdges).toEqual([{ from: 'intake', to: 'fetch' }, { from: 'route', on: 'outcome', map: { ok: 'archive', fail: 'notify' } }]);
  const slice = parse(chip.yaml);
  expect(slice.nodes.map((node: { id: string }) => node.id)).toEqual(scope);
  expect(slice.edges).toHaveLength(4);
});

test('U1: six nodes, scope three — the in-scope diff applies, the out-of-scope diff is refused with its count', async () => {
  const inside = six.replace('{ id: summarize, type: gate }', '{ id: summarize, type: gate, max_visits: 2 }')
    .replace('{ from: fetch, to: summarize }', '{ from: fetch, on: outcome, map: { ok: summarize, fail: route } }');
  expect(checkScope(six, inside, scope)).toEqual({ pass: true, outOfScope: 0, reasons: [] });
  const applied = await authorGraph({ request: '이 구간에 재시도', currentYaml: six, scope: { nodeIds: scope } }, deps(inside));
  expect(applied.checks.scope).toEqual({ pass: true });
  expect(applied.applicable).toBe(true);

  const outside = inside.replace('{ id: archive, type: gate }', '{ id: archive, type: gate, max_visits: 3 }')
    .replace('allow: { capabilities: [notify] }', 'allow: { capabilities: [notify, store] }');
  expect(outsideScopeCount(six, outside, scope)).toBe(2);
  const refused = await authorGraph({ request: '이 구간에 재시도', currentYaml: six, scope: { nodeIds: scope } }, deps(outside));
  expect(refused.checks.scope).toEqual({ pass: false, reason: '범위 밖 변경 2건' });
  expect(refused.applicable).toBe(false);
}, 120_000);

test('E1: renaming a boundary exit is refused — widen the scope', () => {
  const renamed = six.replace('map: { ok: archive, fail: notify }', 'map: { done: archive, fail: notify }');
  const check = checkScope(six, renamed, scope);
  expect(check.pass).toBe(false);
  expect(check.outOfScope).toBe(2);
  expect(check.reasons.slice(0, 2)).toEqual(['범위 밖 변경 2건', '경계 출구 이름은 유지한다 — 바꾸려면 범위를 넓히세요 (widen the scope)']);
  // Widening the scope to the exit's target makes the same rename an inside change.
  expect(checkScope(six, renamed, [...scope, 'archive']).pass).toBe(true);
});

test('the canvas model shape (node_id rows) and fan-out branches are read by the same lock', () => {
  const legacy = `graph_id: canvas\nentry_node: a\nterminal_nodes: [done]\nnodes:\n  - { node_id: a, kind: agent, recipe: 'cmd:a' }\n  - { node_id: b, kind: agent, recipe: 'cmd:b' }\nedges:\n  - { from: a, branches: { ok: [b] }, join: b }\n  - { from: b, to: done }\n`;
  expect(outsideScopeCount(legacy, legacy.replace('cmd:a', 'cmd:new'), ['a'])).toBe(0);
  expect(outsideScopeCount(legacy, legacy.replace('cmd:b', 'cmd:new'), ['a'])).toBe(1);
  expect(scopeChip(legacy, ['a']).boundaryEdges).toEqual([{ from: 'a', branches: { ok: ['b'] }, join: 'b' }]);
  expect(() => outsideScopeCount(legacy, legacy.replace('node_id: b', 'node_id: a'), ['a'])).toThrow('범위 검사 실패');
});

test('only a renamed boundary exit asks to widen the scope; a re-pointed boundary edge is refused without that hint', () => {
  const repointed = checkScope(six, six.replace('map: { ok: archive, fail: notify }', 'map: { ok: notify, fail: notify }'), scope);
  expect(repointed.pass).toBe(false);
  expect(repointed.reasons.some(reason => reason.includes('widen the scope'))).toBe(false);
});

test('a selection must name each node once and every named node must exist', () => {
  const doubled = six.replace('  - { id: route, type: gate }\n', '  - { id: fetch, type: gate }\n');
  expect(() => scopeChip(doubled, ['fetch', 'route'])).toThrow('invalid scope selection');
  expect(() => scopeChip(six, ['fetch', 'fetch'])).toThrow('invalid scope selection');
  expect(() => scopeChip(six, ['fetch', 'missing'])).toThrow('invalid scope selection');
});
