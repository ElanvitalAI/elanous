import { debug } from '../debug/log.js';
import { BUILTIN_KIT_KINDS, CORE_KIND_DESCRIPTIONS, coreKindNames } from './core-kinds.js';
import type { GraphKind, NodeKindAudience, NodeKindEntry } from './node-kind-types.js';
import { isNodeKindEgressPolicy, isNodeKindRun, isNodeKindSecretsList, NODE_KIND_NAME } from './run-spec.js';

export type { CodeNodeRunSpec, CodeRunLang, GraphKind, NodeKindAudience, NodeKindEgressPolicy, NodeKindEntry, NodeKindRun } from './node-kind-types.js';
export { BUILTIN_KIT_KINDS, HARNESS_CORE_KINDS, WORKFLOW_CORE_KINDS } from './core-kinds.js';

const kinds = new Map<GraphKind, Map<string, NodeKindEntry>>();

export function isNodeKindAudience(value: unknown): value is NodeKindAudience {
  return value === 'product' || value === 'hq';
}

/** The kind's audience with the default filled in. */
export function nodeKindAudience(entry: Pick<NodeKindEntry, 'audience'>): NodeKindAudience {
  return entry.audience ?? 'product';
}

export function registerNodeKind(entry: NodeKindEntry): { ok: true } | { ok: false; reason: 'core-kind' | 'bad-name' | 'duplicate' } {
  if (entry.graph !== 'harness' && entry.graph !== 'workflow') return { ok: false, reason: 'bad-name' };
  const graphKinds = kinds.get(entry.graph) ?? new Map<string, NodeKindEntry>();
  const existing = graphKinds.get(entry.kind);
  if (existing?.core || (!entry.core && coreKindNames(entry.graph).some((kind) => kind === entry.kind))) return { ok: false, reason: 'core-kind' };
  if (!entry.core && (!entry.plugin || !NODE_KIND_NAME.test(entry.plugin) || !NODE_KIND_NAME.test(entry.kind.split(':')[1] ?? '') || entry.kind !== `${entry.plugin}:${entry.kind.split(':')[1]}`)) {
    return { ok: false, reason: 'bad-name' };
  }
  if (entry.audience !== undefined && !isNodeKindAudience(entry.audience)) return { ok: false, reason: 'bad-name' };
  if (entry.core && (entry.plugin !== undefined || entry.run !== undefined || entry.egress !== undefined || entry.secrets !== undefined || entry.audience !== undefined || !coreKindNames(entry.graph).some((kind) => kind === entry.kind))) return { ok: false, reason: 'bad-name' };
  if (entry.run !== undefined && !isNodeKindRun(entry.run)) return { ok: false, reason: 'bad-name' };
  if (entry.egress !== undefined && !isNodeKindEgressPolicy(entry.egress)) return { ok: false, reason: 'bad-name' };
  if (entry.secrets !== undefined && !isNodeKindSecretsList(entry.secrets)) return { ok: false, reason: 'bad-name' };
  if (existing) return { ok: false, reason: 'duplicate' };
  graphKinds.set(entry.kind, { ...entry });
  kinds.set(entry.graph, graphKinds);
  debug.log('graph.kinds', 'register', { graph: entry.graph, kind: entry.kind, plugin: entry.plugin });
  return { ok: true };
}

/** Internal ownership handle; unlike the public snapshot, this is the registered object itself. */
export function getNodeKindRegistration(graph: GraphKind, kind: string): NodeKindEntry | undefined {
  return kinds.get(graph)?.get(kind);
}

/** Remove a plugin registration only when it is still the same registered object; core kinds are immutable. */
export function unregisterPluginNodeKind(graph: GraphKind, kind: string, plugin: string, registered: NodeKindEntry): boolean {
  const graphKinds = kinds.get(graph);
  const entry = graphKinds?.get(kind);
  if (!entry || entry.core || entry.plugin !== plugin || entry !== registered) return false;
  graphKinds!.delete(kind);
  debug.log('graph.kinds', 'unregister', { graph, kind, plugin });
  return true;
}

export function registerCoreKinds(): void {
  for (const graph of ['harness', 'workflow'] as const) {
    const names = coreKindNames(graph);
    names.forEach((kind, index) => {
      if (!kinds.get(graph)?.has(kind)) registerNodeKind({ graph, kind, description: CORE_KIND_DESCRIPTIONS[graph][index]!, core: true });
    });
    for (const item of BUILTIN_KIT_KINDS) {
      if (!kinds.get(graph)?.has(item.kind)) {
        registerNodeKind({
          graph,
          kind: item.kind,
          plugin: item.kind.split(':')[0],
          description: item.description,
          core: false,
          run: { kit: { name: item.kit } },
          audience: item.audience ?? 'hq',
        });
      }
    }
  }
}

export function listNodeKinds(graph?: GraphKind): NodeKindEntry[] {
  registerCoreKinds();
  return (graph ? [graph] : ['harness', 'workflow'] as const).flatMap((g) => [...(kinds.get(g)?.values() ?? [])].map((entry) => ({ ...entry })));
}

export function hasNodeKind(graph: GraphKind, kind: string): boolean {
  registerCoreKinds();
  return kinds.get(graph)?.has(kind) ?? false;
}

/** The registered entry, or undefined. Core kinds are ensured first. */
export function getNodeKind(graph: GraphKind, kind: string): NodeKindEntry | undefined {
  registerCoreKinds();
  const entry = kinds.get(graph)?.get(kind);
  return entry ? { ...entry } : undefined;
}

registerCoreKinds();
