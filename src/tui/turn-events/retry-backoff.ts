/** Delay for the nth consecutive failure (n starts at 1), capped in milliseconds. */
export function retryBackoffMs(failures: number, baseMs: number, maxMs: number): number {
  return Math.min(maxMs, baseMs * 2 ** (failures - 1));
}
