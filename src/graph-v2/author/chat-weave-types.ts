// PWA-TYPE-IMPORT-LEAK (0.4.18 P1 · OP 12-17 05:4x): browser-safe type leaf — NO imports of node runtime modules. The PWA imports these
// types from here instead of from the runner module (whose import graph reaches ~4,360 src files into the PWA type program).
// The runner module re-exports them, so its other importers are unchanged.
export const WEAVE_CHECK_NAMES = ['schema', 'lint', 'cap', 'scope', 'dryRun'] as const;
export type WeaveCheckName = typeof WEAVE_CHECK_NAMES[number];
export interface WeaveDraftNode { id: string; type: string; label?: string }
export interface WeaveDraftEdge { from: string; to: string; on?: string }
export interface WeaveDraftCard {
  draftId: string;
  graphId: string | null;
  request: string;
  nodeCount: number;
  nodes: WeaveDraftNode[];
  edges: WeaveDraftEdge[];
  checks: Record<WeaveCheckName, { pass: boolean; reason?: string }>;
  applicable: boolean;
  reasons: string[];
  draftYaml: string;
}
