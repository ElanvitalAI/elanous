import type { GraphKindEntry } from '../../nexus/client';
// Relative (not `@/`): the sim scene graph/WEAVE-PALETTE-NO-HQ-KITS-1213 imports this file from the repo root.
import { CORE_GRAPH_KINDS, CORE_WORKFLOW_KINDS } from '../../lib/run-graph-yaml-edit';
import { visibleForAudience, type AudienceView } from '../../../../../src/graph-kinds/audience';

export type GraphEditorMode = GraphKindEntry['graph'];

/** Node groups are palette sections, not mutually exclusive editor modes. `graph` remains the wire vocabulary. */
export const GRAPH_EDITOR_NODE_GROUPS = [
  { graph: 'workflow', label: 'Work nodes', fallbackKinds: CORE_WORKFLOW_KINDS },
  { graph: 'harness', label: 'Run step nodes', fallbackKinds: CORE_GRAPH_KINDS },
] as const satisfies readonly { graph: GraphEditorMode; label: string; fallbackKinds: readonly string[] }[];

export interface GraphEditorNodeGroup {
  graph: GraphEditorMode;
  label: string;
  /** What the palette offers (audience-filtered). */
  kinds: GraphKindEntry[];
  /** Every kind the daemon knows for this graph (no audience filter) — validation and saved graphs use this, so a kit
   *  added in Advanced mode stays valid after Advanced is turned off. */
  known: GraphKindEntry[];
  fallback: boolean;
}

/**
 * Preserve each kind's graph identity for graph-specific validation and saving on the shared palette.
 * WEAVE-PALETTE-NO-HQ-KITS-1213 — `audience: hq` kinds (kit:* · the operating organization's machinery) are left out unless
 * Settings → Advanced is on (`view.advanced`). A daemon that answered nothing still falls back to the core kinds.
 */
export function graphEditorNodeGroups(kinds: readonly GraphKindEntry[], view: AudienceView = { advanced: false }): GraphEditorNodeGroup[] {
  const shown = visibleForAudience(kinds, view);
  return GRAPH_EDITOR_NODE_GROUPS.map(({ graph, label, fallbackKinds }) => {
    const available = shown.filter((entry) => entry.graph === graph);
    const all = kinds.filter((entry) => entry.graph === graph);
    const core = (): GraphKindEntry[] => fallbackKinds.map((kind) => ({ graph, kind, plugin: null, description: '', schema: {}, core: true }));
    return {
      graph, label,
      kinds: available.length ? available : core(),
      known: all.length ? all : core(),
      fallback: kinds.every((entry) => entry.graph !== graph),
    };
  });
}

export function resolveGraphEditorMode(value: string | null): GraphEditorMode {
  return value === 'harness' ? 'harness' : 'workflow';
}

export function graphEditorHref(mode: GraphEditorMode): string {
  // Legacy deep links still name the wire graph, even though the palette now shows both groups.
  const group = GRAPH_EDITOR_NODE_GROUPS.find((entry) => entry.graph === mode)!;
  return `/app/editor/?mode=${group.graph}`;
}
