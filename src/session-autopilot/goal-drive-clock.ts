// OP-GOAL-DRIVEN-LOOP: pure wall-clock calculation; this module does not schedule or start turns.
// The caller must preserve its existing pause, human approval and wake ownership gates.
const MINUTE_MS = 60_000;

/** Return the first :13 or :43 wall-clock minute strictly after `now`, in the supplied IANA zone. */
export function nextGoalDriveClockAt(now: number, timeZone: string): number {
  if (!Number.isFinite(now) || !Number.isFinite(new Date(now).getTime())) throw new RangeError('Invalid time');
  const clock = new Intl.DateTimeFormat('en-US', { timeZone, minute: '2-digit' });
  // Iterate instants, not local Date setters: skipped and repeated DST hours remain correct.
  let next = (Math.floor(now / MINUTE_MS) + 1) * MINUTE_MS;
  for (let i = 0; i < 48 * 60; i++, next += MINUTE_MS) {
    const minute = Number(clock.format(new Date(next)));
    if (minute === 13 || minute === 43) return next;
  }
  throw new RangeError('No goal-drive clock minute within 48 hours');
}
