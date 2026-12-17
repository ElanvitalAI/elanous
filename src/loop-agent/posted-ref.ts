// DIGEST-REF-CONSUMERS (#47333 r1 should 2 · AUD-OWNER-CARD-MSG0): ports.post / livePostResult answer a mail id (number) or,
// when the store parked/held the card instead of writing a mail row, `digest:<row>` (string). One reading for every consumer:
// a label (`#41` · `digest:41`, never «#digest:41») and a ref (`msg:41` · `digest:41`, never «msg:digest:41»).
// Only a numeric id is a mail row — wake / mail-seen receipts take numbers only (hand-steward).

/** `#<id>` for a mail row · the digest ref as itself. */
export const cardLabel = (id: number | string): string => (typeof id === 'number' ? `#${id}` : id);

/** `msg:<id>` for a mail row · `digest:<row>` as itself. */
export const postedMsgRef = (id: number | string): string => (typeof id === 'number' ? `msg:${id}` : id);
