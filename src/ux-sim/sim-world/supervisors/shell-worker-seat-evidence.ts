export interface SeatShellEvidence {
  elapsedMs?: number;
  settledBeforeExit?: boolean;
  sameTabAndWorker?: boolean;
  completionEvents?: number;
  notices?: number;
  fullOutputReadable?: boolean;
}

export type SeatShellGap = {
  assertion: keyof SeatShellEvidence;
  verdict: 'failed' | 'unproven';
};

export function firstSeatShellGap(evidence: SeatShellEvidence): SeatShellGap | undefined {
  const assertions = {
    elapsedMs: evidence.elapsedMs === undefined ? undefined : evidence.elapsedMs > 10_000,
    settledBeforeExit: evidence.settledBeforeExit,
    sameTabAndWorker: evidence.sameTabAndWorker,
    completionEvents: evidence.completionEvents === undefined ? undefined : evidence.completionEvents === 1,
    notices: evidence.notices === undefined ? undefined : evidence.notices === 1,
    fullOutputReadable: evidence.fullOutputReadable,
  } satisfies Record<keyof SeatShellEvidence, boolean | undefined>;

  for (const assertion of Object.keys(assertions) as (keyof SeatShellEvidence)[]) {
    const passed = assertions[assertion];
    if (passed !== true) return { assertion, verdict: passed === undefined ? 'unproven' : 'failed' };
  }
  return undefined;
}
