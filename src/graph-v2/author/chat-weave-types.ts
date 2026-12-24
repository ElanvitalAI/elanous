// PWA-TYPE-IMPORT-LEAK (0.4.18 P1 · OP 12-17 05:4x): browser-safe type leaf — NO imports of node runtime modules. The PWA imports these
// types from here instead of from the runner module (whose import graph reaches ~4,360 src files into the PWA type program).
// The runner module re-exports them, so its other importers are unchanged.
export const WEAVE_CHECK_NAMES = ['schema', 'lint', 'cap', 'scope', 'dryRun'] as const;
export type WeaveCheckName = typeof WEAVE_CHECK_NAMES[number];
export interface WeaveDraftNode { id: string; type: string; label?: string }
export interface WeaveDraftEdge { from: string; to: string; on?: string }
export interface WeaveCardChoice {
  draftId: string;
  request: string;
  cardName: string;
  nodes: WeaveDraftNode[];
}
/** WEAVE-USER-BUILDS-BY-WORDS C2 — the draft's declared live plan: the per-run cost its Elans
 * estimate, added up, and the distinct accounts they use. Shown on the card before the first
 * live run; Play in sim stays free (0원). */
export interface WeaveDraftCardLive {
  elans: number;
  costUsd: number;
  accounts: readonly string[];
  /** Node ids of Elans that declared no account or no costUsd. */
  missing: readonly string[];
}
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
  /** The declared live plan (C2) — what it will cost and which accounts it uses before the first live run. */
  live: WeaveDraftCardLive;
}
