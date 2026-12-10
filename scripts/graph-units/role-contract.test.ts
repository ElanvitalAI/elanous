import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { GraphTemplateSpec } from '../../src/self-implement/graph-yaml.js';
import { readUnitRoleDeclarations, validateRoleContract, validateUnitRoleDeclarations } from './role-contract.js';

function graph(ids: string[], edges: Array<{ from: string; to?: string; map?: Record<string, string> }>): GraphTemplateSpec {
  return { entryNode: ids[0], nodes: ids.map(nodeId => ({ nodeId })), edges } as unknown as GraphTemplateSpec;
}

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

  test('accepts explicit non-driver roles on green and pr journey units while rejecting driver mislabeling', () => {
    for (const relPath of ['graphs/journey/units/green/green.yaml', 'graphs/journey/units/pr/pr.yaml'] as const) {
      const yaml = readFileSync(new URL(`../../${relPath}`, import.meta.url), 'utf8');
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
  });

  test('accepts explicit observer roles for read-only entry and dispatch-pod units without treating observation as driving', () => {
    for (const relPath of ['graphs/units/entry/entry.yaml', 'graphs/units/dispatch-pod/dispatch-pod.yaml'] as const) {
      const yaml = readFileSync(new URL(`../../${relPath}`, import.meta.url), 'utf8');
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
  });

  test('fails closed on unreachable deliverables or missing roles in observationOnly mode', () => {
    const yaml = readFileSync(new URL('../../graphs/units/entry/entry.yaml', import.meta.url), 'utf8');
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
  });
});
