import { join } from 'node:path';
import type { DeskStore } from './index.js';
import { eventsSince } from './events-since.js';

const KST_OFFSET_MS = 9 * 3_600_000; // not-policy: UTC+9 offset in ms
const DAY_MS = 24 * 3_600_000; // not-policy: ms per day

export interface ReclaimLossSummary {
  day: string;
  lost: number;
  byKind: Record<string, number>;
  byHost: Record<string, number>;
}

/** Current calendar date in Korea (UTC+9) as YYYY-MM-DD. */
export function kstDay(nowMs = Date.now()): string {
  return new Date(nowMs + KST_OFFSET_MS).toISOString().slice(0, 10);
}

function kstDayBounds(day: string): { startMs: number; endMs: number } {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) {
    throw new Error(`Invalid day "${day}": expected YYYY-MM-DD`);
  }
  const startMs = Date.parse(`${day}T00:00:00+09:00`);
  if (!Number.isFinite(startMs) || kstDay(startMs) !== day) {
    throw new Error(`Invalid day "${day}": expected YYYY-MM-DD`);
  }
  return { startMs, endMs: startMs + DAY_MS };
}

/**
 * Count jobs taken back from a reclaimed spot on one KST day.
 * Reads via `eventsSince` on the desk store's `events.jsonl` and propagates read errors.
 */
export function readReclaimLosses(store: Pick<DeskStore, 'root'>, day = kstDay()): ReclaimLossSummary {
  const { startMs, endMs } = kstDayBounds(day);
  const text = eventsSince(join(store.root, 'events.jsonl'), startMs, undefined, 'placement');
  const seen = new Set<string>();
  const byKind: Record<string, number> = {};
  const byHost: Record<string, number> = {};
  let lost = 0;

  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (row.ev !== 'infra_interrupted' || row.reason !== 'spot-reclaimed') continue;
    if (typeof row.at !== 'string') continue;
    const atMs = Date.parse(row.at);
    if (!Number.isFinite(atMs) || atMs < startMs || atMs >= endMs) continue;
    if (typeof row.key !== 'string' || row.attempt === undefined || row.attempt === null) continue;
    const attemptKey = `${row.key}\0${String(row.attempt)}`;
    if (seen.has(attemptKey)) continue;
    seen.add(attemptKey);

    lost += 1;
    if (typeof row.kind === 'string' && row.kind) {
      byKind[row.kind] = (byKind[row.kind] ?? 0) + 1;
    }
    if (typeof row.host === 'string' && row.host) {
      byHost[row.host] = (byHost[row.host] ?? 0) + 1;
    }
  }

  return { day, lost, byKind, byHost };
}

export function formatReclaimLosses(summary: ReclaimLossSummary): string {
  const kinds = Object.entries(summary.byKind).map(([k, v]) => `${k} ${v}`).join(', ') || '-';
  const hosts = Object.entries(summary.byHost).map(([h, v]) => `${h} ${v}`).join(', ') || '-';
  return `${summary.day} · lost ${summary.lost} · kind ${kinds} · host ${hosts}`;
}
