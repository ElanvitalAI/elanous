/**
 * Reminders: records that say a date passed or a number is too low (DIRECTOR 12-31).
 *
 * S: «TRAIN-MANAGER does not close «pr-held» in time» and «Fleet canary below target» come into the failure inbox like failures.
 * C: nothing in them says what broke, so the repair captain and the sweep spent AI turns on them and found nothing.
 * A: they keep their record and their count, but no classification, goal or captain. The owner gets one line a day for those seen in the last day.
 * 세 얼굴: 관측 = `eln fail reminders` / 판단 근거 = failure-inbox.yaml#reminder_lines / 수복과 인계 = the owner's daily line.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { appendOnce } from '../../msg/append-once.js';
import { openMsgStore } from '../../msg/msg-store.js';
import { policiesDir } from '../ops-values/reader.js';
import type { Failure } from './index.js';

const read = (name: string): Record<string, unknown> => parse(readFileSync(join(policiesDir(), name), 'utf8')) as Record<string, unknown>;
const lines = ((read('failure-inbox.yaml').reminder_lines ?? []) as string[]).map(l => new RegExp(l, 'u'));
const DAY = 24 * 3_600_000; // not-policy: unit conversion

export const isReminder = (row: Pick<Failure, 'kind' | 'line'>): boolean => row.kind === 'loop' && lines.some(l => l.test(row.line));

/** Who answers for it: the seat the record names, or the owner WATCH has for that line. */
export function reminderOwner(row: Pick<Failure, 'line' | 'ref'>): string {
  const seat = /^owner-sla:([^:]+)/u.exec(row.ref ?? '')?.[1];
  if (seat) return seat;
  const watch = read('watch-heal.yaml') as { fallback_owner: string; recipes: Record<string, { owner: string } | undefined> };
  return watch.recipes[row.line]?.owner ?? watch.fallback_owner;
}

export interface Reminder { id: string; owner: string; line: string; count: number; since: string; lastSeen: string }
/** Open reminders, the latest first. */
export function reminders(rows: Iterable<Failure>): Reminder[] {
  return [...rows].filter(r => r.closed === undefined && isReminder(r)).sort((a, b) => (b.lastSeen ?? b.submitted) - (a.lastSeen ?? a.submitted))
    .map(r => ({ id: r.id, owner: reminderOwner(r), line: r.line, count: r.count, since: new Date(r.submitted).toISOString(), lastSeen: new Date(r.lastSeen ?? r.submitted).toISOString() }));
}

/** One line to each owner a day (the day turns at 09:00 in Seoul), about what was seen in the day before it. Returns the owners written to. */
export function remindOwners(root: string, now: number, rows: Iterable<Failure>): string[] {
  const byOwner = new Map<string, Reminder[]>();
  for (const r of reminders(rows)) if (now - Date.parse(r.lastSeen) < DAY) byOwner.set(r.owner, [...byOwner.get(r.owner) ?? [], r]);
  if (!byOwner.size) return [];
  mkdirSync(join(root, 'msg'), { recursive: true });
  const store = openMsgStore(join(root, 'msg', 'messages.db')), day = new Date(now).toISOString().slice(0, 10); // not-policy: the date of an ISO time
  try {
    return [...byOwner].filter(([owner, list]) => {
      const key = `failure-reminders:${owner}:${day}`;
      return appendOnce(store, key, () => ({ from: 'RECOVERY', to: owner, kind: 'coord', intent: 'info', refs: [key],
        body: `Reminders of the last day, ${list.length}: ${list.map(r => `${r.line} (${r.count} times)`).join('; ')}. The list: eln fail reminders` })).fresh;
    }).map(([owner]) => owner);
  } finally { store.close(); }
}
