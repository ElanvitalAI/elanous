import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TalkRow } from './money.js';

const reasons = new Set(['person', 'day-limit', 'credits-exhausted', 'quiet', 'page-gone', 'not-watched', 'service', 'daemon-stopped', 'guest-unavailable', 'guest-unknown']);
const number = (value: unknown): number | null => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const sameDay = (a: Date, b: Date): boolean => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Read only the known ledger fields: never return transcript or arbitrary recorded text. */
export function talksToday(root: string, now = new Date()) {
  const latest = new Map<string, TalkRow>();
  let text: string;
  try { text = readFileSync(join(root, 'live-eyes', 'talks.jsonl'), 'utf8'); } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    text = '';
  }
  let damaged = false;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row: TalkRow;
    try { row = JSON.parse(line) as TalkRow; } catch { damaged = true; continue; }
    if (!row || typeof row !== 'object' || row.kind !== 'live-eyes.talk@1') { damaged = true; continue; }
    if (typeof row.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.id) || typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at))) { damaged = true; continue; }
    if (!sameDay(new Date(row.at), now)) continue;
    if (!['begin', 'so-far', 'end'].includes(row.step)) { damaged = true; continue; }
    latest.set(row.id, row);
  }
  const talks = [...latest.values()].map(row => ({
    id: row.id, seconds: number(row.seconds), usd: row.step === 'end' ? number(row.usd) : null,
    firstSoundMs: null, jobs: null,
    reason: row.step === 'end' ? (typeof row.why === 'string' && reasons.has(row.why) ? row.why : 'unknown') : 'open-or-lost',
  })).sort((a, b) => Number(['day-limit', 'credits-exhausted'].includes(b.reason)) - Number(['day-limit', 'credits-exhausted'].includes(a.reason)));
  const sum = (values: (number | null)[]) => values.some(value => value === null) ? null : values.reduce<number>((total, value) => total + (value ?? 0), 0);
  return { talks, damaged, totals: { seconds: damaged ? null : sum(talks.map(talk => talk.seconds)), usd: damaged ? null : sum(talks.map(talk => talk.usd)) } };
}
