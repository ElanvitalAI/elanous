// PWA-TYPE-IMPORT-LEAK (0.4.18 P1 · OP 12-17 05:4x): browser-safe type leaf — NO imports of node runtime modules. The PWA imports these
// types from here instead of from the runner module (whose import graph reaches ~4,360 src files into the PWA type program).
// The runner module re-exports them, so its other importers are unchanged.
export interface CostEstimate {
  /** Upper bound of node visits (Σ max_visits · a unit call counts its budget.inner_steps). */
  readonly steps: number;
  /** Upper bound of brain (model) calls of this graph's own nodes — the same sum over `brain_types`. */
  readonly brainCalls: number;
  /** Unit calls (`call:`) whose inner brain calls are not resolved here — the card says «unknown» instead of 0. */
  readonly unitCalls: number;
}
export interface DraftAlternative<T> {
  readonly label: string;
  readonly design: T;
}
/** The part of one authored draft a card shows (structural subset of author.ts AuthorResult — alternatives.ts pins the fit). */
export interface AlternativeResultView {
  readonly diff: { readonly added: readonly string[]; readonly removed: readonly string[]; readonly changed: readonly string[] };
  readonly checks: Readonly<Record<'schema' | 'lint' | 'cap' | 'scope' | 'dryRun', { readonly pass: boolean; readonly reason?: string }>>;
}
export interface AlternativeView {
  readonly label: string;
  readonly result: AlternativeResultView;
  readonly nodeCount: number;
  readonly cost: CostEstimate | null;
  readonly enabled: boolean;
  readonly disabledReason?: string;
}
export interface AlternativeSetView {
  readonly request: string;
  readonly baseYaml?: string;
  readonly alternatives: readonly AlternativeView[];
}
