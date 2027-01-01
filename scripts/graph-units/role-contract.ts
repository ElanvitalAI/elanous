import { parse } from 'yaml';
import { isWeave, lowerGraphFile } from '../../src/graph-v2/graph-document.js';
import { edgeMapOf, parseGraphTemplateYaml, type GraphTemplateSpec } from '../../src/self-implement/graph-yaml.js';

/** Roles are supplied separately because the graph parser does not retain a node role. */
export interface RoleContractInput {
  readonly graph: GraphTemplateSpec;
  readonly roles: Readonly<Record<string, string | undefined>>;
  /** Node IDs at which a required deliverable is produced. */
  readonly requiredDeliverables: readonly string[];
  /** True for read-only observation units whose nodes truthfully declare non-driver roles (`observer` or `verifier`). */
  readonly observationOnly?: boolean;
  /** Nodes whose contract restricts tools to read-only observation; cannot truthfully claim `driver`. */
  readonly readOnlyNodes?: Readonly<Record<string, boolean>>;
}

function isValidRole(role: string): role is 'driver' | 'observer' | 'verifier' {
  return role === 'driver' || role === 'observer' || role === 'verifier';
}

export function validateRoleContract({
  graph,
  roles,
  requiredDeliverables,
  observationOnly = false,
  readOnlyNodes = {},
}: RoleContractInput): string[] {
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
    else if (!isValidRole(role)) errors.push(`Node ${node.nodeId} has invalid role ${role}`);
    else if (role === 'driver' && readOnlyNodes[node.nodeId]) {
      errors.push(`Read-only node ${node.nodeId} cannot claim role driver`);
    } else if (role === 'driver' && observationOnly) {
      errors.push(`Observation-only node ${node.nodeId} cannot claim role driver`);
    }
  }
  for (const id of Object.keys(roles)) {
    if (!nodes.has(id)) errors.push(`Role references unknown node ${id}`);
  }
  const reachable = walk([graph.entryNode]);
  if (observationOnly) {
    for (const id of requiredDeliverables) {
      if (!nodes.has(id) || !reachable.has(id)) errors.push(`Required deliverable ${id} is unreachable`);
    }
    return errors;
  }
  const drivers = graph.nodes.filter(node => roles[node.nodeId] === 'driver');
  const withoutDriver = walk([graph.entryNode], true);
  for (const node of graph.nodes) {
    const role = roles[node.nodeId];
    if ((role === 'observer' || role === 'verifier') && !drivers.some(driver =>
      reachable.has(driver.nodeId) && driver.nodeId !== node.nodeId && walk([driver.nodeId]).has(node.nodeId))) {
      errors.push(`${role === 'observer' ? 'Observer' : 'Verifier'} ${node.nodeId} has no upstream driver`);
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

export interface ParsedUnitRoleDeclarations {
  readonly graph: GraphTemplateSpec;
  readonly roles: Record<string, string | undefined>;
  readonly readOnlyNodes: Record<string, boolean>;
}

/** Extracts parsed graph spec, declared `node.role` values, and read-only/no-impl markers from unit YAML. */
export function readUnitRoleDeclarations(yamlText: string, file = '<inline>'): ParsedUnitRoleDeclarations {
  let parsedYaml: unknown;
  try {
    parsedYaml = parse(yamlText);
  } catch {
    parsedYaml = undefined;
  }
  const lowered = isWeave(parsedYaml) ? lowerGraphFile(yamlText, file, { justToShow: true }) : undefined;
  const parsed = lowered ?? parseGraphTemplateYaml(yamlText, file);
  if (!parsed.template || parsed.errors.length > 0) {
    throw new Error(`Invalid graph YAML: ${parsed.errors.map(e => `${e.path}: ${e.message}`).join('; ')}`);
  }
  const raw = (lowered ? lowered.oldForm : parsedYaml) as {
    nodes?: Array<{ node_id?: unknown; role?: unknown; recipe?: unknown; contract?: { tools?: unknown } }>;
  } | null;
  const roles: Record<string, string | undefined> = {};
  const readOnlyNodes: Record<string, boolean> = {};
  for (const node of raw?.nodes ?? []) {
    if (typeof node?.node_id !== 'string') continue;
    roles[node.node_id] = typeof node.role === 'string' ? node.role : undefined;
    const readOnlyTools = node.contract?.tools === 'read-only' || node.contract?.tools === 'none';
    const noImplRecipe = node.recipe === undefined || node.recipe === null || node.recipe === 'none';
    if (readOnlyTools || noImplRecipe) readOnlyNodes[node.node_id] = true;
  }
  return { graph: parsed.template, roles, readOnlyNodes };
}

/** Validates explicit node role declarations from unit YAML against its executable read-only/driver behavior. */
export function validateUnitRoleDeclarations(
  yamlText: string,
  requiredDeliverables: readonly string[],
  options: { readonly observationOnly?: boolean; readonly file?: string } = {},
): string[] {
  const { graph, roles, readOnlyNodes } = readUnitRoleDeclarations(yamlText, options.file);
  return validateRoleContract({
    graph,
    roles,
    requiredDeliverables,
    observationOnly: options.observationOnly,
    readOnlyNodes,
  });
}
