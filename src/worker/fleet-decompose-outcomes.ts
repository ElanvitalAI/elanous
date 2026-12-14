import type { FleetDecomposePolicy } from './fleet-decompose-policy.js';

// ---------- outcomes ledger (past failures) ----------

export interface GoalOutcomeRow { readonly cell: string; readonly state: string; readonly summary: string; readonly at: string; readonly pr?: number | null; readonly parent?: string }

/** The PR named by the graph engine's own end line (src/worker/child-harness-graph.ts graphEndLine — the batch envelope summary
 *  since the capsule runs runGraph): `graph pr-opened · engine graph · run … · pr https://…/pull/<n>[ · detail]` → n. Only an
 *  engine-written line counts — the first segment must be `graph pr-opened|merged` and the second `engine …`; the first
 *  `pr <url>` segment wins (a detail echo after it never does). FLEET-DECOMPOSE-GRAPH-PR (12-07 night batch A: 6 sub-cell
 *  tries opened PRs — one merged — yet each was counted failed, retried into a duplicate PR, and blocked its parent). */
export function graphEndPr(summary: string): number | null {
  const line = summary.split('\n').map((l) => l.trim()).find((l) => /^graph \S+ · engine /.test(l)) ?? '';
  const seg = line.split(' · ');
  if (!/^graph (?:pr-opened|merged)$/.test(seg[0] ?? '') || !/^engine \S+$/.test(seg[1] ?? '')) return null;
  const pr = seg.slice(2).map((s) => /^pr https?:\/\/\S+\/pull\/(\d+)$/.exec(s)).find((m) => m !== null);
  const n = pr ? Number(pr[1]) : 0;
  return n > 0 ? n : null;
}

/** The child's required LAST line `CHILD_RESULT <ID> pr=<n> …` → n, or the graph engine's end line (graphEndPr). null = no PR:
 *  the last non-empty line is not a CHILD_RESULT line · it names another cell than `cellId` (when given) · pr is 0 / none.
 *  A CHILD_RESULT quoted mid-text never counts (false-OK — the LIVE-OUTCOME-DONE-WHEN class). The engine line carries no cell
 *  id: it is the envelope of the one goal the caller launched, written by the runner, not by the model. */
export function childResultPr(summary: string, cellId?: string): number | null {
  const graph = graphEndPr(summary);
  if (graph !== null) return graph;
  const last = (summary.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '').replace(/^`+|`+$/g, '');
  const m = /^CHILD_RESULT\s+(\S+)\s+pr=#?(\d+)\b/.exec(last);
  if (!m) return null;
  if (cellId !== undefined && m[1]!.replace(/#\d+$/, '').toUpperCase() !== cellId.trim().toUpperCase()) return null;
  const n = Number(m[2]);
  return n > 0 ? n : null;
}

/** One sub-cell try's verdict from its batch envelope: done ⊕ a PR (CHILD_RESULT or the graph engine's end line) = ok. */
export function subCellVerdict(state: string | undefined, summary: string, subId: string): { ok: boolean; pr: number | null } {
  const pr = childResultPr(summary, subId);
  return { ok: state === 'done' && pr !== null, pr };
}

/** The ledger state of one finished envelope: a «done» child that named no PR ended interim (nothing to land). */
export function outcomeState(state: string, summary: string, cellId?: string): string {
  return state === 'done' && childResultPr(summary, cellId) === null ? 'interim' : state;
}

export function countPastFailures(rows: readonly GoalOutcomeRow[], cellId: string, policy: Pick<FleetDecomposePolicy, 'failureStates'>): number {
  const id = cellId.trim().toUpperCase();
  return rows.filter((r) => r.cell.trim().toUpperCase() === id && policy.failureStates.includes(r.state)).length;
}

export function parseOutcomeRows(text: string): GoalOutcomeRow[] {
  return text.split('\n').flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const r = JSON.parse(line) as Record<string, unknown>;
      return typeof r.cell === 'string' && typeof r.state === 'string'
        ? [{ cell: r.cell, state: r.state, summary: typeof r.summary === 'string' ? r.summary : '', at: typeof r.at === 'string' ? r.at : '',
          ...(typeof r.pr === 'number' ? { pr: r.pr } : {}), ...(typeof r.parent === 'string' ? { parent: r.parent } : {}) }]
        : [];
    } catch { return []; }
  });
}
