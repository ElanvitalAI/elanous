// LIVE-EYES-HEARD-FIRST — the sentence as it was heard stands on the card for two seconds after it is shown before a job starts.

export const HEARD_MS = 2000; // not-policy: how long the sentence stands before it starts (CEO's order of 12-30, by OP)

export interface HeardJobLike {
  readonly sentence: string;
  readonly state: string;
  readonly startsAt?: number;
}

/** Whether a newly shown `heard` card still needs `jobShown` to arm its two-second countdown. */
export const needsHeardShown = (job: HeardJobLike | null | undefined, sentence: string): boolean =>
  job?.state === 'heard' && job.sentence === sentence && job.startsAt === undefined;

/** Remaining countdown milliseconds for `<HeardSentence>`'s progress bar. */
export const heardRemainingMs = (startsAt: number | undefined, now: number): number =>
  startsAt === undefined ? HEARD_MS : Math.max(0, Math.min(HEARD_MS, startsAt - now));
