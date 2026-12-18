// kit/elan-ledger/verify — the machine check a row's verify names (KPI predicate ⊕ declared probe).
// Pure: no ledger IO. Policy is read only for the declared probe kinds.
import type { ElanLedgerPolicy } from './policy.js';

// ── predicate on a KPI read ──────────────────────────────────────────────────────────────────────────────────────────────
export type KpiRead = (kpi: string) => number | null;
export interface KpiPredicate { readonly kpi: string; readonly op: '<=' | '<' | '>=' | '>' | '==' | 'measured'; readonly value: number | null }
/** `<kpi> <op> <number>` or `<kpi> measured` (an optional `kpi:` prefix is the doctor's legacy form) · anything else = text only (null). */
export function parsePredicate(text: string | null | undefined): KpiPredicate | null {
  // r1b: a probe is never a KPI predicate (`probe:vibes:x<=5` must not pass as one) — parseProbe owns that prefix
  if (/^probe:/u.test((text ?? '').trim())) return null;
  const t = (text ?? '').trim().replace(/^kpi:/u, '');
  // a KPI id may carry a scope (`organ_stalled:REVIEW-LOOP` · RX-VERIFY-MACHINE-PROBE r1: the doctor's per-organ rows)
  const m = /^([A-Za-z_][\w.:-]*?)\s*(<=|>=|==|<|>)\s*(-?\d+(?:\.\d+)?)$/u.exec(t);
  if (m) return { kpi: m[1]!, op: m[2] as KpiPredicate['op'], value: Number(m[3]) };
  const u = /^([A-Za-z_][\w.:-]*)\s+measured$/u.exec(t);
  return u ? { kpi: u[1]!, op: 'measured', value: null } : null;
}
/** RX-VERIFY-MACHINE-PROBE (B2) — a machine probe: `probe:<kind>:<arg>` (kind ∈ elan-ledger.yaml rx.probes) · null = not a probe. */
export interface MachineProbe { readonly kind: string; readonly arg: string }
export function parseProbe(text: string | null | undefined): MachineProbe | null {
  const m = /^probe:([a-z][a-z0-9-]*):(\S.*)$/u.exec((text ?? '').trim());
  return m ? { kind: m[1]!, arg: m[2]!.trim() } : null;
}
/** A probe reader for the sweep: true / false · null = not measured (stays open · the due clock moves it). */
export type ProbeRead = (probe: MachineProbe) => boolean | null;
/** B2: a verify is a machine check — a KPI predicate or a declared probe kind. Free text is refused when a row is written. */
export function verifyIsMachine(verify: string, p: ElanLedgerPolicy): boolean {
  if (parsePredicate(verify)) return true;
  const pr = parseProbe(verify);
  return !!pr && p.rx.probes.includes(pr.kind);
}

/** true / false on a read · null = the KPI is unmeasured (unknown is never green). */
export function holds(p: KpiPredicate, read: KpiRead): boolean | null {
  const v = read(p.kpi);
  if (p.op === 'measured') return v !== null && Number.isFinite(v);
  if (v === null || !Number.isFinite(v) || p.value === null) return null;
  switch (p.op) { case '<=': return v <= p.value; case '<': return v < p.value; case '>=': return v >= p.value; case '>': return v > p.value; default: return v === p.value; }
}
