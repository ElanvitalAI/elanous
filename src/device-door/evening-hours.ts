import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { guestsNow } from './can-do.js';
import type { MakeDoorRule } from './door-rules.js';
import { guestsOn } from './guest-day.js';

export const LAST_CALL_MS = 15 * 60_000; // not-policy: 15-minute final-requests warning before closing

export interface EveningHours {
  readonly from: number;
  readonly until: number;
  readonly fromText: string;
  readonly untilText: string;
  readonly occasion: string;
}

export type EveningPhase = 'before' | 'open' | 'last-call' | 'closed';

export const eveningHoursFile = (root: string): string => join(root, 'device-door', 'evening-hours.json');

function put(path: string, data: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(temp, data, { mode: 0o600 });
    renameSync(temp, path);
  } finally {
    try { unlinkSync(temp); } catch { /* already renamed */ }
  }
}

export function parseClockTime(text: string): { readonly hours: number; readonly minutes: number; readonly normalized: string } {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/u.exec(text.trim());
  if (!match) throw new Error(`Invalid time "${text}"; expected 24-hour HH:MM.`);
  const hours = Number(match[1]), minutes = Number(match[2]);
  return { hours, minutes, normalized: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}` };
}

function formatClockTime(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function atLocalClock(anchorMs: number, hours: number, minutes: number): number {
  const d = new Date(anchorMs);
  d.setHours(hours, minutes, 0, 0);
  return d.getTime();
}

export function readEveningHours(root: string): EveningHours | null {
  let raw: string;
  try {
    raw = readFileSync(eveningHoursFile(root), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    return null;
  }
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const obj = v as Record<string, unknown>;
    if (
      !Number.isSafeInteger(obj.from) ||
      !Number.isSafeInteger(obj.until) ||
      (obj.until as number) <= (obj.from as number) ||
      typeof obj.fromText !== 'string' ||
      typeof obj.untilText !== 'string' ||
      typeof obj.occasion !== 'string' ||
      !obj.occasion.trim()
    ) return null;
    return {
      from: obj.from as number,
      until: obj.until as number,
      fromText: obj.fromText,
      untilText: obj.untilText,
      occasion: obj.occasion,
    };
  } catch {
    return null;
  }
}

export function clearEveningHours(root: string): boolean {
  try {
    unlinkSync(eveningHoursFile(root));
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
}

export function eveningPhase(hours: EveningHours, nowMs: number): EveningPhase {
  if (nowMs < hours.from) return 'before';
  if (nowMs >= hours.until) return 'closed';
  if (nowMs >= hours.until - LAST_CALL_MS) return 'last-call';
  return 'open';
}

export function syncEveningHours(root: string, nowMs = Date.now()): EveningHours | null {
  const hours = readEveningHours(root);
  if (!hours) return null;
  const phase = eveningPhase(hours, nowMs);
  if ((phase === 'open' || phase === 'last-call') && guestsNow(root) === 'none') {
    guestsOn(root, hours.occasion, new Date(nowMs));
  }
  return hours;
}

export function scheduleEveningHours(
  root: string,
  opts: { readonly from?: string; readonly until?: string; readonly occasion?: string },
  nowMs = Date.now(),
): EveningHours {
  const prev = readEveningHours(root);
  const occasion = opts.occasion?.trim() || prev?.occasion || 'Guests';
  let from: number;
  let fromText: string;
  let untilText: string;
  let untilParsed: { readonly hours: number; readonly minutes: number; readonly normalized: string };

  if (opts.from !== undefined) {
    const f = parseClockTime(opts.from);
    from = atLocalClock(nowMs, f.hours, f.minutes);
    fromText = f.normalized;
    const rawUntil = opts.until ?? prev?.untilText;
    if (!rawUntil) throw new Error('Please give an end time with --until (HH:MM).');
    untilParsed = parseClockTime(rawUntil);
    untilText = untilParsed.normalized;
  } else if (opts.until !== undefined) {
    untilParsed = parseClockTime(opts.until);
    untilText = untilParsed.normalized;
    if (prev) {
      from = prev.from;
      fromText = prev.fromText;
    } else {
      from = nowMs;
      fromText = formatClockTime(nowMs);
    }
  } else {
    throw new Error('Please give --from and/or --until.');
  }

  let until = atLocalClock(from, untilParsed.hours, untilParsed.minutes);
  if (until < from) {
    const nextDay = new Date(until);
    nextDay.setDate(nextDay.getDate() + 1);
    until = nextDay.getTime();
  }
  if (until <= from) throw new Error('End time (--until) must be after start time (--from).');

  const next: EveningHours = { from, until, fromText, untilText, occasion };
  put(eveningHoursFile(root), JSON.stringify(next));
  syncEveningHours(root, nowMs);
  return next;
}

export const eveningHours: MakeDoorRule = (house) => {
  if (!house.root) return {};
  const root = house.root;
  let lastPhase: EveningPhase | null = null;
  let lastUntil = '';
  syncEveningHours(root, house.now());

  const current = (): { readonly hours: EveningHours; readonly phase: EveningPhase } | null => {
    const hours = syncEveningHours(root, house.now());
    if (!hours) return null;
    return { hours, phase: eveningPhase(hours, house.now()) };
  };

  return {
    knock() {
      const state = current();
      if (!state) return undefined;
      if (state.phase === 'closed') return `Guest hours ended at ${state.hours.untilText}. Good-bye.`;
      return undefined;
    },
    says(_text, device) {
      if (device.may.includes('decide')) return undefined;
      const state = current();
      if (!state) return undefined;
      if (state.phase === 'before') return { why: 'closed', text: `Guest hours open at ${state.hours.fromText}.` };
      if (state.phase === 'closed') return { why: 'closed', text: `Guest hours ended at ${state.hours.untilText}. Good-bye.` };
      return undefined;
    },
    ticked() {
      const prevGuests = guestsNow(root);
      const state = current();
      if (!state) {
        if (lastPhase !== null) {
          lastPhase = null;
          lastUntil = '';
          house.look();
        }
        return;
      }
      if (prevGuests !== guestsNow(root) || state.phase !== lastPhase || state.hours.untilText !== lastUntil) {
        lastPhase = state.phase;
        lastUntil = state.hours.untilText;
        house.look();
      }
    },
    sees(list, device) {
      if (!device.may.includes('see')) return list;
      const hours = readEveningHours(root);
      if (!hours) return list;
      const phase = eveningPhase(hours, house.now());
      const banner =
        phase === 'before'
          ? { i: 'evening-hours', name: `Opens at ${hours.fromText}`, s: 'done' as const, front: true as const, result: { kind: 'line' as const, text: `Opens at ${hours.fromText} (until ${hours.untilText})` } }
          : phase === 'open'
            ? { i: 'evening-hours', name: `Open until ${hours.untilText}`, s: 'done' as const, front: true as const, result: { kind: 'line' as const, text: `Open until ${hours.untilText}` } }
            : phase === 'last-call'
              ? { i: 'evening-hours', name: '마지막 부탁 받습니다', s: 'done' as const, front: true as const, result: { kind: 'line' as const, text: `마지막 부탁 받습니다 (${hours.untilText}까지)` } }
              : { i: 'evening-hours', name: 'Good-bye', s: 'done' as const, front: true as const, result: { kind: 'line' as const, text: `Good-bye. Guest hours ended at ${hours.untilText}.` } };
      return [banner, ...list];
    },
  };
};
