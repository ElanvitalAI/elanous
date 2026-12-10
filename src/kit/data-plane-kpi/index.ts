// DATA-PLANE-KPI (LAND-CONTROL-DATA-PLANE §9 · 수호자 HQ-CPU-BUDGET-KPI 줄에 덧붙임): the six data-plane numbers as one
// pure function over the envelope ledger ⊕ the lease ledger ⊕ the HQ CPU sample — no daemon, no shadow mode. The guardian
// (or any caller) injects the ledgers it already owns; the same rows that the control plane verifies produce the KPI line.
// The reporting KPI is information, not a ceiling ratchet (LOOP-RUN-LIGHTEN §5).

/** One result-envelope row exactly as the control plane recorded it (§4): accepted = verified ⊕ ledgered, refused = dropped ⊕ reason row. */
export interface EnvelopeRow {
  readonly jobKey: string;
  /** null = the envelope carried no reason — an invalid envelope by contract (REVIEW-NO-RUN-REASON-REQUIRED's shape). */
  readonly reason: string | null;
  /** true = the decision was served by this envelope · false = the old local path took it (fallback). */
  readonly envelope: boolean;
  /** true = the body came from a remote worker (a host other than the HQ) · false = ran on the HQ. */
  readonly remote: boolean;
  /** true = the envelope was refused (dropped · reason row) · false/omitted = accepted or an old-path fallback row (not a refusal). */
  readonly refused?: boolean;
}

/** One lease row (§4): a worker claim that ended (or is live) — lost = expired and reaped. */
export interface LeaseRow {
  readonly leaseId: string;
  readonly status: 'live' | 'done' | 'lost';
}

/** The HQ CPU sample for the window (§3): control-plane categories (verify · ledger write · merge) vs the rest. */
export interface HqCpuSample {
  readonly controlSec: number;
  readonly dataSec: number;
}

/** Boarding gaps: restarts of the control plane with the seconds in which zero new boardings happened (§6 · target → 0). */
export interface RestartRow { readonly gapSec: number }

export interface DataPlaneKpi {
  /** share of HQ CPU seconds spent in control-plane categories (0 when no CPU sample — unknown, not 0-clamped). */
  readonly controlPlaneCpuShare: number | null;
  /** share of pipeline jobs whose result envelope came from a remote worker. */
  readonly remoteRatio: number;
  /** share of sign/board decisions that ended inside an envelope (the rest = old-path fallback). */
  readonly envelopeHit: number;
  /** lost ÷ leases that ended (live leases are not expiry yet · no leases = 0). */
  readonly leaseExpiry: number;
  /** total seconds across control-plane restarts with zero new boardings. */
  readonly boardingGapSec: number;
  /** refused envelopes split by reason key (reason null = no-reason — target 0). */
  readonly envelopeRefusals: Readonly<Record<string, number>>;
}

const ratio = (num: number, den: number): number => (den <= 0 ? 0 : Math.round((num / den) * 1000) / 1000);

export function dataPlaneKpi(input: {
  envelopes: readonly EnvelopeRow[];
  leases: readonly LeaseRow[];
  hqCpu?: HqCpuSample;
  restarts?: readonly RestartRow[];
}): DataPlaneKpi {
  const { envelopes, leases, hqCpu, restarts } = input;
  const controlPlaneCpuShare = hqCpu && hqCpu.controlSec + hqCpu.dataSec > 0
    ? Math.round((hqCpu.controlSec / (hqCpu.controlSec + hqCpu.dataSec)) * 1000) / 1000
    : null;
  const remoteRatio = ratio(envelopes.filter((e) => e.envelope && e.remote).length, envelopes.length);
  const envelopeHit = ratio(envelopes.filter((e) => e.envelope).length, envelopes.filter((e) => e.envelope || !e.refused).length); // refused envelope = a miss = old-path fallback (§8); a plain fallback row is not an envelope-eligible decision
  const ended = leases.filter((l) => l.status !== 'live');
  const leaseExpiry = ratio(ended.filter((l) => l.status === 'lost').length, ended.length);
  const boardingGapSec = (restarts ?? []).reduce((sum, r) => sum + r.gapSec, 0);
  const envelopeRefusals: Record<string, number> = {};
  for (const e of envelopes) if (e.refused) envelopeRefusals[e.reason ?? 'no-reason'] = (envelopeRefusals[e.reason ?? 'no-reason'] ?? 0) + 1;
  return { controlPlaneCpuShare, remoteRatio, envelopeHit, leaseExpiry, boardingGapSec, envelopeRefusals };
}
