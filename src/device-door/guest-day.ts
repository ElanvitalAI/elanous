import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, openSync, fstatSync, closeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { canDoFile, guestDayBefore, guestsNow, guestsOrUnknown, HOME_GRAPHS, readCanDo, names } from './can-do.js';
import { clearEveningHours, eveningPhase, readEveningHours } from './evening-hours.js';
import { isOnBattery } from './stay-awake.js';
import { resetHouseCount } from './house-count.js';
import { beginRefusalCount, withGuestDayLock } from './guest-refusals.js';
import { beginGuestWaitTotals } from './guest-wait-totals.js';

type Saved = { can: string | null; occasion: string | null; since: string };
const occasion = (root: string) => join(root, 'occasion.txt');
function readOptional(path: string): Buffer | null {
  try { return readFileSync(path); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
}
function put(path: string, data: Buffer | string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  try { writeFileSync(temp, data, { mode: 0o600 }); renameSync(temp, path); } finally { try { unlinkSync(temp); } catch { /* already renamed */ } }
}
function restore(path: string, data: string | null): void {
  if (data === null) { try { unlinkSync(path); } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; } }
  else put(path, Buffer.from(data, 'base64'));
}
function saved(root: string): Saved | null {
  const raw = readOptional(guestDayBefore(root));
  if (!raw) return null;
  const s = JSON.parse(raw.toString()) as Saved;
  if (!s || (s.can !== null && typeof s.can !== 'string') || (s.occasion !== null && typeof s.occasion !== 'string') || typeof s.since !== 'string') throw new Error('Guest-day backup is unreadable; it was not overwritten.');
  return s;
}
const goodCopy = (root: string) => join(root, 'device-door', 'can-do.good.json');
function goodList(path: string): Record<string, unknown> | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    if (process.platform !== 'win32' && (fstatSync(fd).mode & 0o022)) return null;
    const value: unknown = JSON.parse(readFileSync(fd, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    return names(record.ko).length && names(record.en).length ? record : null;
  } catch { return null; } finally { if (fd !== undefined) closeSync(fd); }
}
/** One owner press reserves at most one local pairing, until two minutes have elapsed. */
export function guestDayAdmission(root: string | undefined, now: () => number) {
  let until = 0;
  return {
    open(): number { until = now() + 120_000; return until; }, // not-policy: explicit two-minute admission window
    reset(): void { until = 0; },
    guest(): boolean { return !!root && !!readCanDo(root).guests; },
    allowed(): boolean { return until > now(); },
    take(): number { const end = until; until = 0; return end; },
  };
}
export const GUEST_DAY_REFUSAL = '지금은 새 기기를 받지 않습니다';
type Read = { readonly bytes: Buffer | null; /** null: it cannot be read as a list of wishes. */ readonly value: Record<string, unknown> | null };
function readFile(root: string): Read {
  let bytes: Buffer | null = null;
  try {
    bytes = readOptional(canDoFile(root));
    const value: unknown = bytes ? JSON.parse(bytes.toString()) : {};
    return { bytes, value: value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null };
  } catch { return { bytes, value: null }; }
}
/** What cannot be read is kept beside the file, never thrown away. A file that can be copied stays in its place until the new one is there: no moment without guests in between. */
function keepAside(root: string, bytes: Buffer | null): void {
  const path = canDoFile(root), aside = `${path}.unreadable-${Date.now()}`;
  if (bytes) put(aside, bytes); else renameSync(path, aside);
}
/** An ordinary day again: what can be read is kept and written privately, without a word about guests. */
function writeAnew(root: string): void {
  const path = canDoFile(root), { bytes, value } = readFile(root);
  if (!value) { keepAside(root, bytes); restore(path, null); return; }
  const { guests, ...rest } = value;
  put(path, guests === undefined && bytes ? bytes : JSON.stringify(rest));
}
export function guestsOn(root: string, text: string, now = new Date()): string | undefined {
  return withGuestDayLock(root, () => guestsOnLocked(root, text, now));
}
function guestsOnLocked(root: string, text: string, now: Date): string | undefined {
  if (!text.trim()) throw new Error('Please give an occasion with --occasion.');
  const previous = saved(root);
  if (!previous) { beginRefusalCount(root, now.toISOString()); beginGuestWaitTotals(root, now.toISOString()); }
  const { bytes: can, value } = readFile(root);
  if (!value) keepAside(root, can);
  const good = value ? goodList(canDoFile(root)) : null;
  const recovered = !value ? goodList(goodCopy(root)) : null;
  // Enable privacy first; a failed subsequent write must not expose a guest sentence.
  put(canDoFile(root), JSON.stringify({ graphs: HOME_GRAPHS, ...(recovered ?? value), guests: true }));
  if (!previous) {
    resetHouseCount(root);
    const oldOccasion = readOptional(occasion(root));
    put(guestDayBefore(root), JSON.stringify({ can: can?.toString('base64') ?? null, occasion: oldOccasion?.toString('base64') ?? null, since: now.toISOString() }));
  }
  if (good) put(goodCopy(root), JSON.stringify(good));
  put(occasion(root), text);
  if (!value) return recovered
    ? `The guest file was broken. The last good list was put back: ${names(recovered.en).join(', ')}.`
    : `The guest file was broken and there is no good copy. Copy the prepared can-do.json of this occasion to ${canDoFile(root)}, then run this command again.`;
}
/** The owner's own choice of what a guest's sentence may start. It also stands in what comes back after the evening, so that the next evening has it too. */
export function setGuestGraphs(root: string, graphs: readonly string[]): void {
  return withGuestDayLock(root, () => {
    const { value } = readFile(root), before = saved(root);
    if (!value) throw new Error('The guest file cannot be read; nothing was changed.');
    put(canDoFile(root), JSON.stringify({ ...value, graphs }));
    if (!before) return;
    const old: unknown = before.can === null ? {} : JSON.parse(Buffer.from(before.can, 'base64').toString());
    if (old && typeof old === 'object' && !Array.isArray(old)) put(guestDayBefore(root), JSON.stringify({ ...before, can: Buffer.from(JSON.stringify({ ...old, graphs })).toString('base64') }));
  });
}
export function guestsOff(root: string): void {
  return withGuestDayLock(root, () => guestsOffLocked(root));
}
function guestsOffLocked(root: string): void {
  const clearedHours = clearEveningHours(root);
  const before = saved(root), broken = guestsNow(root) === 'unknown';
  if (!before && broken) return writeAnew(root);
  if (!before) {
    if (clearedHours) return;
    throw new Error('No guest-day backup found; nothing was changed.');
  }
  restore(occasion(root), before.occasion);
  if (broken) writeAnew(root); // set aside first: something that is no file could not be written over
  restore(canDoFile(root), before.can);
  if (guestsNow(root) === 'unknown') writeAnew(root);
  const history = join(root, 'device-door', 'guest-day-intervals.json');
  const raw = readOptional(history);
  const intervals: unknown = raw ? JSON.parse(raw.toString()) : [];
  if (!Array.isArray(intervals) || intervals.some((item) => !item || typeof item.since !== 'string' || typeof item.until !== 'string')) throw new Error('Guest-day intervals are unreadable; the backup was not removed.');
  if (!intervals.some((item) => item.since === before.since)) put(history, JSON.stringify([...intervals, { since: before.since, until: new Date().toISOString() }]));
  unlinkSync(guestDayBefore(root));
}
export function guestsStatus(root: string, nowOrOptions: number | { readonly onBattery?: () => boolean } = Date.now()): string {
  const nowMs = typeof nowOrOptions === 'number' ? nowOrOptions : Date.now();
  const options = typeof nowOrOptions === 'number' ? undefined : nowOrOptions;
  const now = guestsOrUnknown(root), hours = readEveningHours(root);
  const untilSuffix = hours ? ` Scheduled until ${hours.untilText}.` : '';
  if (now === 'unknown') return `Guest status is unknown: the can-do file ${guestsNow(root) === 'none' ? 'is gone or says nothing of guests although the guest day was never ended' : 'cannot be read, or others may write it'}. Until it is mended Elanous acts as if guests are here. To mend it, run \`eln guests off\`, or with guests \`eln guests on --occasion "<text>"\`.${untilSuffix}`;
  try {
    const can = readCanDo(root), before = saved(root);
    if (hours) {
      const phase = eveningPhase(hours, nowMs);
      if (phase === 'before') return `Guests are scheduled from ${hours.fromText} until ${hours.untilText}.`;
      if (phase === 'closed') return `Guest hours ended at ${hours.untilText} (run \`eln guests off\` to clear).`;
      return `Guests are here${before ? ` since ${before.since}` : ''}, until ${hours.untilText}; they may ask for ${can.en.join(', ')}.`;
    }
    if (now !== 'here') return 'Guests are not here.';
    const battery = (options?.onBattery ?? isOnBattery)();
    return `Guests are here${before ? ` since ${before.since}` : ' (since unknown)'}; no closing time is scheduled; they may ask for ${can.en.join(', ')}. 잠들지 않게 하고 있습니다.${battery ? ' On battery, the lid and the battery still decide.' : ''}`;
  } catch { return 'Guest status is unknown: the guest-day backup cannot be read.'; }
}
