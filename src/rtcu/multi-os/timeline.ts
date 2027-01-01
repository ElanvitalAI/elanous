/** Observations must be timestamped by the Mac, including observations of the guest. */
export interface TimelineStep {
  readonly computer: 'mac' | 'windows';
  /** Human-facing description, not a command or machine path. */
  readonly description: string;
  readonly result: string;
  readonly startedAt: number | null;
  readonly endedAt: number | null;
}

export interface TimelineTransfer {
  readonly from: 'mac' | 'windows';
  readonly to: 'mac' | 'windows';
  /** File name only, not a path. */
  readonly name: string;
  readonly bytes: number | null;
  readonly at: number;
}

export interface TimelineWait {
  readonly reason: string;
  readonly startedAt: number;
  readonly endedAt: number | null;
}

export interface TimelineLine {
  readonly at: number | null;
  readonly text: string;
}

const computerName = (computer: 'mac' | 'windows') => computer === 'mac' ? 'This Mac' : 'Windows';

/** Fold host-clock observations without using, inferring, or filling in guest times.
 * Unknown endpoints make duration metrics unavailable rather than partial measurements.
 */
export function buildTimeline(steps: readonly TimelineStep[], transfers: readonly TimelineTransfer[], waits: readonly TimelineWait[]) {
  const lines: TimelineLine[] = [
    ...steps.map(step => ({ at: step.startedAt, text: `${computerName(step.computer)}: ${step.description} — ${step.result}` })),
    ...transfers.map(transfer => ({ at: transfer.at, text: `${computerName(transfer.from)} → ${computerName(transfer.to)}: ${transfer.name} (${transfer.bytes === null ? 'size not looked at' : `${transfer.bytes} bytes`})` })),
  ];
  // Stable ties preserve input order; observations without a time follow the timed ones.
  lines.sort((a, b) => a.at === null ? (b.at === null ? 0 : 1) : b.at === null ? -1 : a.at - b.at);
  const complete = steps.length > 0 && steps.every(step => step.startedAt !== null && step.endedAt !== null && Number.isFinite(step.startedAt) && Number.isFinite(step.endedAt) && step.endedAt >= step.startedAt);
  let totalMs: number | null = null;
  let overlapMs: number | null = null;
  if (complete) {
    totalMs = Math.max(...steps.map(step => step.endedAt!)) - Math.min(...steps.map(step => step.startedAt!));
    // Sweep the union of intervals on each computer, so overlapping rows are not double-counted.
    const boundaries = steps.flatMap(step => [step.startedAt!, step.endedAt!]).sort((a, b) => a - b);
    overlapMs = 0;
    for (let i = 1; i < boundaries.length; i++) {
      const start = boundaries[i - 1]!, end = boundaries[i]!;
      if (steps.some(s => s.computer === 'mac' && s.startedAt! < end && s.endedAt! > start)
        && steps.some(s => s.computer === 'windows' && s.startedAt! < end && s.endedAt! > start)) overlapMs += end - start;
    }
  }
  const waitsComplete = waits.every(wait => Number.isFinite(wait.startedAt) && wait.endedAt !== null && Number.isFinite(wait.endedAt) && wait.endedAt >= wait.startedAt);
  const longestWait = waitsComplete && waits.length
    ? waits.map(wait => ({ reason: wait.reason, durationMs: wait.endedAt! - wait.startedAt })).reduce((a, b) => a.durationMs >= b.durationMs ? a : b)
    : null;
  return { lines, totalMs, overlapMs, longestWait, waitsLookedAt: waitsComplete && waits.length > 0 };
}

export interface TimelineObservations {
  readonly steps: readonly TimelineStep[];
  readonly transfers: readonly TimelineTransfer[];
  /** Missing means waits were not looked at; an empty array means none were observed. */
  readonly waits?: readonly TimelineWait[];
}

/** The card event is untrusted at the UI boundary. Old and single-computer cards stay unchanged. */
export function timelineFromCard(card: unknown): ReturnType<typeof buildTimeline> | null {
  if (!card || typeof card !== 'object') return null;
  const data = (card as { timeline?: unknown }).timeline;
  if (!data || typeof data !== 'object') return null;
  const { steps, transfers, waits } = data as TimelineObservations;
  const time = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 8640000000000000;
  const maybeTime = (v: unknown) => v === null || time(v);
  const computer = (v: unknown) => v === 'mac' || v === 'windows';
  const words = (v: unknown) => typeof v === 'string' && v.length > 0 && !/[\\/\r\n]/.test(v);
  if (!Array.isArray(steps) || !Array.isArray(transfers) || (waits !== undefined && !Array.isArray(waits))) return null;
  if (!steps.every(s => s && computer(s.computer) && words(s.description) && words(s.result) && maybeTime(s.startedAt) && maybeTime(s.endedAt))) return null;
  if (!steps.some(s => s.computer === 'mac') || !steps.some(s => s.computer === 'windows')) return null;
  if (!transfers.every(t => t && computer(t.from) && computer(t.to) && t.from !== t.to && words(t.name) && time(t.at) && (t.bytes === null || Number.isSafeInteger(t.bytes) && t.bytes >= 0))) return null;
  if (waits && !waits.every(w => w && words(w.reason) && time(w.startedAt) && maybeTime(w.endedAt))) return null;
  const result = buildTimeline(steps, transfers, waits ?? []);
  return { ...result, waitsLookedAt: waits !== undefined && waits.every(w => w.endedAt !== null && w.endedAt >= w.startedAt) };
}
