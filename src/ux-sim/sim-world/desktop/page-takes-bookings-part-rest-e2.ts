// The delivered booking path, without exercising page takedown or retention after it.
import { handleWorks } from '../../../nexus/api/works-route.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const PAGE = '<!doctype html><html><body><main>Booking</main></body></html>';
const hours = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map(day => [day, [['10:00', '20:00']]]));
const booking = { kind: 'booking', title: 'Appointments', timezone: 'Asia/Seoul', slotMinutes: 30, resources: ['r1'], hours, closedDates: [], daysAhead: 30, minMinutesAhead: 0, maxSlots: 6, maxOpenPerVisitor: 3, services: [{ id: 'cut', name: 'Cut', minutes: 30 }], fields: [{ id: 'name', label: 'Name', type: 'text', required: true, max: 40 }] };

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PAGE-TAKES-BOOKINGS-PART-REST-E2',
  title: 'A page saves a booking for its owner',
  async run(ctx) {
    const call = async (method: string, path: string, body?: unknown, owner = true) => {
      const response = await handleWorks(new Request(`http://app/v1/works${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { authorize: () => owner, root: ctx.universeRoot });
      return { status: response.status, body: await response.json() as Record<string, any> };
    };
    const page = await call('POST', '', { html: PAGE });
    if (page.status !== 200 || typeof page.body.id !== 'string') return simWorldFailure('page creation failed', `status ${page.status}`);
    const id = page.body.id;
    const installed = await call('PUT', `/${id}/part`, booking);
    const part = installed.body.parts?.[0];
    if (installed.status !== 200 || typeof part?.id !== 'string') return simWorldFailure('booking part failed', `status ${installed.status}`);
    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const send = () => call('POST', `/${id}/parts/${part.id}/send`, { id: 'visitor-1', content: { service: 'cut', fields: { name: 'Alice' } }, slots: [`${day}T14:00+09:00/r1`] });
    const first = await send();
    const repeat = await send();
    if (first.status !== 200 || first.body.answer !== 'done' || repeat.status !== 200 || repeat.body.answer !== 'done') return simWorldFailure('booking was not accepted idempotently', `answers ${first.body.answer},${repeat.body.answer}`);
    const owner = await call('GET', `/${id}/entries`);
    const entries = owner.body.entries;
    if (owner.status !== 200 || !Array.isArray(entries) || entries.length !== 1 || entries[0].id !== 'visitor-1' || entries[0].content?.fields?.name !== 'Alice') return simWorldFailure('owner did not see the saved booking once', `status ${owner.status}`);
    if (!Array.isArray(entries[0].slots) || entries[0].slots.length !== 1 || entries[0].slots[0] !== `${day}T14:00+09:00/r1`) return simWorldFailure('owner did not see the booked slot', 'saved slot differs from the requested slot');
    const stranger = await call('GET', `/${id}/entries`, undefined, false);
    if (stranger.status !== 401 || stranger.body.error !== 'unauthorized') return simWorldFailure('non-owner accessed the booking list', `status ${stranger.status}`);
    ctx.recorder.event('work.booking', { first: first.body.answer, repeat: repeat.body.answer, count: entries.length, stranger: stranger.status });
    return { ok: true };
  },
}];
