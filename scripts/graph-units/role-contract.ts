import { edgeMapOf, type GraphTemplateSpec } from '../../src/self-implement/graph-yaml.js';

/** Roles are supplied separately because the graph parser does not retain a node role. */
export interface RoleContractInput {
  readonly graph: GraphTemplateSpec;
  readonly roles: Readonly<Record<string, string | undefined>>;
  /** Node IDs at which a required deliverable is produced. */
  readonly requiredDeliverables: readonly string[];
}

export function validateRoleContract({ graph, roles, requiredDeliverables }: RoleContractInput): string[] {
  const errors: string[] = [];
  const nodes = new Set(graph.nodes.map(node => node.nodeId));
  const edges = edgeMapOf(graph);
  const walk = (starts: readonly string[], stopAtDriver = false): Set<string> => {
    const seen = new Set<string>();
    const pending = [...starts];
    while (pending.length) {
      const id = pending.pop()!;
      if (seen.has(id) || !nodes.has(id) || (stopAtDriver && roles[id] === 'driver')) continue;
      seen.add(id);
      pending.push(...(edges[id] ?? []));
    }
    return seen;
  };
  for (const node of graph.nodes) {
    const role = roles[node.nodeId];
    if (role === undefined || role === '') errors.push(`Node ${node.nodeId} is missing a role`);
    else if (role !== 'driver' && role !== 'observer') errors.push(`Node ${node.nodeId} has invalid role ${role}`);
  }
  for (const id of Object.keys(roles)) {
    if (!nodes.has(id)) errors.push(`Role references unknown node ${id}`);
  }
  const reachable = walk([graph.entryNode]);
  const drivers = graph.nodes.filter(node => roles[node.nodeId] === 'driver');
  const withoutDriver = walk([graph.entryNode], true);
  for (const node of graph.nodes) {
    if (roles[node.nodeId] === 'observer' && !drivers.some(driver =>
      reachable.has(driver.nodeId) && driver.nodeId !== node.nodeId && walk([driver.nodeId]).has(node.nodeId))) {
      errors.push(`Observer ${node.nodeId} has no upstream driver`);
    }
  }
  for (const id of requiredDeliverables) {
    if (!nodes.has(id) || !reachable.has(id)) errors.push(`Required deliverable ${id} is unreachable`);
    else if (withoutDriver.has(id)) errors.push(`Required deliverable ${id} has a driver-free path`);
  }
  for (const driver of drivers) {
    if (!reachable.has(driver.nodeId) || !requiredDeliverables.some(id => walk([driver.nodeId]).has(id))) {
      errors.push(`Driver ${driver.nodeId} is disconnected from a required deliverable path`);
    }
  }
  return errors;
}
