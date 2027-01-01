import { oldFormCarryPolicy } from './old-form-carry-policy.js';
import { parseBrowserPort } from './browser-profile-port.js';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { isExternalEffect, loadWeaveCaptainPolicy } from '../kit/elan-organ/weave-supervisor.js';
import { HARNESS_CORE_KINDS } from '../graph-kinds/registry.js';
import { resolveGraphUnit } from '../self-implement/graph-unit-resolver.js';
import { BUILTIN_CAPABILITIES, BUILTIN_OUTCOMES, BUILTIN_VERBS } from './vocab-registry.js';

export const GRAPH_V2_SCHEMA_API_VERSION = 'elanous.dev/graph-schema/v2' as const;
export const GRAPH_V2_TARGET_API_VERSION = 'elanous.dev/graph/v2' as const;

export const DEFAULT_GRAPH_V2_SCHEMA_PATH = resolve(
  import.meta.dir,
  '../../graphs/_schema/graph.v2.schema.yaml',
);

export const DEFAULT_RELEASE_GRAPH_SCHEMA_PATH = resolve(
  import.meta.dir,
  '../../graphs/release/release-graph.schema.yaml',
);

export interface OwnGraphFields {
  readonly graph: readonly string[];
  readonly loop: readonly string[];
  readonly node: readonly string[];
  readonly edge: readonly string[];
}

export interface GraphV2Schema {
  readonly apiVersion: string;
  readonly targetApiVersion: string;
  readonly topLevelFields: {
    readonly required: readonly string[];
    readonly optional: readonly string[];
  };
  readonly graphFields: {
    readonly required: readonly string[];
    readonly optional: readonly string[];
    readonly layers: readonly string[];
  };
  readonly capLevels: readonly string[];
  readonly loopFields: readonly string[];
  /** Words that only a graph of our own may write: the runner takes `runnerFields`, our other tools read `readerFields` from the file. */
  readonly runnerFields: OwnGraphFields;
  readonly readerFields: OwnGraphFields;
  readonly loopBudgetFields: readonly string[];
  readonly nodeFields: {
    readonly required: readonly string[];
    readonly optional: readonly string[];
  };
  readonly edgeFields: {
    readonly required: readonly string[];
    readonly optional: readonly string[];
    readonly triggers: readonly string[];
  };
  readonly nodeKinds: readonly string[];
  readonly builtinVerbs: readonly string[];
  readonly builtinCapabilities: readonly string[];
  readonly builtinOutcomes: readonly string[];
  readonly memoryActions: readonly string[];
  readonly releaseCompat: {
    readonly requiredGraphFields: readonly string[];
    readonly nodeKinds: readonly string[];
    readonly edgeTriggers: readonly string[];
    readonly terminalStates: readonly string[];
    readonly recipePrefixes: readonly string[];
  };
}

export interface GraphV2SchemaValidationIssue {
  readonly path: string;
  readonly message: string;
}

export interface GraphV2SchemaValidationResult {
  readonly ok: boolean;
  readonly issues: readonly GraphV2SchemaValidationIssue[];
}

export interface SchemaParserParityReport {
  readonly ok: boolean;
  readonly mismatches: readonly string[];
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asStringList(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((v) => typeof v === 'string' && v.trim().length > 0)) {
    throw new Error(`graph.v2.schema.yaml invalid string list: ${field}`);
  }
  return Object.freeze(value.map((v) => v.trim()));
}

function ownGraphFields(value: unknown, section: string): OwnGraphFields {
  const fields = asRecord(value);
  return Object.freeze({ graph: asStringList(fields?.graph, `${section}.graph`), loop: asStringList(fields?.loop, `${section}.loop`),
    node: asStringList(fields?.node, `${section}.node`), edge: asStringList(fields?.edge, `${section}.edge`) });
}

export function parseGraphV2Schema(raw: unknown): GraphV2Schema {
  const doc = asRecord(raw);
  if (!doc || doc.apiVersion !== GRAPH_V2_SCHEMA_API_VERSION || doc.targetApiVersion !== GRAPH_V2_TARGET_API_VERSION) {
    throw new Error('graph.v2.schema.yaml invalid apiVersion or targetApiVersion');
  }
  const top = asRecord(doc.topLevelFields);
  const graphFields = asRecord(doc.graphFields);
  const nodeFields = asRecord(doc.nodeFields);
  const edgeFields = asRecord(doc.edgeFields);
  const releaseCompat = asRecord(doc.releaseCompat);
  if (!top || !graphFields || !nodeFields || !edgeFields || !releaseCompat) {
    throw new Error('graph.v2.schema.yaml missing required section');
  }

  const readers = ownGraphFields(doc.readerFields, 'readerFields');
  return Object.freeze({
    apiVersion: doc.apiVersion,
    targetApiVersion: doc.targetApiVersion,
    topLevelFields: Object.freeze({
      required: asStringList(top.required, 'topLevelFields.required'),
      optional: asStringList(top.optional, 'topLevelFields.optional'),
    }),
    graphFields: Object.freeze({
      required: asStringList(graphFields.required, 'graphFields.required'),
      optional: asStringList(graphFields.optional, 'graphFields.optional'),
      layers: asStringList(graphFields.layers, 'graphFields.layers'),
    }),
    capLevels: asStringList(doc.capLevels, 'capLevels'),
    loopFields: asStringList(doc.loopFields, 'loopFields'),
    runnerFields: ownGraphFields(doc.runnerFields, 'runnerFields'),
    readerFields: Object.freeze({ ...readers,
      graph: Object.freeze([...readers.graph, ...oldFormCarryPolicy.readerGraphFields]),
      node: Object.freeze([...readers.node, 'legacy_literal_input']),
    }),
    loopBudgetFields: asStringList(doc.loopBudgetFields, 'loopBudgetFields'),
    nodeFields: Object.freeze({
      required: asStringList(nodeFields.required, 'nodeFields.required'),
      optional: asStringList(nodeFields.optional, 'nodeFields.optional'),
    }),
    edgeFields: Object.freeze({
      required: asStringList(edgeFields.required, 'edgeFields.required'),
      optional: asStringList(edgeFields.optional, 'edgeFields.optional'),
      triggers: asStringList(edgeFields.triggers, 'edgeFields.triggers'),
    }),
    nodeKinds: asStringList(doc.nodeKinds, 'nodeKinds'),
    builtinVerbs: asStringList(doc.builtinVerbs, 'builtinVerbs'),
    builtinCapabilities: asStringList(doc.builtinCapabilities, 'builtinCapabilities'),
    builtinOutcomes: asStringList(doc.builtinOutcomes, 'builtinOutcomes'),
    memoryActions: asStringList(doc.memoryActions, 'memoryActions'),
    releaseCompat: Object.freeze({
      requiredGraphFields: asStringList(releaseCompat.requiredGraphFields, 'releaseCompat.requiredGraphFields'),
      nodeKinds: asStringList(releaseCompat.nodeKinds, 'releaseCompat.nodeKinds'),
      edgeTriggers: asStringList(releaseCompat.edgeTriggers, 'releaseCompat.edgeTriggers'),
      terminalStates: asStringList(releaseCompat.terminalStates, 'releaseCompat.terminalStates'),
      recipePrefixes: asStringList(releaseCompat.recipePrefixes, 'releaseCompat.recipePrefixes'),
    }),
  });
}

let cachedSchema: GraphV2Schema | undefined;

export function loadGraphV2Schema(schemaPath: string = DEFAULT_GRAPH_V2_SCHEMA_PATH): GraphV2Schema {
  if (schemaPath === DEFAULT_GRAPH_V2_SCHEMA_PATH && cachedSchema) return cachedSchema;
  const parsed = parseGraphV2Schema(parseYaml(readFileSync(schemaPath, 'utf8')));
  if (schemaPath === DEFAULT_GRAPH_V2_SCHEMA_PATH) cachedSchema = parsed;
  return parsed;
}

function isKnownNodeType(nodeType: string, schema: GraphV2Schema): boolean {
  if (schema.nodeKinds.includes(nodeType)) return true;
  if (schema.builtinVerbs.includes(nodeType)) return true;
  if (schema.builtinCapabilities.includes(nodeType)) return true;
  if (nodeType.startsWith('memory.')) {
    const action = nodeType.slice('memory.'.length);
    return schema.memoryActions.includes(action);
  }
  return false;
}

/** Validate a graph-v2 YAML source against the canonical declarative schema. */
export function validateGraphV2AgainstSchema(
  sourceYaml: string,
  schema: GraphV2Schema = loadGraphV2Schema(),
): GraphV2SchemaValidationResult {
  const issues: GraphV2SchemaValidationIssue[] = [];
  let raw: unknown;
  try {
    raw = parseYaml(sourceYaml);
  } catch (error) {
    return {
      ok: false,
      issues: [{ path: '<root>', message: `YAML parse error: ${error instanceof Error ? error.message : String(error)}` }],
    };
  }
  const doc = asRecord(raw);
  if (!doc) {
    return { ok: false, issues: [{ path: '<root>', message: 'document root must be a YAML map' }] };
  }

  for (const req of schema.topLevelFields.required) {
    if (doc[req] === undefined) {
      issues.push({ path: req, message: `missing required top-level field '${req}'` });
    }
  }
  if (doc.apiVersion !== schema.targetApiVersion) {
    issues.push({ path: 'apiVersion', message: `apiVersion must be '${schema.targetApiVersion}'` });
  }
  if (doc.cap !== undefined && !schema.capLevels.includes(String(doc.cap))) {
    issues.push({ path: 'cap', message: `cap must be one of ${schema.capLevels.join('|')}` });
  }

  const head = asRecord(doc.graph);
  if (!head) {
    issues.push({ path: 'graph', message: 'graph must be a map' });
  } else {
    for (const req of schema.graphFields.required) {
      if (typeof head[req] !== 'string' || !(head[req] as string).trim()) {
        issues.push({ path: `graph.${req}`, message: `missing required graph.${req}` });
      }
    }
    if (head.layer !== undefined && !schema.graphFields.layers.includes(String(head.layer))) {
      issues.push({ path: 'graph.layer', message: `graph.layer must be one of ${schema.graphFields.layers.join('|')}` });
    }
  }

  if (!Array.isArray(doc.nodes) || doc.nodes.length === 0) {
    issues.push({ path: 'nodes', message: 'nodes must be a non-empty list' });
  } else {
    for (const [idx, item] of doc.nodes.entries()) {
      const node = asRecord(item);
      if (!node || typeof node.id !== 'string' || !node.id.trim()) {
        issues.push({ path: `nodes[${idx}].id`, message: 'node.id is required' });
        continue;
      }
      if (node.irreversible !== undefined && typeof node.irreversible !== 'boolean') {
        issues.push({ path: `nodes[${idx}].irreversible`, message: 'node.irreversible must be a boolean' });
      }
      if (node.browser !== undefined) {
        const parsed = parseBrowserPort(node.browser);
        if (!parsed.port) issues.push({ path: `nodes[${idx}].browser`, message: parsed.error ?? 'invalid browser port' });
      }
      if (node.cap !== undefined && !schema.capLevels.includes(String(node.cap))) {
        issues.push({ path: `nodes[${idx}].cap`, message: `node.cap must be one of ${schema.capLevels.join('|')}` });
      }
      if (node.call === undefined) {
        if (typeof node.type !== 'string' || !isKnownNodeType(node.type, schema)) {
          issues.push({ path: `nodes[${idx}].type`, message: `unknown node.type '${String(node.type)}'` });
        }
      }
    }
  }

  if (!Array.isArray(doc.edges) || doc.edges.length === 0) {
    issues.push({ path: 'edges', message: 'edges must be a non-empty list' });
  } else {
    for (const [idx, item] of doc.edges.entries()) {
      const edge = asRecord(item);
      if (!edge || typeof edge.from !== 'string' || !edge.from.trim()) {
        issues.push({ path: `edges[${idx}].from`, message: 'edge.from is required' });
      }
    }
  }

  return { ok: issues.length === 0, issues };
}

/** Apply policy is separate from schema validation so stored graphs can still be read and repaired. */
export function lintWeaveHumanDoors(sourceYaml: string): readonly GraphV2SchemaValidationIssue[] {
  let doc: Record<string, unknown> | undefined;
  try { doc = asRecord(parseYaml(sourceYaml)); }
  catch { return []; } // The schema check reports malformed YAML.
  if (!doc || !Array.isArray(doc.nodes) || !Array.isArray(doc.edges)) return [];

  const nodes = new Map<string, Record<string, unknown>>();
  for (const raw of doc.nodes) {
    const node = asRecord(raw);
    if (node && typeof node.id === 'string') nodes.set(node.id, node);
  }
  const outgoing = new Map<string, Array<{ to: string; outcome?: string }>>();
  for (const raw of doc.edges) {
    const edge = asRecord(raw);
    if (!edge || typeof edge.from !== 'string') continue;
    const exits = outgoing.get(edge.from) ?? [];
    if (typeof edge.to === 'string') exits.push({ to: edge.to });
    else for (const [outcome, to] of Object.entries(asRecord(edge.map) ?? {})) {
      if (typeof to === 'string') exits.push({ to, outcome });
    }
    outgoing.set(edge.from, exits);
  }

  const policy = loadWeaveCaptainPolicy();
  const violations = new Map<string, GraphV2SchemaValidationIssue>();
  const pending: Array<{ id: string; verified: boolean }> = [];
  if (typeof doc.entry === 'string') pending.push({ id: doc.entry, verified: false });
  // An organ's own human.needed exit is not a person node on the parent weave.
  for (const [id, node] of nodes) {
    if (typeof node.call === 'string' && node.call.startsWith('organ:')) pending.push({ id, verified: false });
  }
  const terminal = new Set(Array.isArray(doc.terminal) ? doc.terminal : []);
  const seen = new Map<string, Set<boolean>>();
  while (pending.length) {
    const { id, verified } = pending.pop()!;
    const node = nodes.get(id);
    if (!node) continue;
    const visits = seen.get(id) ?? new Set<boolean>();
    if (visits.has(verified)) continue;
    visits.add(verified);
    seen.set(id, visits);

    const input = asRecord(node.with);
    const call = typeof node.call === 'string' ? node.call : undefined;
    const type = call?.startsWith('verb-execute@') ? 'execute' : typeof node.type === 'string' ? node.type : '';
    const external = [node, input].some(fields => isExternalEffect({
      id, type, to: String(fields?.to ?? input?.to ?? node.to ?? ''),
      scope: String(fields?.scope ?? ''),
    }, policy));
    const context = asRecord(input?.context);
    const action = context?.action ?? input?.ask;
    const autoLand = (input?.context === undefined || context !== undefined)
      && (action === undefined || action === 'land') && type === 'execute' && (!call || call.startsWith('verb-execute@'))
      && (input?.action ?? node.action) === 'land' && (input?.auto ?? node.auto) === true;
    if (external && !(autoLand && verified)) {
      violations.set(id, {
        path: `nodes.${id}`,
        message: `node ${id}: ${type} requires human approval on every path${autoLand ? ' or a successful same-head verification before auto landing' : ''}`,
      });
    }

    if (terminal.has(id)) continue;
    const options = asRecord(node.hitl)?.options;
    const approval = type === 'hitl' && !call && Array.isArray(options)
      ? options.map(asRecord).find(option => option?.key === 'y' && option.default !== true)?.exit
      : undefined;
    const sameHead = type === 'verify' && !call && (input?.gate ?? node.gate) === 'same-head';
    for (const { to, outcome } of outgoing.get(id) ?? []) {
      if (typeof approval === 'string' && outcome === approval) continue;
      pending.push({ id: to, verified: sameHead ? outcome === 'done' : verified && !external });
    }
  }
  return [...violations.values()];
}

function setDiff(a: Iterable<string>, b: Iterable<string>): readonly string[] {
  const bSet = new Set(b);
  return [...a].filter((item) => !bSet.has(item)).sort();
}

/**
 * Verify schema == parser parity across HARNESS_CORE_KINDS, BUILTIN_VERBS,
 * BUILTIN_CAPABILITIES, BUILTIN_OUTCOMES, and release-graph.schema.yaml superset.
 */
export function checkSchemaParserParity(
  schema: GraphV2Schema = loadGraphV2Schema(),
  releaseSchemaPath: string = DEFAULT_RELEASE_GRAPH_SCHEMA_PATH,
): SchemaParserParityReport {
  const mismatches: string[] = [];

  for (const missing of setDiff(HARNESS_CORE_KINDS, schema.nodeKinds)) {
    mismatches.push(`schema.nodeKinds missing runtime core kind: ${missing}`);
  }
  for (const extra of setDiff(schema.nodeKinds, HARNESS_CORE_KINDS)) {
    mismatches.push(`schema.nodeKinds has unknown kind not in HARNESS_CORE_KINDS: ${extra}`);
  }
  for (const missing of setDiff(BUILTIN_VERBS, schema.builtinVerbs)) {
    mismatches.push(`schema.builtinVerbs missing runtime verb: ${missing}`);
  }
  for (const extra of setDiff(schema.builtinVerbs, BUILTIN_VERBS)) {
    mismatches.push(`schema.builtinVerbs has extra verb: ${extra}`);
  }
  for (const missing of setDiff(BUILTIN_CAPABILITIES, schema.builtinCapabilities)) {
    mismatches.push(`schema.builtinCapabilities missing runtime capability: ${missing}`);
  }
  for (const extra of setDiff(schema.builtinCapabilities, BUILTIN_CAPABILITIES)) {
    mismatches.push(`schema.builtinCapabilities has extra capability: ${extra}`);
  }
  for (const missing of setDiff(BUILTIN_OUTCOMES, schema.builtinOutcomes)) {
    mismatches.push(`schema.builtinOutcomes missing runtime outcome: ${missing}`);
  }
  for (const extra of setDiff(schema.builtinOutcomes, BUILTIN_OUTCOMES)) {
    mismatches.push(`schema.builtinOutcomes has extra outcome: ${extra}`);
  }

  const releaseDoc = asRecord(parseYaml(readFileSync(releaseSchemaPath, 'utf8')));
  if (!releaseDoc) {
    mismatches.push('release-graph.schema.yaml could not be parsed');
  } else {
    for (const key of ['requiredGraphFields', 'nodeKinds', 'edgeTriggers', 'terminalStates', 'recipePrefixes'] as const) {
      const expected = Array.isArray(releaseDoc[key]) ? (releaseDoc[key] as string[]) : [];
      for (const item of setDiff(expected, schema.releaseCompat[key])) {
        mismatches.push(`schema.releaseCompat.${key} missing release-graph field: ${item}`);
      }
    }
    const releaseKinds = Array.isArray(releaseDoc.nodeKinds) ? (releaseDoc.nodeKinds as string[]) : [];
    for (const kind of setDiff(releaseKinds, schema.nodeKinds)) {
      mismatches.push(`schema.nodeKinds does not subsume release-graph kind: ${kind}`);
    }
  }

  return { ok: mismatches.length === 0, mismatches };
}

export interface GeneratedGraphV2SampleOptions {
  readonly id: string;
  readonly layer: 'flow' | 'unit';
  readonly nodeType: string;
  readonly cap?: string;
}

const verbExitsCache = new Map<string, readonly string[]>();

/** Generate a valid v2 graph YAML directly from schema vocabulary for parser==schema parity tests. */
export function generateSchemaSampleGraphYaml(
  options: GeneratedGraphV2SampleOptions,
  schema: GraphV2Schema = loadGraphV2Schema(),
): string {
  const stepNodeId = `step_${options.id.replace(/[^a-zA-Z0-9]/g, '_')}`;
  const doneNodeId = 'done';
  const node: Record<string, unknown> = {
    id: stepNodeId,
    type: options.nodeType,
  };
  const extraNodes: Record<string, unknown>[] = [];
  const edges: Record<string, unknown>[] = [];
  let primaryEdge: Record<string, unknown> = { from: stepNodeId, to: doneNodeId };

  if (schema.builtinVerbs.includes(options.nodeType)) {
    node.budget = { inner_steps: 1 };
    let exits = verbExitsCache.get(options.nodeType);
    if (!exits) {
      try {
        const unit = resolveGraphUnit(`verb-${options.nodeType}@^1`, join(process.cwd(), 'graph-v2-schema.yaml'));
        exits = Object.freeze([...(unit.template.unit?.exits ?? [])]);
      } catch {
        exits = Object.freeze([]);
      }
      verbExitsCache.set(options.nodeType, exits);
    }
    if (exits.length > 0) {
      primaryEdge = {
        from: stepNodeId,
        on: 'outcome',
        map: Object.fromEntries(exits.map((ex) => [ex, doneNodeId])),
      };
    }
  } else if (schema.builtinCapabilities.includes(options.nodeType)) {
    if (options.nodeType === 'store') {
      node.with = { op: 'read' };
    } else {
      node.requires = `${options.nodeType}.run@1`;
    }
  } else if (options.nodeType === 'memory.read') {
    node.memory = { read: ['instance'] };
  } else if (options.nodeType === 'memory.write') {
    node.memory = { write: 'instance' };
  } else if (options.nodeType === 'memory.promote') {
    const valNodeId = `val_${options.id.replace(/[^a-zA-Z0-9]/g, '_')}`;
    extraNodes.push({ id: valNodeId, type: 'gate' });
    node.memory = { promote: { to: 'template', validationNode: valNodeId } };
    edges.push({ from: valNodeId, to: stepNodeId });
  } else if (options.nodeType === 'hitl') {
    node.hitl = {
      options: [
        { key: 'y', exit: 'approved' },
        { key: 'N', exit: 'rejected', default: true },
      ],
    };
    primaryEdge = { from: stepNodeId, on: 'outcome', map: { approved: doneNodeId, rejected: doneNodeId } };
  } else if (options.nodeType === 'subgraph') {
    node.call = 'unit-sample@^1';
    node.budget = { inner_steps: 1 };
  }

  edges.push(primaryEdge);
  const entry = extraNodes.length > 0 ? String(extraNodes[0]!.id) : stepNodeId;

  const doc: Record<string, unknown> = {
    apiVersion: schema.targetApiVersion,
    graph: {
      id: options.id,
      version: '1.0.0',
      layer: options.layer,
      purpose: `Generated parity check for ${options.nodeType}`,
    },
    ...(options.cap ? { cap: options.cap } : {}),
    entry,
    terminal: [doneNodeId],
    nodes: [...extraNodes, node],
    edges,
  };
  return stringifyYaml(doc);
}
