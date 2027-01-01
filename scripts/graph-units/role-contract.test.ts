import { describe, expect, test } from 'bun:test';
import { weaveFromOldForm } from '../../src/graph-v2/from-old-form.js';
import { isWeave, oldFormText, readGraphFile } from '../../src/graph-v2/graph-document.js';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
import type { GraphTemplateSpec } from '../../src/self-implement/graph-yaml.js';
import { readUnitRoleDeclarations, validateRoleContract, validateUnitRoleDeclarations } from './role-contract.js';

function graph(ids: string[], edges: Array<{ from: string; to?: string; map?: Record<string, string> }>): GraphTemplateSpec {
  return { entryNode: ids[0], nodes: ids.map(nodeId => ({ nodeId })), edges } as unknown as GraphTemplateSpec;
}

type Doc = { nodes: { node_id: string; role?: string; contract?: { tools?: string } }[] };
type GraphForm = 'old' | 'weave';
const FORMS: readonly GraphForm[] = ['old', 'weave'];
const file = (path: string): string => fileURLToPath(new URL(`../../${path}`, import.meta.url));
/** One of our unit files in either the old form or Weave form. */
const ours = (path: string, form: GraphForm = 'old'): string => {
  const full = file(path);
  const raw = readFileSync(full, 'utf8');
  if (form === 'old') return oldFormText(raw, full);
  return isWeave(parse(raw)) ? raw : weaveFromOldForm(oldFormText(raw, full), { trusted: true }).text;
};
/** The same unit with one node changed, in either the old form or Weave form. */
const changed = (path: string, node: string, change: (n: Doc['nodes'][number]) => void, form: GraphForm = 'old'): string => {
  const doc = readGraphFile(file(path)) as Doc;
  change(doc.nodes.find(n => n.node_id === node)!);
  const old = stringify(doc);
  return form === 'old' ? old : weaveFromOldForm(old, { trusted: true }).text;
};

describe('graph role contract', () => {
  test('rejects a driver-free bypass even when another path has a driver', () => {
    const g = graph(['start', 'driver', 'output'], [
      { from: 'start', map: { work: 'driver', bypass: 'output' } },
      { from: 'driver', map: { loop: 'start', done: 'output' } },
    ]);
    expect(validateRoleContract({ graph: g, roles: { start: 'observer', driver: 'driver', output: 'observer' }, requiredDeliverables: ['output'] }))
      .toEqual(['Required deliverable output has a driver-free path']);
  });

  test('accepts covered deliverables and observers', () => {
    const g = graph(['driver', 'watch', 'output'], [{ from: 'driver', to: 'watch' }, { from: 'watch', to: 'output' }]);
    expect(validateRoleContract({ graph: g, roles: { driver: 'driver', watch: 'observer', output: 'observer' }, requiredDeliverables: ['output'] })).toEqual([]);
  });

  test('rejects a missing role', () => {
    const g = graph(['driver', 'output'], [{ from: 'driver', to: 'output' }]);
    expect(validateRoleContract({ graph: g, roles: { driver: 'driver' }, requiredDeliverables: ['output'] })).toEqual(['Node output is missing a role']);
  });

  test('rejects an invalid role', () => {
    const g = graph(['driver', 'output'], [{ from: 'driver', to: 'output' }]);
    expect(validateRoleContract({ graph: g, roles: { driver: 'driver', output: 'spectator' }, requiredDeliverables: ['output'] })).toEqual(['Node output has invalid role spectator']);
  });

  test('rejects a required deliverable path without a driver', () => {
    const g = graph(['output'], []);
    expect(validateRoleContract({ graph: g, roles: { output: 'observer' }, requiredDeliverables: ['output'] })).toEqual([
      'Observer output has no upstream driver', 'Required deliverable output has a driver-free path',
    ]);
  });

  test('rejects an observer with no upstream driver', () => {
    const g = graph(['driver', 'output', 'watch'], [{ from: 'driver', to: 'output' }]);
    expect(validateRoleContract({ graph: g, roles: { driver: 'driver', output: 'observer', watch: 'observer' }, requiredDeliverables: ['output'] })).toEqual(['Observer watch has no upstream driver']);
  });

  test('rejects a disconnected driver', () => {
    const g = graph(['driver', 'output', 'stray'], [{ from: 'driver', to: 'output' }]);
    expect(validateRoleContract({ graph: g, roles: { driver: 'driver', output: 'observer', stray: 'driver' }, requiredDeliverables: ['output'] })).toEqual(['Driver stray is disconnected from a required deliverable path']);
  });

  test('rejects an unreachable required deliverable', () => {
    const g = graph(['driver', 'output'], []);
    expect(validateRoleContract({ graph: g, roles: { driver: 'driver', output: 'driver' }, requiredDeliverables: ['output'] })).toEqual([
      'Required deliverable output is unreachable', 'Driver driver is disconnected from a required deliverable path', 'Driver output is disconnected from a required deliverable path',
    ]);
  });

  test('accepts verifier role alongside driver/observer and rejects verifier without upstream driver', () => {
    const g = graph(['driver', 'verify', 'output'], [{ from: 'driver', to: 'verify' }, { from: 'verify', to: 'output' }]);
    expect(validateRoleContract({ graph: g, roles: { driver: 'driver', verify: 'verifier', output: 'observer' }, requiredDeliverables: ['output'] })).toEqual([]);
    const lone = graph(['verify', 'output'], [{ from: 'verify', to: 'output' }]);
    expect(validateRoleContract({ graph: lone, roles: { verify: 'verifier', output: 'observer' }, requiredDeliverables: ['output'] })).toEqual([
      'Verifier verify has no upstream driver',
      'Observer output has no upstream driver',
      'Required deliverable output has a driver-free path',
    ]);
  });

  test('accepts truthful observer roles on the author unit without masking observer gaps', () => {
    for (const form of FORMS) {
      const yaml = ours('graphs/journey/units/author/author.yaml', form);
      const { graph: unitGraph, roles, readOnlyNodes } = readUnitRoleDeclarations(yaml);
      const readOnlyKeys = Object.keys(readOnlyNodes);
      expect(readOnlyKeys.includes('done')).toBe(true); // 출처: graphs/journey/units/author/author.yaml node done is read-only
      expect(readOnlyNodes.done).toBe(true);
      expect(Object.values(roles).every(role => role === 'observer')).toBe(true);
      expect(validateUnitRoleDeclarations(yaml, ['done'], { observationOnly: true })).toEqual([]);
      // Strict driver validation still surfaces that this unit lacks drivers rather than masking observer gaps.
      const strictErrors = validateUnitRoleDeclarations(yaml, ['done']);
      expect(strictErrors).toContain('Required deliverable done has a driver-free path');
      const observerKeys = Object.keys(roles).filter(id => roles[id] === 'observer');
      expect(observerKeys.includes('done')).toBe(true); // 출처: graphs/journey/units/author/author.yaml role: observer
      for (const id of observerKeys) expect(strictErrors).toContain(`Observer ${id} has no upstream driver`);
      for (const id of readOnlyKeys) {
        expect(validateRoleContract({
          graph: unitGraph,
          roles: { ...roles, [id]: 'driver' },
          requiredDeliverables: ['done'],
          observationOnly: true,
          readOnlyNodes,
        })).toContain(`Read-only node ${id} cannot claim role driver`);
      }
    }
  });

  test('keeps author-dialogue driver and verifier instead of masking them as observers', () => {
    for (const form of FORMS) {
      const yaml = ours('graphs/journey/units/author-dialogue/author-dialogue.yaml', form);
      const { graph: unitGraph, roles, readOnlyNodes } = readUnitRoleDeclarations(yaml);
      expect(roles.author).toBe('driver');
      expect(roles.judge).toBe('verifier');
      expect(roles.implement).toBe('observer');
      expect(readOnlyNodes.implement).toBe(true);
      expect(readOnlyNodes.author).toBeUndefined();
      // The elaboration driver is real: strict validation accepts it, and hiding it as an observer is a gap.
      expect(validateUnitRoleDeclarations(yaml, ['done'])).toEqual([]);
      const masked = validateRoleContract({
        graph: unitGraph,
        roles: { ...roles, author: 'observer' },
        requiredDeliverables: ['done'],
        readOnlyNodes,
      });
      expect(masked).toContain('Required deliverable done has a driver-free path');
      expect(validateRoleContract({
        graph: unitGraph,
        roles: { ...roles, implement: 'driver' },
        requiredDeliverables: ['done'],
        readOnlyNodes,
      })).toContain('Read-only node implement cannot claim role driver');
    }
  });

  test('protects recipe: none and tools: none nodes from claiming role driver', () => {
    for (const form of FORMS) {
      const tampered = changed('graphs/journey/units/author/author.yaml', 'done', n => { n.role = 'driver'; }, form);
      expect(validateUnitRoleDeclarations(tampered, ['done'], { observationOnly: true })).toEqual([
        'Read-only node done cannot claim role driver',
      ]);
      expect(validateUnitRoleDeclarations(tampered, ['done'])).toContain('Read-only node done cannot claim role driver');
      // A node WITH an implementation recipe but `tools: none` is still read-only and cannot claim driver.
      const toolsNone = changed('graphs/journey/units/author/author.yaml', 'observe', n => { n.role = 'driver'; n.contract!.tools = 'none'; }, form);
      expect(readUnitRoleDeclarations(toolsNone).readOnlyNodes.observe).toBe(true);
      expect(validateUnitRoleDeclarations(toolsNone, ['done'])).toContain('Read-only node observe cannot claim role driver');
    }
  });

  test('accepts explicit non-driver roles on green and pr journey units while rejecting driver mislabeling', () => {
    for (const form of FORMS) {
      for (const relPath of ['graphs/journey/units/green/green.yaml', 'graphs/journey/units/pr/pr.yaml'] as const) {
        const yaml = ours(relPath, form);
        const { graph: unitGraph, roles, readOnlyNodes } = readUnitRoleDeclarations(yaml);
        const readOnlyKeys = Object.keys(readOnlyNodes);
        expect(readOnlyKeys.length).toBeGreaterThan(0);
        expect(Object.values(roles).every((role) => role === 'observer')).toBe(true);
        expect(validateUnitRoleDeclarations(yaml, ['done'], { observationOnly: true })).toEqual([]);
        expect(validateRoleContract({
          graph: unitGraph,
          roles: { ...roles, [readOnlyKeys[0]!]: 'driver' },
          requiredDeliverables: ['done'],
          observationOnly: true,
          readOnlyNodes,
        })).toEqual([`Read-only node ${readOnlyKeys[0]} cannot claim role driver`]);
      }
    }
  });

  test('accepts explicit observer roles for read-only entry and dispatch-pod units without treating observation as driving', () => {
    for (const form of FORMS) {
      for (const relPath of ['graphs/units/entry/entry.yaml', 'graphs/units/dispatch-pod/dispatch-pod.yaml'] as const) {
        const yaml = ours(relPath, form);
        const { graph: unitGraph, roles, readOnlyNodes } = readUnitRoleDeclarations(yaml);
        expect(Object.keys(readOnlyNodes).length).toBeGreaterThan(0);
        expect(Object.values(roles).every((role) => role === 'observer')).toBe(true);
        expect(validateUnitRoleDeclarations(yaml, ['done'], { observationOnly: true })).toEqual([]);
        expect(validateRoleContract({
          graph: unitGraph,
          roles: { ...roles, [Object.keys(readOnlyNodes)[0]!]: 'driver' },
          requiredDeliverables: ['done'],
          observationOnly: true,
          readOnlyNodes,
        })).toEqual([`Read-only node ${Object.keys(readOnlyNodes)[0]} cannot claim role driver`]);
      }
    }
  });

  test('fails closed on unreachable deliverables or missing roles in observationOnly mode', () => {
    for (const form of FORMS) {
      const yaml = ours('graphs/units/entry/entry.yaml', form);
      const { graph: entryGraph, roles, readOnlyNodes } = readUnitRoleDeclarations(yaml);
      expect(validateRoleContract({
        graph: entryGraph,
        roles: { ...roles, queue: undefined },
        requiredDeliverables: ['done', 'missing-exit'],
        observationOnly: true,
        readOnlyNodes,
      })).toEqual([
        'Node queue is missing a role',
        'Required deliverable missing-exit is unreachable',
      ]);
    }
  });

  test('fails closed on invalid YAML or broken Weave graph', () => {
    expect(() => readUnitRoleDeclarations('')).toThrow('Invalid graph YAML:');
    expect(() => readUnitRoleDeclarations(':::')).toThrow('Invalid graph YAML:');
    expect(() => readUnitRoleDeclarations('apiVersion: elanous.dev/graph/v2\ngraph:\n  id: broken\n')).toThrow('Invalid graph YAML:');
  });
});
