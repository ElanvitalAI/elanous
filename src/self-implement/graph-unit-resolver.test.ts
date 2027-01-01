import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGraphUnitResolver, resolveGraphUnit } from './graph-unit-resolver.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

test('a malformed nearer unit with the requested id blocks a valid lower-priority copy', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-unit-resolver-priority-'));
  roots.push(root);
  mkdirSync(join(root, 'units'));
  writeFileSync(join(root, 'units', 'unit.yaml'), `graph_id: shared
version: 1
unit: { inputs: invalid, outputs: [], exits: [done] }
entry_node: work
terminal_nodes: [done]
nodes:
  - { node_id: work, kind: agent, recipe: work, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: work, to: done }
`);
  writeFileSync(join(root, 'unit.yaml'), `graph_id: shared
version: 1
unit: { inputs: [], outputs: [], exits: [done] }
entry_node: work
terminal_nodes: [done]
nodes:
  - { node_id: work, kind: agent, recipe: work, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: work, to: done }
`);
  expect(() => resolveGraphUnit('shared@1', join(root, 'root.yaml'))).toThrow('invalid graph unit: shared@1');
});

test('an explicit malformed unit with a missing version still blocks a lower-priority copy', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-unit-resolver-missing-version-'));
  roots.push(root);
  mkdirSync(join(root, 'units'));
  writeFileSync(join(root, 'units', 'unit.yaml'), `graph_id: shared\nunit: { inputs: [], outputs: [], exits: [done] }\n`);
  writeFileSync(join(root, 'unit.yaml'), `graph_id: shared\nversion: 1\nunit: { inputs: [], outputs: [], exits: [done] }\nentry_node: work\nterminal_nodes: [done]\nnodes:\n  - { node_id: work, kind: agent, recipe: work, max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: work, to: done }\n`);
  expect(() => resolveGraphUnit('shared@1', join(root, 'root.yaml'))).toThrow('invalid graph unit: shared@1');
});

test('a YAML parse failure with an explicit unit header still blocks a lower-priority copy', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-unit-resolver-invalid-yaml-'));
  roots.push(root);
  mkdirSync(join(root, 'units'));
  writeFileSync(join(root, 'units', 'unit.yaml'), `graph_id: shared\nversion: 1\nunit: { inputs: [], outputs: [], exits: [done]\n`);
  writeFileSync(join(root, 'unit.yaml'), `graph_id: shared\nversion: 1\nunit: { inputs: [], outputs: [], exits: [done] }\nentry_node: work\nterminal_nodes: [done]\nnodes:\n  - { node_id: work, kind: agent, recipe: work, max_visits: 1 }\n  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }\nedges:\n  - { from: work, to: done }\n`);
  expect(() => resolveGraphUnit('shared@1', join(root, 'root.yaml'))).toThrow('invalid graph unit: shared@1');
});

test('a valid nearer non-unit graph with the requested id is skipped for the lower-priority unit', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-unit-resolver-non-unit-'));
  roots.push(root);
  mkdirSync(join(root, 'units'));
  writeFileSync(join(root, 'units', 'graph.yaml'), `graph_id: shared
version: 1
entry_node: work
terminal_nodes: [done]
nodes:
  - { node_id: work, kind: agent, recipe: work, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: work, to: done }
`);
  const unitPath = join(root, 'unit.yaml');
  writeFileSync(unitPath, `graph_id: shared
version: 1
unit: { inputs: [], outputs: [], exits: [done] }
entry_node: work
terminal_nodes: [done]
nodes:
  - { node_id: work, kind: agent, recipe: work, max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: work, to: done }
`);
  expect(resolveGraphUnit('shared@1', join(root, 'root.yaml')).path).toBe(unitPath);
});

test('a run snapshot of a shipped unit beside the caller does not hide the shipped unit', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-unit-resolver-snapshot-'));
  roots.push(root);
  const snapshot = join(root, 'state', 'graph-runs', 'verb-make', 'launch-abc.json.graph');
  mkdirSync(snapshot, { recursive: true });
  writeFileSync(join(snapshot, 'graph.yaml'), `graph_id: verb-make
version: 1
unit: { inputs: [], outputs: [], exits: [done] }
entry_node: make
terminal_nodes: [done]
nodes:
  - { node_id: make, kind: agent, recipe: 'handler:ta-make', max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: make, to: done }
`);
  writeFileSync(join(snapshot, 'recipes.yaml'), '{}\n');
  const resolved = resolveGraphUnit('verb-make@^1', join(root, 'graph.yaml'));
  expect(resolved.path).toContain(`${join('graphs', 'units')}`);
  expect(resolved.path.endsWith(`${join('verbs', 'make.yaml')}`)).toBe(true);
});

test('a run snapshot beside the caller cannot shadow the shipped unit of the same id', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-unit-resolver-snapshot-'));
  roots.push(root);
  const snapshot = join(root, 'state', 'graph-runs', 'verb-make', 'launch-1.json.graph');
  mkdirSync(snapshot, { recursive: true });
  const version = '1';
  const maxVisits = '1';
  writeFileSync(join(snapshot, 'graph.yaml'), `graph_id: shared\nversion: ${version}\nunit: { inputs: [], outputs: [], exits: [done] }\nentry_node: work\nterminal_nodes: [done]\nnodes:\n  - { node_id: work, kind: agent, recipe: 'handler:not-ours', max_visits: ${maxVisits} }\n  - { node_id: done, kind: gate, recipe: none, max_visits: ${maxVisits} }\nedges:\n  - { from: work, to: done }\n`);
  writeFileSync(join(snapshot, 'recipes.yaml'), '{}\n');
  const unitPath = join(root, 'unit.yaml');
  writeFileSync(unitPath, `graph_id: shared\nversion: ${version}\nunit: { inputs: [], outputs: [], exits: [done] }\nentry_node: work\nterminal_nodes: [done]\nnodes:\n  - { node_id: work, kind: agent, recipe: shipped, max_visits: ${maxVisits} }\n  - { node_id: done, kind: gate, recipe: none, max_visits: ${maxVisits} }\nedges:\n  - { from: work, to: done }\n`);
  const resolved = resolveGraphUnit('shared@1', join(root, 'caller.yaml'));
  expect(resolved.path).toBe(unitPath);
  expect(resolved.source).toContain('recipe: shipped');
});

test('a run snapshot beside the caller does not shadow the shipped unit', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-unit-resolver-snapshot-'));
  roots.push(root);
  const caller = join(root, 'graph.yaml');
  writeFileSync(caller, 'graph_id: caller\nversion: 1\n');
  const snapshot = join(root, 'launch-abc.json.graph');
  mkdirSync(snapshot);
  writeFileSync(join(snapshot, 'graph.yaml'), `graph_id: verb-make
version: 1
unit: { inputs: [ask], outputs: [result], exits: [done] }
entry_node: make
terminal_nodes: [done]
nodes:
  - { node_id: make, kind: agent, recipe: 'handler:ta-make', max_visits: 1 }
  - { node_id: done, kind: gate, recipe: none, max_visits: 1 }
edges:
  - { from: make, to: done }
`);
  const resolved = resolveGraphUnit('verb-make@^1', caller);
  expect(resolved.path).not.toBe(join(snapshot, 'graph.yaml'));
  expect(resolved.path).toContain('/graphs/units/');
  expect(resolved.hash).not.toBe('');
});

test('graph-runs contents do not shadow a normal nearby unit', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-unit-resolver-runs-'));
  roots.push(root);
  const version = '1';
  const maxVisits = '1';
  const source = `graph_id: local-unit\nversion: ${version}\nunit: { inputs: [], outputs: [], exits: [done] }\nentry_node: work\nterminal_nodes: [done]\nnodes:\n  - { node_id: work, kind: agent, recipe: work, max_visits: ${maxVisits} }\n  - { node_id: done, kind: gate, recipe: none, max_visits: ${maxVisits} }\nedges:\n  - { from: work, to: done }\n`;
  const runDir = join(root, 'state', 'graph-runs', 'run');
  mkdirSync(runDir, { recursive: true });
  mkdirSync(join(root, 'other'));
  writeFileSync(join(runDir, 'unit.yaml'), source);
  const unit = join(root, 'other', 'unit.yaml');
  writeFileSync(unit, source);
  expect(resolveGraphUnit('local-unit@1', join(root, 'caller.yaml')).path).toBe(unit);
});

test('a unit-shaped graph in graph-runs cannot shadow a shipped unit', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-unit-resolver-runs-'));
  roots.push(root);
  const runs = join(root, 'graph-runs');
  mkdirSync(runs);
  const version = '1';
  const maxVisits = '1';
  const source = (recipe: string) => `graph_id: shared\nversion: ${version}\nunit: { inputs: [], outputs: [], exits: [done] }\nentry_node: work\nterminal_nodes: [done]\nnodes:\n  - { node_id: work, kind: agent, recipe: ${recipe}, max_visits: ${maxVisits} }\n  - { node_id: done, kind: gate, recipe: none, max_visits: ${maxVisits} }\nedges:\n  - { from: work, to: done }\n`;
  writeFileSync(join(runs, 'old.yaml'), source('old'));
  const shipped = join(root, 'shipped.yaml');
  writeFileSync(shipped, source('shipped'));
  expect(resolveGraphUnit('shared@1', join(root, 'caller.yaml')).path).toBe(shipped);
});

test('a fresh resolver reindexes modified and added units', () => {
  const root = mkdtempSync(join(tmpdir(), 'graph-unit-resolver-refresh-'));
  roots.push(root);
  const units = join(root, 'units');
  mkdirSync(units);
  const version = '1';
  const maxVisits = '1';
  const unitSource = (id: string, recipe: string) => `graph_id: ${id}\nversion: ${version}\nunit: { inputs: [], outputs: [], exits: [done] }\nentry_node: work\nterminal_nodes: [done]\nnodes:\n  - { node_id: work, kind: agent, recipe: ${recipe}, max_visits: ${maxVisits} }\n  - { node_id: done, kind: gate, recipe: none, max_visits: ${maxVisits} }\nedges:\n  - { from: work, to: done }\n`;
  const changedPath = join(units, 'changed.unit.yaml');
  writeFileSync(changedPath, unitSource('changed', 'old-recipe'));
  const callerPath = join(root, 'root.yaml');
  const firstResolver = createGraphUnitResolver();
  expect(firstResolver('changed@1', callerPath).source).toContain('old-recipe');

  writeFileSync(changedPath, unitSource('changed', 'new-recipe'));
  writeFileSync(join(units, 'added.unit.yaml'), unitSource('added', 'added-recipe'));
  const freshResolver = createGraphUnitResolver();
  expect(freshResolver('changed@1', callerPath).source).toContain('new-recipe');
  expect(freshResolver('added@1', callerPath).source).toContain('added-recipe');
});

test('union calls resolve the shipped group-chat unit', () => {
  const caller = join(tmpdir(), 'caller.yaml');
  expect(resolveGraphUnit('union:group-chat@^1', caller).template.graphId).toBe('union-unit-group-chat');
});

test('union calls refuse unknown ways and unsupported versions', () => {
  const caller = join(tmpdir(), 'caller.yaml');
  expect(() => resolveGraphUnit('union:unknown@^1', caller)).toThrow('union unit refused: union:unknown@^1 — expected a known way at @^1');
  expect(() => resolveGraphUnit('union:group-chat@^2', caller)).toThrow('union unit refused: union:group-chat@^2 — expected a known way at @^1');
});

test('union calls resolve other shipped ways and refuse malformed calls', () => {
  const caller = join(tmpdir(), 'caller.yaml');
  expect(resolveGraphUnit('union:map-reduce@^1', caller).template.graphId).toBe('union-unit-map-reduce');
  expect(resolveGraphUnit('union:group-chat@1', caller).template.graphId).toBe('union-unit-group-chat');
  expect(() => resolveGraphUnit('union:group-chat', caller)).toThrow('union unit refused: union:group-chat — expected a known way at @^1');
  expect(() => resolveGraphUnit('union:bad@1.2', caller)).toThrow('union unit refused: union:bad@1.2 — expected a known way at @^1');
});
