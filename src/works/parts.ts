// WORK-PARTS — the ready parts a made page can get (first: bookings; then: requests). The AI fills in names, items, times and words;
// it writes no server. `parts.json` beside the page says what the part takes, and every rule here is read from it: by the app before
// the page is published, and by the member server after (it reads the same file and refuses a time that is not in it).
// Pure: no files, no clock of its own.

export type PartField = { readonly id: string; readonly label: string; readonly type: 'text' | 'phone' | 'email' | 'long'; readonly required: boolean; readonly max: number };
export type DayName = 'sun' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat';
type Common = { readonly id: string; readonly title: string; readonly timezone: string; readonly fields: readonly PartField[]; readonly maxOpenPerVisitor: number };
export type BookingPart = Common & {
  readonly kind: 'booking';
  /** One slot, in minutes. A service of 120 minutes takes four slots of 30. */
  readonly slotMinutes: number;
  /** Who or what can be booked at the same time (two chairs = r1, r2). */
  readonly resources: readonly string[];
  readonly hours: Readonly<Record<DayName, readonly (readonly [string, string])[]>>;
  readonly closedDates: readonly string[];
  readonly daysAhead: number;
  readonly minMinutesAhead: number;
  readonly maxSlots: number;
  readonly services: readonly { readonly id: string; readonly name: string; readonly minutes: number; readonly note?: string }[];
};
export type RequestPart = Common & { readonly kind: 'request'; readonly opensAt: string | null; readonly closesAt: string | null; readonly capacity: number | null };
export type Part = BookingPart | RequestPart;
export type PartsFile = { readonly schema: 'elanous-parts@1'; readonly parts: readonly Part[] };
/** What a visitor sent: the fields by id, and for a booking the service. */
export type PartContent = { readonly service?: string; /** Its name when it was booked; we write it, not the visitor. */ readonly serviceName?: string; readonly fields: Readonly<Record<string, string>> };
/** The four answers `elanousSite.send` can give. */
export type SendAnswer = 'done' | 'taken' | 'later' | 'closed';

export const DAYS: readonly DayName[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MAX_PARTS = 5; // not-policy: shape of parts.json, a file format
const ID = /^[a-z][a-z0-9-]{0,39}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^(?:(?:[01]\d|2[0-3]):[0-5]\d|24:00)$/;
/** `2027-01-03T14:00+09:00/r1` */
export const SLOT = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})([+-]\d{2}:\d{2})\/([a-z][a-z0-9-]{0,39})$/;

type Row = Record<string, unknown>;
const row = (v: unknown): Row | null => v && typeof v === 'object' && !Array.isArray(v) ? v as Row : null;
const words = (v: unknown, max: number): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\u0000-\u0008\u000b-\u001f]/.test(v);
const whole = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
export const minutesOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const timeOf = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const realDate = (v: unknown): v is string => typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const realZone = (v: unknown): v is string => { try { return typeof v === 'string' && !!new Intl.DateTimeFormat('en', { timeZone: v }); } catch { return false; } };

/** Every reason the file cannot be used, in words the AI that wrote it can act on. No reason = it can be used. */
export function partsProblems(value: unknown): string[] {
  const file = row(value);
  if (file?.schema !== 'elanous-parts@1' || !Array.isArray(file.parts)) return ['The file must be {"schema":"elanous-parts@1","parts":[…]}.'];
  if (file.parts.length > MAX_PARTS) return [`At most ${MAX_PARTS} parts.`];
  const out: string[] = [];
  const ids = new Set<string>();
  file.parts.forEach((raw, i) => {
    const p = row(raw);
    const at = `parts[${i}]`;
    const no = (why: string): void => { out.push(`${at}: ${why}`); };
    if (!p) { no('must be an object'); return; }
    if (typeof p.id !== 'string' || !ID.test(p.id) || ids.has(p.id)) no('id must be new, lower-case letters, digits and «-»'); else ids.add(p.id);
    if (!words(p.title, 60)) no('title is needed (up to 60 letters)');
    if (!realZone(p.timezone)) no('timezone must be a real one, for example Asia/Seoul');
    if (!whole(p.maxOpenPerVisitor, 1, 50)) no('maxOpenPerVisitor must be 1 to 50');
    const fields = Array.isArray(p.fields) ? p.fields.map(row) : [];
    if (!fields.length || fields.length > 12) no('fields must have 1 to 12 rows');
    const seen = new Set<string>();
    for (const f of fields) {
      if (!f || typeof f.id !== 'string' || !ID.test(f.id) || seen.has(f.id)) { no('each field needs its own id'); continue; }
      seen.add(f.id);
      if (!words(f.label, 60) || !['text', 'phone', 'email', 'long'].includes(String(f.type)) || typeof f.required !== 'boolean' || !whole(f.max, 1, 2000)) no(`field ${f.id} needs label, type (text, phone, email, long), required and max (up to 2000)`);
      // no part takes money or identity numbers
      if (/비밀번호|password|카드\s*번호|card\s*number|cvc|주민\s*(?:등록)?\s*번호/i.test(`${f.id} ${String(f.label)}`)) no(`field ${f.id} asks for a password, a card or an identity number. That is not allowed`);
    }
    if (!fields.some((f) => f?.required === true)) no('at least one field must be required');
    if (p.kind === 'request') {
      for (const k of ['opensAt', 'closesAt'] as const) if (p[k] !== null && (typeof p[k] !== 'string' || !/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(p[k] as string) || Number.isNaN(Date.parse(p[k] as string)))) no(`${k} must be null or a time with its zone, for example 2027-01-10T18:00+09:00`);
      if (p.capacity !== null && !whole(p.capacity, 1, 100_000)) no('capacity must be null or a whole number');
      return;
    }
    if (p.kind !== 'booking') { no('kind must be booking or request'); return; }
    const slot = whole(p.slotMinutes, 5, 240) ? p.slotMinutes : 0;
    if (!slot) no('slotMinutes must be 5 to 240');
    const resources = Array.isArray(p.resources) ? p.resources : [];
    if (!resources.length || resources.length > 20 || new Set(resources).size !== resources.length || !resources.every((r) => typeof r === 'string' && ID.test(r))) no('resources must be 1 to 20 different ids (r1, r2 …), not names');
    const hours = row(p.hours);
    let open = 0;
    for (const day of DAYS) {
      const spans = hours?.[day];
      if (!Array.isArray(spans)) { no(`hours.${day} is needed ([] = closed)`); continue; }
      let last = -1;
      for (const span of spans) {
        const ok = Array.isArray(span) && span.length === 2 && span.every((t) => typeof t === 'string' && TIME.test(t));
        const from = ok ? minutesOf(span[0]) : 0;
        const to = ok ? minutesOf(span[1]) : 0;
        if (!ok || to <= from || to > 1440 || from < last) { no(`hours.${day} must be in order, like [["10:00","13:00"],["14:00","20:00"]]`); break; }
        last = to;
        if (slot) open += Math.floor((to - from) / slot);
      }
    }
    if (!open) no('there is no open time in the week');
    if (!Array.isArray(p.closedDates) || p.closedDates.length > 400 || !p.closedDates.every(realDate)) no('closedDates must be real dates (2027-01-01)');
    if (!whole(p.daysAhead, 1, 366)) no('daysAhead must be 1 to 366');
    if (!whole(p.minMinutesAhead, 0, 60 * 24 * 30)) no('minMinutesAhead must be 0 or more');
    if (!whole(p.maxSlots, 1, 96)) no('maxSlots must be 1 to 96');
    const services = Array.isArray(p.services) ? p.services.map(row) : [];
    if (!services.length || services.length > 40) no('services must have 1 to 40 rows');
    const known = new Set<string>();
    for (const s of services) {
      if (!s || typeof s.id !== 'string' || !ID.test(s.id) || known.has(s.id) || !words(s.name, 60) || !whole(s.minutes, 1, 1440) || (s.note !== undefined && !words(s.note, 80))) { no('each service needs its own id, a name and minutes'); continue; }
      known.add(s.id);
      if (slot && whole(p.maxSlots, 1, 96) && Math.ceil((s.minutes as number) / slot) > (p.maxSlots as number)) no(`${String(s.name)} is longer than maxSlots allows`);
    }
  });
  return out;
}

/** The file as it may be used, or the reasons it may not. */
export function readParts(value: unknown): { ok: true; file: PartsFile } | { ok: false; problems: string[] } {
  const problems = partsProblems(value);
  return problems.length ? { ok: false, problems } : { ok: true, file: value as PartsFile };
}

/** `+09:00` of a wall time in a zone (summer time included). */
function offsetAt(date: string, time: string, zone: string): string {
  const wall = Date.parse(`${date}T${time}:00Z`);
  const shift = (at: number): number => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(at)).map((x) => [x.type, x.value]));
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`) - at;
  };
  let off = shift(wall);
  off = shift(wall - off);
  const m = Math.abs(off) / 60_000;
  return `${off < 0 ? '-' : '+'}${timeOf(m)}`;
}

/** Today in the part's own zone. */
export function dayIn(zone: string, now: number): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
}

/** Every start of a slot on one day, by the hours alone (not whether it is taken or too soon). */
export function daySlots(part: BookingPart, date: string): string[] {
  if (!realDate(date) || part.closedDates.includes(date)) return [];
  const out: string[] = [];
  for (const [from, to] of part.hours[DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]!]) {
    for (let m = minutesOf(from); m + part.slotMinutes <= minutesOf(to); m += part.slotMinutes) out.push(timeOf(m));
  }
  return out;
}

/** The slots one service takes from a start on one resource, or null when the day does not hold them in one piece. */
export function slotsFor(part: BookingPart, service: string, date: string, start: string, resource: string): string[] | null {
  const s = part.services.find((x) => x.id === service);
  if (!s || !part.resources.includes(resource)) return null;
  const day = new Set(daySlots(part, date));
  const out: string[] = [];
  for (let i = 0; i < Math.ceil(s.minutes / part.slotMinutes); i += 1) {
    const time = timeOf(minutesOf(start) + i * part.slotMinutes);
    if (!day.has(time)) return null;
    out.push(`${date}T${time}${offsetAt(date, time, part.timezone)}/${resource}`);
  }
  return out;
}

export const slotStart = (slot: string): number => Date.parse(slot.split('/')[0]!);

/** May these slots be asked for now? They must be exactly one service's slots, open, not too soon and not too far away. */
export function slotsAllowed(part: BookingPart, content: PartContent, slots: readonly string[], now: number): boolean {
  const first = SLOT.exec(slots[0] ?? '');
  if (!first || !content.service) return false;
  const want = slotsFor(part, content.service, first[1]!, first[2]!, first[4]!);
  if (!want || want.length !== slots.length || want.length > part.maxSlots || want.some((s, i) => s !== slots[i])) return false;
  const start = slotStart(slots[0]!);
  const days = (Date.parse(`${first[1]}T00:00:00Z`) - Date.parse(`${dayIn(part.timezone, now)}T00:00:00Z`)) / 86_400_000;
  return start >= now + part.minMinutesAhead * 60_000 && days >= 0 && days <= part.daysAhead;
}

/** The content with only the part's own fields, trimmed; or the ids of the fields that are missing or wrong. */
export function readContent(part: Part, value: unknown): { ok: true; content: PartContent } | { ok: false; fields: string[] } {
  const v = row(value);
  const given = row(v?.fields) ?? {};
  const bad: string[] = [];
  const fields: Record<string, string> = {};
  for (const f of part.fields) {
    const text = typeof given[f.id] === 'string' ? (given[f.id] as string).trim() : '';
    if (!text) { if (f.required) bad.push(f.id); continue; }
    const digits = text.replace(/\D/g, '').length;
    if (text.length > f.max || (f.type === 'phone' && (!/^[+\d][\d\s().-]*$/.test(text) || digits < 7 || digits > 15)) || (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text))) bad.push(f.id);
    else fields[f.id] = text;
  }
  const service = part.kind === 'booking' ? part.services.find((s) => s.id === v?.service) : undefined;
  if (part.kind === 'booking' && !service) bad.push('service');
  return bad.length ? { ok: false, fields: bad } : { ok: true, content: { ...(service ? { service: service.id, serviceName: service.name } : {}), fields } };
}
