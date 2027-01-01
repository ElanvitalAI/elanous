import { createHmac } from 'node:crypto';

/** An in-memory building block for an hour of app traffic. It does not write to disk. */
export interface HourNumbers {
  readonly hour: string;
  readonly requests: number;
  readonly visitors: readonly string[];
  readonly answers: Readonly<{ '2xx': number; '4xx': number; '5xx': number }>;
  readonly durationsMs: readonly number[];
  readonly bytesOut: number;
}

/** The caller must provide a different secret salt for each app and UTC day. */
export function visitorForDay(address: string, dailySalt: Uint8Array): string {
  if (dailySalt.byteLength < 32) throw new Error('daily salt must contain at least 32 bytes');
  return createHmac('sha256', dailySalt).update(address).digest('hex');
}

export function emptyHour(time: Date): HourNumbers {
  return { hour: time.toISOString().slice(0, 13) + ':00:00.000Z', requests: 0, visitors: [],
    answers: { '2xx': 0, '4xx': 0, '5xx': 0 }, durationsMs: [], bytesOut: 0 };
}

/** Record an ended response. Raw addresses, request paths, queries and bodies are not accepted. */
export function addAnswer(hour: HourNumbers, visitor: string | null, status: number, durationMs: number, bytesOut: number): HourNumbers {
  if (visitor !== null && !/^[0-9a-f]{64}$/.test(visitor)) throw new Error('visitor must be a daily digest');
  if (!Number.isInteger(status) || status < 100 || status > 599 || !Number.isFinite(durationMs) || durationMs < 0 || !Number.isSafeInteger(bytesOut) || bytesOut < 0) {
    throw new Error('invalid response measurements');
  }
  const answers = { ...hour.answers };
  if (status >= 200 && status < 300) answers['2xx']++;
  if (status >= 400 && status < 500) answers['4xx']++;
  if (status >= 500) answers['5xx']++;
  return { ...hour, requests: hour.requests + 1, visitors: visitor && !hour.visitors.includes(visitor) ? [...hour.visitors, visitor] : hour.visitors,
    answers, durationsMs: [...hour.durationsMs, durationMs], bytesOut: hour.bytesOut + bytesOut };
}

/** Nearest-rank percentile; an empty hour has no measured answer time. */
export function percentile(hour: HourNumbers, fraction: number): number | null {
  if (!Number.isFinite(fraction) || fraction <= 0 || fraction > 1) throw new Error('invalid percentile');
  if (!hour.durationsMs.length) return null;
  const sorted = [...hour.durationsMs].sort((a, b) => a - b);
  return sorted[Math.ceil(fraction * sorted.length) - 1]!;
}
