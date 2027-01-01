// LIVE-EYES-TALK — what a live talk costs. The service bills by time and reports the seconds; where a report is missing or old, the clock
// counts, never zero. One line per talk when it begins, every few seconds while it runs, and when it ends: a daemon that dies loses little.
import { mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';

export interface Prices { readonly voice: number; readonly seeing: number; readonly standby: number }
export interface Usage { readonly seconds?: number; readonly active_seconds?: number; readonly paused_seconds?: number; readonly video_seconds?: number }
export interface TalkRow { readonly kind: 'live-eyes.talk@1'; readonly id: string; readonly step: 'begin' | 'so-far' | 'end'; readonly at: string; readonly seconds: number; readonly usd: number; readonly counted: 'reported' | 'clock'; readonly why?: string }

const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);

/** Money of a talk: the reported seconds, and the time since that report by the clock at the dearest rate. */
export function costOf(prices: Prices, usage: Usage | null, sinceReportSeconds: number): number {
  const paused = count(usage?.paused_seconds), active = usage?.active_seconds === undefined ? Math.max(0, count(usage?.seconds) - paused) : count(usage.active_seconds);
  const reported = active * prices.voice + count(usage?.video_seconds) * prices.seeing + paused * prices.standby;
  return (reported + count(sinceReportSeconds) * (prices.voice + prices.seeing)) / 60;
}

const file = (root: string): string => join(root, 'live-eyes', 'talks.jsonl');
const limitFile = (root: string): string => join(root, 'live-eyes', 'daily-limit.json');

export function readDailyLimit(root: string, fallback: number): number {
  let text: string;
  try { text = readFileSync(limitFile(root), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return fallback; throw error; }
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('Invalid live-eyes daily limit');
  return value;
}

export function writeDailyLimit(root: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) throw new Error('Invalid live-eyes daily limit');
  mkdirSync(dirname(limitFile(root)), { recursive: true });
  const temporary = `${limitFile(root)}.${randomUUID()}.tmp`;
  try { writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' }); renameSync(temporary, limitFile(root)); }
  catch (error) { try { unlinkSync(temporary); } catch {} throw error; }
}
export function writeRow(root: string, row: TalkRow): void {
  if (!/^[a-zA-Z0-9-]+$/.test(row.id)) throw new Error('Invalid live-eyes talk id');
  const dir = join(root, 'live-eyes', 'talks');
  mkdirSync(dir, { recursive: true });
  const target = join(dir, `${row.id}.json`), temporary = join(dir, `.${randomUUID()}.tmp`);
  try { writeFileSync(temporary, JSON.stringify(row), { mode: 0o600, flag: 'wx' }); renameSync(temporary, target); }
  catch (error) { try { unlinkSync(temporary); } catch {} throw error; }
}
export function readRows(root: string): TalkRow[] {
  let text = '';
  try { text = readFileSync(file(root), 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const dir = join(root, 'live-eyes', 'talks');
  let names: string[] = [];
  try { names = readdirSync(dir).filter(name => name.endsWith('.json')); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const lines = [...text.split('\n').filter(line => line.trim().length > 0), ...names.map(name => readFileSync(join(dir, name), 'utf8'))];
  const rows = lines.map((line) => {
    const row = JSON.parse(line) as TalkRow;
    if (!row || row.kind !== 'live-eyes.talk@1' || typeof row.id !== 'string' || !row.id || !['begin', 'so-far', 'end'].includes(row.step) || typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at)) || typeof row.seconds !== 'number' || !Number.isFinite(row.seconds) || row.seconds < 0 || typeof row.usd !== 'number' || !Number.isFinite(row.usd) || row.usd < 0 || !['reported', 'clock'].includes(row.counted)) throw new Error('Invalid live-eyes ledger row');
    return row;
  });
  return [...new Map(rows.map(row => [row.id, row])).values()];
}
const dayOf = (at: Date): string => `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`;
/** Money of the day of `now`, on this computer's calendar: the last line of each talk counts. */
export function spentOn(rows: readonly TalkRow[], now: Date): number {
  const last = new Map<string, number>();
  for (const row of rows) if (dayOf(new Date(row.at)) === dayOf(now)) last.set(row.id, count(row.usd));
  return [...last.values()].reduce((sum, usd) => sum + usd, 0);
}
