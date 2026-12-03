// kit/stall-elan/contract — the «엘란 지능 계약» (a) ⊕ (c) for one tick (대표 12-03 16:3x · RUN-DOCTOR-FULL-ELAN = first adopter).
//   (a) every KPI in breach → this same tick either an action record (a successful action that serves it) or a «missing organ»
//       record naming why nothing can act — silence is a defect.
//   (c) no «?» KPI — a KPI whose source could not be read is a record too («source unreadable: <which>»), never a quiet blank.
// The shared contract is being built in kit/elan-resident (branch claude-op/elan-intelligence-contract · not on main when this
// landed); this is the same shape for one agent — fold it into the shared one when that lands (FU on the PR).

export interface KpiReading {
  readonly name: string;
  readonly value: number | null;
  readonly ok: boolean | null;
  /** where the value came from (file · ledger) — named in the unknown-source row */
  readonly source: string;
}
export interface AccountRow {
  readonly kpi: string;
  readonly verdict: 'action' | 'missing-organ' | 'unknown-source';
  /** successfully executed action and target references (verdict action) */
  readonly refs: readonly string[];
  readonly why: string;
}

/** Pure. `serves` = action id → the KPIs it serves (the agent's own table) · `organs` = KPI → why no organ can act now (the
 *  body names it: «host down — pane unreachable», «rules ladder ran out»…) · a breach with no successful serving action
 *  is recorded as missing-organ. A KPI that is met records nothing. */
export function accountKpis(readings: readonly KpiReading[], acted: readonly string[], serves: Readonly<Record<string, readonly string[]>>, organs: Readonly<Record<string, string>> = {}): AccountRow[] {
  const rows: AccountRow[] = [];
  for (const k of readings) {
    if (k.value === null || k.ok === null) { rows.push({ kpi: k.name, verdict: 'unknown-source', refs: [], why: `source unreadable: ${k.source}` }); continue; }
    if (k.ok) continue;
    const refs = acted.filter(ref => (serves[ref.slice(0, ref.indexOf(':'))] ?? []).includes(k.name));
    if (refs.length) rows.push({ kpi: k.name, verdict: 'action', refs, why: `${refs.length} actions executed` });
    else rows.push({ kpi: k.name, verdict: 'missing-organ', refs: [], why: organs[k.name] ?? `no successful action serves ${k.name} this tick` });
  }
  return rows;
}

/** One fact line for the tick (the record the contract asks for — also written to the ledger by the body). */
export function accountLine(rows: readonly AccountRow[]): string {
  if (!rows.length) return '엘란 계약 — KPI 위반 0';
  return `엘란 계약 — ${rows.map(r => `${r.kpi} ${r.verdict === 'action' ? `행동 ${r.refs.length}` : r.verdict === 'missing-organ' ? `기관 없음(${r.why})` : `출처 모름(${r.why})`}`).join(' · ')}`;
}
