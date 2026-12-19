import { isOpFaceSeat } from '../seat/director-seat.js';

interface SeatIdentity {
  readonly seat: string;
  readonly pane: string;
}

export interface BatonIdentity {
  readonly automatic: boolean;
  readonly credential: SeatIdentity | undefined;
  readonly peer: SeatIdentity | undefined;
  /** The exact peer object returned by the server's verified Claude OP lookup. */
  readonly master?: SeatIdentity;
}

export type BatonIdentityResult =
  | { readonly kind: 'resolved'; readonly seat: string | undefined }
  | { readonly kind: 'ambiguous' };

/** Reconcile identities only after the server validates the pane credential and peer. */
export function resolveBatonIdentity({ automatic, credential, peer, master }: BatonIdentity): BatonIdentityResult {
  if (credential && peer && credential.seat !== peer.seat) {
    // Restored pane credentials can lack a seat. A verified peer for that same pane fills the gap.
    const restoredOp = credential.seat === 'unknown' && credential.pane === peer.pane;
    // The master lookup already checks the claimed pane's seat and the caller's ancestry.
    const masterOp = peer === master && (credential.seat === 'unknown' || credential.seat === 'CLAUDE-OP');
    if (automatic && isOpFaceSeat(peer.seat) && (restoredOp || masterOp)) return { kind: 'resolved', seat: 'OP' };
    return { kind: 'ambiguous' };
  }
  return { kind: 'resolved', seat: credential?.seat ?? peer?.seat };
}
