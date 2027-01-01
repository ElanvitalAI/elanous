// An iCalendar file is untrusted shared material, not a calendar to import or execute.
export interface SharedDate {
  readonly title: string;
  /** The original iCalendar date/time value and its TZID, if present. */
  readonly start: CalendarTime;
  readonly end?: CalendarTime;
  readonly place?: string;
  readonly eventCount: number;
}
export interface CalendarTime { readonly value: string; readonly timeZone?: string }

const unescapeValue = (value: string): string => value.replace(/\\([nN,;\\])/g, (_, c: string) => c === 'n' || c === 'N' ? '\n' : c);
const time = (header: string, value: string): CalendarTime | undefined => {
  if (!/^\d{8}(?:T\d{6}Z?)?$/.test(value)) return undefined;
  const zone = /(?:^|;)TZID=(?:"([^"]+)"|([^;:]+))/i.exec(header);
  const timeZone = zone?.[1] ?? zone?.[2];
  return { value, ...(timeZone ? { timeZone } : {}) };
};

/** Read the first complete VEVENT, counting all events; malformed input remains a file. */
export function readIcs(input: string): SharedDate | undefined {
  const lines = input.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const stack: string[] = [];
  let calendars = 0, eventCount = 0, firstDone = false, malformed = false;
  let title = '', place = '', start: CalendarTime | undefined, end: CalendarTime | undefined;
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon < 0) { if (line.trim()) malformed = true; continue; }
    const header = line.slice(0, colon), key = header.split(';')[0]!.toUpperCase(), value = line.slice(colon + 1);
    if (key === 'BEGIN') {
      const component = value.toUpperCase();
      if (component === 'VCALENDAR') { if (stack.length) malformed = true; calendars++; }
      if (component === 'VEVENT') { if (stack.length !== 1 || stack[0] !== 'VCALENDAR') malformed = true; eventCount++; }
      stack.push(component); continue;
    }
    if (key === 'END') {
      const component = value.toUpperCase();
      if (stack.pop() !== component) malformed = true;
      if (component === 'VEVENT' && eventCount === 1) firstDone = true;
      continue;
    }
    if (firstDone || stack.length !== 2 || stack[0] !== 'VCALENDAR' || stack[1] !== 'VEVENT') continue;
    if (key === 'SUMMARY' && !title) title = unescapeValue(value).trim();
    if (key === 'LOCATION' && !place) place = unescapeValue(value).trim();
    if (key === 'DTSTART') { if (start) malformed = true; start = time(header, value); if (!start) malformed = true; }
    if (key === 'DTEND') { if (end) malformed = true; end = time(header, value); if (!end) malformed = true; }
  }
  if (malformed || stack.length || calendars !== 1 || !firstDone || !title || !start) return undefined;
  return { title, start, ...(end ? { end } : {}), ...(place ? { place } : {}), eventCount };
}
