/**
 * LANDING-REFUSAL-WAITS. S: every refused pull request got a repair cell at once. C: 238 of 297 such cells in a day were for a missing or an old
 * check, and 216 of those pull requests landed within 6 hours. Q: which refusal needs a cell? A: the one that still stands after the wait.
 * Observe = the waiting ones with their age (`eln land graph status`) · decide = graphs/policies/repair-cell-wait.yaml · recover = after the wait the cell
 * is made as before; an unreadable record holds nothing back.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse } from 'yaml';
import { policiesDir, withOpsValues } from '../kit/ops-values/reader.js';

const HOUR = 3_600_000, KEEP = 48 * HOUR;
export interface RefusalWaitPolicy { readonly classes: readonly string[]; readonly hours: number; readonly hoursFromFirst: number }
/** `first` = the very first refusal for a missing or old check · `headAt` = the first one of this head · `seen` = the last one. */
export interface RefusalWait { readonly first: string; readonly head: string; readonly headAt: string; readonly seen: string; readonly cls: string }
export type RefusalWaits = Readonly<Record<string, RefusalWait>>;
export interface RefusalWaitDeps { policy(): RefusalWaitPolicy; read(): RefusalWaits; write(waits: RefusalWaits): void; now(): Date }

export function loadRefusalWaitPolicy(path = join(policiesDir(), 'repair-cell-wait.yaml'), stateRoot?: string): RefusalWaitPolicy {
  const y = withOpsValues('repair-cell-wait.yaml', parse(readFileSync(path, 'utf8')), { stateRoot }) as { classes?: unknown; hours?: unknown; hours_from_first?: unknown };
  const hours = (v: unknown, key: string): number => { if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`repair-cell-wait.yaml: ${key} is no number of hours`); return v; };
  if (!Array.isArray(y.classes) || !y.classes.every(c => typeof c === 'string')) throw new Error('repair-cell-wait.yaml: classes is no list of refusals');
  return { classes: y.classes as string[], hours: hours(y.hours, 'hours'), hoursFromFirst: hours(y.hours_from_first, 'hours_from_first') };
}

/** Milliseconds this refusal still waits; 0 or less = it gets its cell now. */
export const waitLeft = (w: RefusalWait, p: RefusalWaitPolicy, now: number): number =>
  Math.min(Date.parse(w.headAt) + p.hours * HOUR, Date.parse(w.first) + p.hoursFromFirst * HOUR) - now;

const inHours = (ms: number): string => (Math.max(0, ms) / HOUR).toFixed(1) + ' h';
export const waitLine = (pr: string, w: RefusalWait, p: RefusalWaitPolicy, now: number): string =>
  `#${pr} @${w.head.slice(0, 12)} ${w.cls} for ${inHours(now - Date.parse(w.headAt))}, first refused ${inHours(now - Date.parse(w.first))} ago · repair cell in ${inHours(waitLeft(w, p, now))}`;

export interface Refusal { readonly pr: { readonly number: number; readonly head: string }; readonly cls: string }
/** Which refusals still wait, and what is remembered about them afterwards. */
export function sortWaits(refused: readonly Refusal[], before: RefusalWaits, p: RefusalWaitPolicy, now: Date): { waiting: { pr: number; why: string }[]; after: RefusalWaits } {
  const at = now.toISOString(), ms = now.getTime(), waiting: { pr: number; why: string }[] = [];
  const after: Record<string, RefusalWait> = Object.fromEntries(Object.entries(before).filter(([, w]) => ms - Date.parse(w.seen) < KEEP));
  for (const r of refused) {
    if (!p.classes.includes(r.cls)) continue;
    const key = String(r.pr.number), had = after[key];
    const w: RefusalWait = { first: had?.first ?? at, head: r.pr.head, headAt: had?.head === r.pr.head ? had.headAt : at, seen: at, cls: r.cls };
    after[key] = w;
    if (waitLeft(w, p, ms) > 0) waiting.push({ pr: r.pr.number, why: waitLine(key, w, p, ms) });
  }
  return { waiting, after };
}

export function fileRefusalWaits(home: string, stateRoot?: string): RefusalWaitDeps {
  const file = join(home, 'repair-waits.json');
  return {
    policy: () => loadRefusalWaitPolicy(undefined, stateRoot),
    read: () => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as RefusalWaits : {},
    write: waits => { mkdirSync(dirname(file), { recursive: true }); const next = `${file}.${process.pid}.tmp`; writeFileSync(next, `${JSON.stringify(waits)}\n`); renameSync(next, file); },
    now: () => new Date(),
  };
}

/** The waiting refusals seen in the last hour, the oldest first. */
export function waitingRefusals(deps: RefusalWaitDeps): string[] {
  try {
    const p = deps.policy(), now = deps.now().getTime();
    return Object.entries(deps.read()).filter(([, w]) => now - Date.parse(w.seen) < HOUR && waitLeft(w, p, now) > 0)
      .sort(([, a], [, b]) => Date.parse(a.first) - Date.parse(b.first)).map(([pr, w]) => waitLine(pr, w, p, now));
  } catch (error) { return [`the waiting refusals cannot be read: ${String(error).slice(0, 160)}`]; }
}
