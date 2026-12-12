export interface BoardCell {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly owner?: string;
  readonly priority?: string;
  readonly predecessors?: readonly string[];
  readonly deadlineVersion?: string;
  readonly dispatchKind?: string;
  /** Checklist disposition; blocked cells must not be pulled until changed. */
  readonly disposition?: string;
  readonly doneCriterion?: string;
  readonly body?: string;
  readonly refs?: readonly string[];
  readonly updatedAt: string;
  /** Skill tags (optional) — a hand lacking any of them skips the cell. */
  readonly skills?: readonly string[];
  /** Evidence (its first line carries «[WIP 잔류 …]» and the LEGACY reserve marker «[예비 …]»). */
  readonly evidence?: string;
  /** CHECKLIST-RESERVE-MARKER — the native reserve mark (offered only when no roster cell is claimable). */
  readonly reserve?: true;
  readonly updatedBy?: string;
  /** WORK-PULL-REACHES-ROSTER — the hand writing a coordinator-held cell (checklist `writer` event). */
  readonly writer?: { readonly seat: string; readonly at: string };
}
