import { describe, expect, test } from 'bun:test';
import type { GraphTemplateSpec } from '../../src/self-implement/graph-yaml.js';
import { validateRoleContract } from './role-contract.js';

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
});
