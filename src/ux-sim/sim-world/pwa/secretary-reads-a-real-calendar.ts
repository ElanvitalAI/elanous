import { parseCalendar } from '../../../connections/calendar-port.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const ICS = `BEGIN:VCALENDAR\nX-WR-TIMEZONE:Asia/Seoul\nBEGIN:VEVENT\nUID:weekly\nDTSTART;TZID=Asia/Seoul:20261005T090000\nDTEND;TZID=Asia/Seoul:20261005T100000\nRRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20270131T000000Z\nSUMMARY:Weekly\nEND:VEVENT\nBEGIN:VEVENT\nUID:weekly\nRECURRENCE-ID;TZID=Asia/Seoul:20261228T090000\nDTSTART;TZID=Asia/Seoul:20261229T110000\nDTEND;TZID=Asia/Seoul:20261229T120000\nSUMMARY:Moved\nEND:VEVENT\nBEGIN:VEVENT\nUID:cancelled\nDTSTART;TZID=Asia/Seoul:20261228T130000\nDTEND;TZID=Asia/Seoul:20261228T140000\nRRULE:FREQ=WEEKLY;BYDAY=MO\nSTATUS:CANCELLED\nSUMMARY:Cancelled\nEND:VEVENT\nBEGIN:VEVENT\nUID:whole-day\nDTSTART;VALUE=DATE:20261228\nDTEND;VALUE=DATE:20261229\nSUMMARY:Holiday\nEND:VEVENT\nEND:VCALENDAR`;

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SECRETARY-READS-A-REAL-CALENDAR',
  title: 'Secretary reads a real calendar in the member time zone',
  async run() {
    const seoul = parseCalendar(ICS, '2026-12-28T00:00:00.000Z', '2026-12-30T00:00:00.000Z', 'Asia/Seoul');
    const sydney = parseCalendar(ICS, '2026-12-28T00:00:00.000Z', '2026-12-30T00:00:00.000Z', 'Australia/Sydney');
    if (!seoul.ok || !sydney.ok) return simWorldFailure(JSON.stringify({ seoul, sydney }), 'made-up calendar was unreadable');
    const moved = seoul.events.find((event) => event.title === 'Moved');
    const holiday = seoul.events.find((event) => event.title === 'Holiday');
    if (seoul.events.some((event) => event.title === 'Weekly') || seoul.events.some((event) => event.title === 'Cancelled') || moved?.start !== '2026-12-29T02:00:00.000Z' || !holiday?.wholeDay) {
      return simWorldFailure(JSON.stringify(seoul.events), 'weekly exception or whole-day rule was wrong');
    }
    const seoulHour = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', hour: '2-digit', hourCycle: 'h23' }).format(new Date(moved.start));
    const sydneyHour = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Sydney', hour: '2-digit', hourCycle: 'h23' }).format(new Date(moved.start));
    if (seoulHour !== '11' || sydneyHour !== '13') return simWorldFailure(`${seoulHour}/${sydneyHour}`, 'member time-zone conversion was wrong');
    const unsupported = parseCalendar(ICS.replace('FREQ=WEEKLY', 'FREQ=HOURLY'), '2026-12-28T00:00:00.000Z', '2026-12-30T00:00:00.000Z', 'Asia/Seoul');
    if (!unsupported.ok || !unsupported.notice) return simWorldFailure(JSON.stringify(unsupported), 'unreadable recurrence was silently dropped');
    return { ok: true };
  },
}];
