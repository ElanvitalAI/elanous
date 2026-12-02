/**
 * INBOX-1D — the ONE dedupe judge shared by the seat's arrival surfaces.
 *
 * Before this gate the three carriers of the same fact each owned a private judge — the bus keyed
 * `dedupeKey`s, the notice producers scanned queued `(source, text)` rows, the mid-turn box matched
 * notice text — so one completion or one mail could surface twice (queue row ⊕ bus event, or a busy
 * mid-turn box ⊕ the row it was removed from). The gate is one claim map with session lifetime:
 * whichever surface sees the fact first claims its key, every later sighting is a duplicate and
 * surfaces nowhere (no second row, no second box, no second bus event).
 *
 * Key families live here so the bus adapters and the producers never drift:
 * `completion:<capsuleId>` (cell INBOX-1D wording) · `mail:<msgId>` (INBOX-1E-A's bus key, adopted).
 */

export interface NoticeDedupeGate {
  /** Claim a key for `id`. true = first sighting (caller proceeds) · false = already claimed (caller drops). */
  claim(key: string, id: string, at?: number): boolean;
  /** Read-only consult — a repeat must never re-claim on someone else's behalf. */
  seen(key: string): boolean;
  /** Observability: how many keys this session has claimed. */
  readonly size: number;
}

export function createNoticeDedupeGate(): NoticeDedupeGate {
  const claims = new Map<string, { id: string; at: number }>();
  return {
    claim(key, id, at = Date.now()) {
      if (claims.has(key)) return false;
      claims.set(key, { id, at });
      return true;
    },
    seen(key) { return claims.has(key); },
    get size() { return claims.size; },
  };
}

/**
 * One capsule completion — the queue doorbell row, the busy mid-turn box and the bus lane share it.
 * Session-scoped: two sessions carrying the same capsule id stay distinct (adapters contract).
 */
export const completionKey = (sessionId: string, capsuleId: string): string => `completion:${encodeURIComponent(sessionId)}:${encodeURIComponent(capsuleId)}`;

/** One ledger mail — the INBOX-1E-A bus key, now also owned by the queue notice row. */
export const mailKey = (msgId: number): string => `mail:${msgId}`;
