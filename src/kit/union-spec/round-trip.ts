export type HandoffMove = { from: string; to: string; open: string };

/** A repeated destination and open part is a circle, regardless of who sent it. */
export function roundTrip(history: HandoffMove[], next: HandoffMove, count: number, limit: number): 'go' | 'circle' | 'limit' {
  if (count >= limit) return 'limit';
  if (history.some(move => move.to === next.to && move.open === next.open)) return 'circle';
  return 'go';
}
