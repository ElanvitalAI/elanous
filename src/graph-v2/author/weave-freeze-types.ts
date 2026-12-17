// PWA-TYPE-IMPORT-LEAK (0.4.18 P1 · OP 12-17 05:4x): browser-safe type leaf — NO imports of node runtime modules. The PWA imports these
// types from here instead of from the runner module (whose import graph reaches ~4,360 src files into the PWA type program).
// The runner module re-exports them, so its other importers are unchanged.
export interface ApplyIssue { readonly check: string; readonly path: string; readonly message: string }

export interface FreezeProposal {
  readonly choice: 'freeze';
  readonly graphId: string;
  readonly runId: string;
  readonly baseYaml: string;
  readonly nextYaml: string;
  readonly issues: readonly ApplyIssue[];
  /** True when the apply checks and the scope lock pass — the [적용] button is enabled for a person. */
  readonly applicable: boolean;
}

export type FreezeChange =
  | { readonly kind: 'node-added'; readonly eventId: string; readonly node: string; readonly type: string; readonly reason: string; readonly by: string }
  /** `was: ''` = a new edge (no previous target). Outcome '' = the plain `to` edge. */
  | { readonly kind: 'edge-rerouted'; readonly eventId: string; readonly from: string; readonly outcome: string; readonly was: string; readonly to: string; readonly reason: string; readonly by: string };

export interface FreezeStrip {
  readonly graphId: string;
  readonly runId: string;
  readonly title: string;
  readonly changes: readonly (FreezeChange & { readonly discardedBefore: boolean })[];
  readonly choices: readonly ['once', 'freeze', 'discard'];
  readonly defaultChoice: 'once';
}
