// DSP-ASSIGN-PAIRING-FAIL-2 — once-per-tick pairing, with the minih ledger limitation pinned.
// A hand is paired at most once per DSP tick. A second pick (brain/voice) for that hand is deferred, not failed.
// Edge E2 (pinned, not fixed here): on minih the HQ ledger is unreachable, so `eln msg list` fails and a hint
// mail is never read (readback-failed). Hint/claim doors and lease policy stay unchanged.

export type PairingPick = 'assign' | 'brain' | 'voice';

export interface PairingHand {
  readonly seat: string;
}

export interface PairingCandidate {
  readonly hand: PairingHand;
  readonly cellId: string;
  readonly pick: PairingPick;
}

export type PairingOutcome =
  | { readonly kind: 'paired'; readonly seat: string; readonly cellId: string; readonly pick: PairingPick }
  | { readonly kind: 'deferred'; readonly seat: string; readonly cellId: string; readonly pick: PairingPick; readonly why: 'already-paired-this-tick' };

/** Why a minih hand never sees the hint mail. Pinned — this module does not open a new ledger path. */
export const MINIH_LEDGER_LIMITATION =
  'minih: HQ ledger unreachable (eln msg list fails) → hint mail never read (readback-failed)';

export interface MinihLedgerProbe {
  readonly host: string;
  /** What `eln msg list` returned. null = the HQ ledger could not be reached. */
  readonly msgList: readonly string[] | null;
}

export function minihLedgerLimitation(probe: MinihLedgerProbe): { readonly pinned: true; readonly why: typeof MINIH_LEDGER_LIMITATION } | null {
  if (probe.host !== 'minih') return null;
  if (probe.msgList !== null) return null;
  return { pinned: true, why: MINIH_LEDGER_LIMITATION };
}

/**
 * Pair each hand at most once in this tick. The first candidate for a seat is the pair.
 * A later brain/voice (or any) pick for that same seat is deferred, never a failure.
 */
export function pairOncePerTick(candidates: readonly PairingCandidate[]): readonly PairingOutcome[] {
  const seen = new Set<string>();
  const out: PairingOutcome[] = [];
  for (const candidate of candidates) {
    const seat = candidate.hand.seat.toUpperCase();
    if (seen.has(seat)) {
      out.push({
        kind: 'deferred',
        seat,
        cellId: candidate.cellId,
        pick: candidate.pick,
        why: 'already-paired-this-tick',
      });
      continue;
    }
    seen.add(seat);
    out.push({ kind: 'paired', seat, cellId: candidate.cellId, pick: candidate.pick });
  }
  return out;
}
