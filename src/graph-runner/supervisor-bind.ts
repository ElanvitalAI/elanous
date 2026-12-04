import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { evaluateOverlayCondition } from '../self-implement/graph-overlay-condition.js';
import type { GraphSupervisorSpec, GraphTemplateSpec } from '../self-implement/graph-yaml.js';

export type SupervisorRole = GraphSupervisorSpec['role'];
export type SupervisorAuthority = GraphSupervisorSpec['authority'][number];

export interface SupervisorBindPolicy {
  readonly version: number;
  readonly rolePrecedence: readonly SupervisorRole[];
  readonly defaultSupervisors: readonly GraphSupervisorSpec[];
}

export interface FrozenSupervisorBinding {
  readonly ref: GraphSupervisorSpec['ref'];
  readonly role: SupervisorRole;
  readonly scope: GraphSupervisorSpec['scope'];
  readonly authority: readonly SupervisorAuthority[];
  readonly requires: readonly string[];
  readonly params?: Readonly<Record<string, unknown>>;
  readonly when?: string;
  readonly origin: 'node' | 'graph' | 'default';
  readonly order: number;
  readonly active: boolean;
}

export interface FrozenRunSupervisorBindings {
  readonly graphId: string;
  readonly runId: string;
  readonly digest: string;
  readonly appliedDefaults: boolean;
  readonly graphBindings: readonly FrozenSupervisorBinding[];
  readonly nodeBindings: Readonly<Record<string, readonly FrozenSupervisorBinding[]>>;
}

export interface SupervisorConflictResolution {
  readonly resolved: boolean;
  readonly winner?: FrozenSupervisorBinding;
  readonly ruleApplied?: 'rule-1-node-scope' | 'rule-2-role-precedence' | 'rule-3-declared-order' | 'rule-4-frozen-immutability';
  readonly eligible: readonly FrozenSupervisorBinding[];
  readonly reason?: string;
}

const DEFAULT_POLICY_PATH = resolve(
  import.meta.dir,
  '../../graphs/policies/graph-supervisor-bind.yaml',
);

const ALLOWED_ROLES = new Set<SupervisorRole>(['primary', 'healer', 'observer']);

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      deepFreeze(child);
    }
  }
  return value;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function parseSupervisorBindPolicy(raw: unknown): SupervisorBindPolicy {
  const doc = asRecord(raw);
  if (!doc || typeof doc.version !== 'number' || !Number.isInteger(doc.version) || doc.version <= 0) {
    throw new Error('graph-supervisor-bind policy invalid version');
  }
  if (
    !Array.isArray(doc.role_precedence)
    || doc.role_precedence.length === 0
    || !doc.role_precedence.every((r) => typeof r === 'string' && ALLOWED_ROLES.has(r as SupervisorRole))
  ) {
    throw new Error('graph-supervisor-bind policy invalid role_precedence');
  }
  if (!Array.isArray(doc.default_supervisors) || doc.default_supervisors.length === 0) {
    throw new Error('graph-supervisor-bind policy invalid default_supervisors');
  }
  const defaults: GraphSupervisorSpec[] = [];
  for (const item of doc.default_supervisors) {
    const rec = asRecord(item);
    if (
      !rec
      || typeof rec.ref !== 'string'
      || !/^loop:[a-z][a-z0-9-]*@[1-9]\d*$/.test(rec.ref)
      || typeof rec.role !== 'string'
      || !ALLOWED_ROLES.has(rec.role as SupervisorRole)
      || (rec.scope !== 'run' && rec.scope !== 'template')
      || !Array.isArray(rec.authority)
      || rec.authority.length === 0
    ) {
      throw new Error('graph-supervisor-bind policy invalid default_supervisors entry');
    }
    defaults.push({
      ref: rec.ref as GraphSupervisorSpec['ref'],
      role: rec.role as SupervisorRole,
      scope: rec.scope,
      authority: [...(rec.authority as SupervisorAuthority[])],
      requires: Array.isArray(rec.requires) ? [...(rec.requires as string[])] : [],
      ...(asRecord(rec.params) ? { params: cloneJson(rec.params as Record<string, unknown>) } : {}),
      ...(typeof rec.when === 'string' && rec.when.trim() ? { when: rec.when.trim() } : {}),
    });
  }
  return deepFreeze({
    version: doc.version,
    rolePrecedence: [...(doc.role_precedence as SupervisorRole[])],
    defaultSupervisors: defaults,
  });
}

let cachedPolicy: SupervisorBindPolicy | undefined;

export function loadSupervisorBindPolicy(
  policyPath: string = DEFAULT_POLICY_PATH,
): SupervisorBindPolicy {
  if (policyPath === DEFAULT_POLICY_PATH && cachedPolicy) return cachedPolicy;
  const parsed = parseSupervisorBindPolicy(parseYaml(readFileSync(policyPath, 'utf8')));
  if (policyPath === DEFAULT_POLICY_PATH) cachedPolicy = parsed;
  return parsed;
}

function evaluateWhenActive(
  when: string | undefined,
  state: Readonly<Record<string, unknown>>,
): boolean {
  if (!when) return true;
  const verdict = evaluateOverlayCondition(when, state);
  if (verdict.kind === 'unparseable') {
    throw new Error(`unparseable supervisor when condition: ${when}`);
  }
  return verdict.kind === 'applies';
}

function toFrozenBinding(
  spec: GraphSupervisorSpec,
  origin: 'node' | 'graph' | 'default',
  order: number,
  state: Readonly<Record<string, unknown>>,
): FrozenSupervisorBinding {
  const active = evaluateWhenActive(spec.when, state);
  return {
    ref: spec.ref,
    role: spec.role,
    scope: spec.scope,
    authority: [...spec.authority],
    requires: [...spec.requires],
    ...(spec.params ? { params: cloneJson(spec.params) } : {}),
    ...(spec.when ? { when: spec.when } : {}),
    origin,
    order,
    active,
  };
}

function computeBindingsDigest(payload: {
  graphId: string;
  runId: string;
  appliedDefaults: boolean;
  graphBindings: readonly FrozenSupervisorBinding[];
  nodeBindings: Readonly<Record<string, readonly FrozenSupervisorBinding[]>>;
}): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/** Freeze graph-level, default (heal-loop + run-doctor + silence-watch), and node-level supervisor bindings at run start. */
export function freezeRunSupervisorBindings(params: {
  readonly graph: Pick<GraphTemplateSpec, 'graphId' | 'supervisors' | 'nodes'>;
  readonly runId: string;
  readonly conditionState?: Readonly<Record<string, unknown>>;
  readonly policy?: SupervisorBindPolicy;
}): FrozenRunSupervisorBindings {
  const { graph, runId } = params;
  const state = params.conditionState ?? {};
  const policy = params.policy ?? loadSupervisorBindPolicy();

  const graphBindings: FrozenSupervisorBinding[] = [];
  const declaredGraphRefs = new Set<string>();
  let order = 0;

  for (const spec of graph.supervisors ?? []) {
    declaredGraphRefs.add(spec.ref);
    graphBindings.push(toFrozenBinding(spec, 'graph', order++, state));
  }

  // Inject default supervisors (heal-loop + run-doctor + silence-watch) for any default not explicitly overridden
  let appliedDefaults = false;
  for (const def of policy.defaultSupervisors) {
    if (!declaredGraphRefs.has(def.ref)) {
      appliedDefaults = true;
      graphBindings.push(toFrozenBinding(def, 'default', order++, state));
    }
  }

  const nodeBindings: Record<string, FrozenSupervisorBinding[]> = Object.create(null);
  for (const node of graph.nodes) {
    if (!node.supervisors || node.supervisors.length === 0) continue;
    const nodeList: FrozenSupervisorBinding[] = [];
    let nodeOrder = 0;
    for (const spec of node.supervisors) {
      nodeList.push(toFrozenBinding(spec, 'node', nodeOrder++, state));
    }
    nodeBindings[node.nodeId] = nodeList;
  }

  const base = {
    graphId: graph.graphId,
    runId,
    appliedDefaults,
    graphBindings,
    nodeBindings,
  };
  const digest = computeBindingsDigest(base);
  return deepFreeze({ ...base, digest });
}

/** Rule ④ integrity check: verifies frozen run bindings were never mutated after run start. */
export function verifyFrozenSupervisorBindings(frozen: FrozenRunSupervisorBindings): boolean {
  const expected = computeBindingsDigest({
    graphId: frozen.graphId,
    runId: frozen.runId,
    appliedDefaults: frozen.appliedDefaults,
    graphBindings: frozen.graphBindings,
    nodeBindings: frozen.nodeBindings,
  });
  return frozen.digest === expected;
}

/** Resolve supervisor authority conflicts using Rules ①~④:
 *  ① Node-level binding beats graph/default binding
 *  ② Role precedence (primary > healer > observer)
 *  ③ Declared order tie-break among authorized active bindings
 *  ④ Frozen-at-run-start digest integrity (fail-closed if tampered) */
export function resolveSupervisorConflict(
  frozen: FrozenRunSupervisorBindings,
  request: {
    readonly nodeId?: string;
    readonly operation: SupervisorAuthority;
    readonly policy?: SupervisorBindPolicy;
  },
): SupervisorConflictResolution {
  if (!verifyFrozenSupervisorBindings(frozen)) {
    return {
      resolved: false,
      ruleApplied: 'rule-4-frozen-immutability',
      eligible: [],
      reason: 'frozen supervisor bindings digest mismatch',
    };
  }
  const policy = request.policy ?? loadSupervisorBindPolicy();
  const roleRank = (role: SupervisorRole): number => {
    const idx = policy.rolePrecedence.indexOf(role);
    return idx === -1 ? policy.rolePrecedence.length : idx;
  };

  const nodeLevel = (request.nodeId ? frozen.nodeBindings[request.nodeId] ?? [] : [])
    .filter((b) => b.active && b.authority.includes(request.operation));
  const graphLevel = frozen.graphBindings
    .filter((b) => b.active && b.authority.includes(request.operation));

  const pool = nodeLevel.length > 0 ? nodeLevel : graphLevel;
  if (pool.length === 0) {
    return {
      resolved: false,
      eligible: [],
      reason: `no active supervisor authorizes operation '${request.operation}'`,
    };
  }

  const sorted = [...pool].sort((a, b) => {
    const rankDiff = roleRank(a.role) - roleRank(b.role);
    if (rankDiff !== 0) return rankDiff;
    const originScore = (o: FrozenSupervisorBinding['origin']) => (o === 'node' ? 0 : o === 'graph' ? 1 : 2);
    const origDiff = originScore(a.origin) - originScore(b.origin);
    if (origDiff !== 0) return origDiff;
    return a.order - b.order;
  });

  const winner = sorted[0]!;
  let ruleApplied: SupervisorConflictResolution['ruleApplied'] = 'rule-3-declared-order';
  if (nodeLevel.length > 0 && graphLevel.length > 0) {
    ruleApplied = 'rule-1-node-scope';
  } else if (sorted.length > 1 && roleRank(sorted[0]!.role) < roleRank(sorted[1]!.role)) {
    ruleApplied = 'rule-2-role-precedence';
  }

  return {
    resolved: true,
    winner,
    ruleApplied,
    eligible: sorted,
  };
}
