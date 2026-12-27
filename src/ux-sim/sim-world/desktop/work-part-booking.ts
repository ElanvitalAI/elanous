// WORK-PARTS — a made page gets bookings: the real folder, rules, store and door, in the scene's own universe.
import { handleWorks } from '../../../nexus/api/works-route.js';
import { slotsFor, type BookingPart } from '../../../works/parts.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PAGE = '<!doctype html><html lang="ko"><head><title>해온 헤어</title></head><body><main><h1>해온 헤어</h1></main><footer>끝</footer></body></html>';
const EVERY = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => [d, [['10:00', '20:00']]]));
const WANTED = { kind: 'booking', title: '예약', timezone: 'Asia/Seoul', slotMinutes: 30, resources: ['r1'], hours: EVERY, closedDates: [], daysAhead: 30, minMinutesAhead: 0, maxSlots: 6, maxOpenPerVisitor: 3, // 출처: #56621 · sample values
  services: [{ id: 'perm', name: '펌', minutes: 120 }], fields: [{ id: 'name', label: '이름', type: 'text', required: true, max: 40 }] }; // 출처: #56621 · sample values

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'WORK-PART-BOOKING',
  title: 'A made page takes a booking once, only the owner reads it, and taking the part back keeps the booking',
  async run(ctx) {
    const call = async (method: string, path: string, body?: unknown, owner = true) => {
      const res = await handleWorks(new Request(`http://app/v1/works${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }), { authorize: () => owner, root: ctx.universeRoot });
      return { status: res.status, body: await res.json() as Record<string, any> };
    };
    const id = (await call('POST', '', { html: PAGE })).body.id as string;
    const part = (await call('PUT', `/${id}/part`, WANTED)).body.parts[0] as BookingPart;
    const slots = slotsFor(part, 'perm', new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10), '14:00', 'r1')!;
    const send = (sid: string, name: string, at = slots) => call('POST', `/${id}/parts/${part.id}/send`, { id: sid, content: { service: 'perm', fields: { name } }, slots: at });
    const answers = (await Promise.all([send('visitor-1', '가'), send('visitor-2', '나')])).map((a) => a.body.answer as string).sort();
    const short = (await send('visitor-3', '다', slots.slice(0, 1))).body.answer;
    const stranger = await call('GET', `/${id}/entries`, undefined, false);
    await call('POST', `/${id}/back`);
    const list = (await call('GET', `/${id}/entries`)).body.entries as unknown[];
    const parts = (await call('GET', `/${id}`)).body.parts as unknown[];
    ctx.recorder.event('work.booking', { answers, short, stranger: stranger.status, kept: list.length, parts: parts.length });
    if (answers.join() !== 'done,taken') return simWorldFailure('one time went to two people, or to nobody', `answers: ${answers.join()}`);
    if (short !== 'closed') return simWorldFailure('a two-hour service took one slot', `answer: ${short}`);
    if (stranger.status !== 401 || JSON.stringify(stranger.body).includes('visitor')) return simWorldFailure('somebody else read the list', `status ${stranger.status}`);
    if (parts.length !== 0 || list.length !== 1) return simWorldFailure('taking the part back lost the booking', `parts ${parts.length} · entries ${list.length}`);
    return { ok: true };
  },
}];
