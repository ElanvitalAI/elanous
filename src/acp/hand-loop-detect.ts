import { createHash } from 'node:crypto';

export function toolInputFingerprint(input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined;
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)])) : value;
  return createHash('sha256').update(JSON.stringify(canonical(input))).digest('hex');
}

/** Tools that ask about work running in the background. The same question again is waiting, not a loop. */
const WAIT_TOOL = /\bmanage_task\b/u;

/** Per-turn detector. Never retains raw tool arguments in the hand ledger. */
export class HandLoopDetector {
  private last = '';
  private count = 0;
  private since = 0;
  private tail = '';

  /** `waitMs` = how long one background task may be asked about before it counts as a loop too (default: the plain rule). */
  constructor(private readonly opts: { now?: () => number; waitMs?: number } = {}) {}

  tool(name: string, input: unknown): 'tool' | null {
    if (!name || input === undefined || input === null) { this.last = ''; this.count = 0; return null; }
    const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)])) : value;
    const key = createHash('sha256').update(JSON.stringify([name, canonical(input)])).digest('hex');
    const now = this.opts.now?.() ?? Date.now();
    if (key === this.last) this.count++;
    else { this.count = 1; this.since = now; }
    this.last = key;
    if (WAIT_TOOL.test(name) && now - this.since < (this.opts.waitMs ?? 0)) return null;
    return this.count >= 5 ? 'tool' : null;
  }

  text(delta: string): 'text' | null {
    this.tail = (this.tail + delta).slice(-12000);
    // A meaningful contiguous block repeated ten times, independent of transport chunks.
    for (let size = 20; size <= Math.min(1000, Math.floor(this.tail.length / 10)); size++) {
      const block = this.tail.slice(-size);
      if (block.trim().length >= 20 && this.tail.endsWith(block.repeat(10))) return 'text';
    }
    return null;
  }
}
