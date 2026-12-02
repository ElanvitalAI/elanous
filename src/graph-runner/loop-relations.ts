// LOOP-RELATIONS-REGISTER-CHECK (0.4.3 P2): pre-start enforcement of graph header
// `loop.relations { owner, spawnedBy, leaseFrom, reportsTo }` and `loop.trigger.from`.
// Refuses start fail-closed before any node runs when:
//   1. owner <-> root mismatch
//   2. spawnedBy is not registered in the spawner ledger/registry
//   3. leaseFrom is not registered in the lease issuer ledger/registry
//   4. trigger.from is not registered in the trigger source registry
// Graphs without `loop.relations` and without `loop.trigger.from` pass with zero regression.
import { debug } from '../debug/log.js';
import type { GraphTemplateSpec } from '../self-implement/graph-yaml.js';

export type LoopRelationsViolationKind =
  | 'owner-root-mismatch'
  | 'spawned-by-unregistered'
  | 'lease-from-unregistered'
  | 'trigger-from-unregistered';

export interface LoopRelationsCheckViolation {
  readonly kind: LoopRelationsViolationKind;
  readonly declared: string;
  readonly detail: string;
}

export interface LoopRelationsCheckResult {
  readonly ok: boolean;
  readonly violations: readonly LoopRelationsCheckViolation[];
}

export interface LoopRelationsRegistryContext {
  /** Allowed root mapping per owner (defaults to identity: coordinator -> coordinator, guardian -> guardian). */
  readonly knownRoots?: Readonly<Record<string, string>>;
  /** Registered spawner identities (defaults to built-in roots + system:loop-registry). */
  readonly registeredSpawners?: ReadonlySet<string>;
  /** Registered lease issuers in the resource/lease ledger (defaults to guardian + nexus-leader-lease). */
  readonly leaseIssuers?: ReadonlySet<string>;
  /** Registered trigger sources in the trigger registry (defaults to trigger-registry + loop-registry + roots). */
  readonly registeredTriggerSources?: ReadonlySet<string>;
}

const defaultKnownRoots: Readonly<Record<string, string>> = {
  coordinator: 'coordinator',
  guardian: 'guardian',
};

const defaultRegisteredSpawners: ReadonlySet<string> = new Set([
  'system:loop-registry',
  'coordinator',
  'guardian',
]);

const defaultLeaseIssuers: ReadonlySet<string> = new Set([
  'guardian',
  'nexus-leader-lease',
]);

const defaultTriggerSources: ReadonlySet<string> = new Set([
  'trigger-registry',
  'loop-registry',
  'coordinator',
  'guardian',
]);

/** Pure pre-start relation check against the declared registry/ledger snapshot. */
export function checkLoopRelations(
  graph: GraphTemplateSpec,
  registry: LoopRelationsRegistryContext = {},
): LoopRelationsCheckResult {
  const loop = graph.loop;
  const rel = loop?.relations;
  const triggerFrom = loop?.trigger?.from;
  if (!rel && !triggerFrom) {
    return { ok: true, violations: [] };
  }

  const knownRoots = registry.knownRoots ?? defaultKnownRoots;
  const spawners = registry.registeredSpawners ?? defaultRegisteredSpawners;
  const leaseIssuers = registry.leaseIssuers ?? defaultLeaseIssuers;
  const triggerSources = registry.registeredTriggerSources ?? defaultTriggerSources;
  const violations: LoopRelationsCheckViolation[] = [];

  if (rel) {
    // 1. owner <-> root check
    const expectedRoot = knownRoots[rel.owner];
    const declaredRoot = loop?.root;
    if (!declaredRoot) {
      violations.push({
        kind: 'owner-root-mismatch',
        declared: rel.owner,
        detail: `loop.relations.owner=${rel.owner} requires matching loop.root (missing)`,
      });
    } else if (expectedRoot !== undefined ? declaredRoot !== expectedRoot : declaredRoot !== rel.owner) {
      violations.push({
        kind: 'owner-root-mismatch',
        declared: `${rel.owner}!=${declaredRoot}`,
        detail: `loop.relations.owner=${rel.owner} expects loop.root=${expectedRoot ?? rel.owner}, got ${declaredRoot}`,
      });
    }

    // 2. spawnedBy registration check
    if (!spawners.has(rel.spawnedBy)) {
      violations.push({
        kind: 'spawned-by-unregistered',
        declared: rel.spawnedBy,
        detail: `loop.relations.spawnedBy=${rel.spawnedBy} is not registered in spawner registry`,
      });
    }

    // 3. leaseFrom ledger/issuer check
    if (!leaseIssuers.has(rel.leaseFrom)) {
      violations.push({
        kind: 'lease-from-unregistered',
        declared: rel.leaseFrom,
        detail: `loop.relations.leaseFrom=${rel.leaseFrom} is not a registered lease issuer`,
      });
    }
  }

  // 4. trigger.from source registration check
  if (triggerFrom !== undefined && !triggerSources.has(triggerFrom)) {
    violations.push({
      kind: 'trigger-from-unregistered',
      declared: triggerFrom,
      detail: `loop.trigger.from=${triggerFrom} is not a registered trigger source`,
    });
  }

  return { ok: violations.length === 0, violations };
}

/** Fail-closed runner start gate: logs structured refusal and throws before any node executes. */
export function assertLoopRelationsRegistered(
  graph: GraphTemplateSpec,
  registry?: LoopRelationsRegistryContext,
): void {
  const result = checkLoopRelations(graph, registry);
  if (result.ok) return;
  debug.log(
    'graph.loop-relations',
    'refused',
    { graphId: graph.graphId, violations: result.violations },
    { level: 'warn' },
  );
  const summary = result.violations.map(v => `${v.kind}: ${v.detail}`).join('; ');
  throw new Error(`loop relations registration check refused start: ${summary}`);
}
