import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleWorks } from '../nexus/api/works-route.js';
import { WorkInbox } from './inbox.js';
import { daySlots, partsProblems, slotsAllowed, slotsFor, type BookingPart, type RequestPart } from './parts.js';
import { listWorks, placePart, putPart, readPage, readWork, stepBack, versions, withInbox, workOfPage } from './works.js';

const NOW = Date.parse('2027-01-04T09:00:00+09:00'); // a Monday
const BOOKING: BookingPart = {
  id: 'p-1', kind: 'booking', title: '예약', timezone: 'Asia/Seoul', slotMinutes: 30, resources: ['r1', 'r2'],
  hours: { mon: [], tue: [['10:00', '19:00']], wed: [['10:00', '19:00']], thu: [['10:00', '19:00']], fri: [['10:00', '13:00'], ['14:00', '20:00']], sat: [['10:00', '18:00']], sun: [] },
  closedDates: ['2027-01-07'], daysAhead: 30, minMinutesAhead: 120, maxSlots: 6, maxOpenPerVisitor: 3, // 출처: #56598 · sample values of a made-up shop
  services: [{ id: 'cut', name: '커트', minutes: 30 }, { id: 'perm', name: '펌', minutes: 120 }], // 출처: #56598 · sample values of a made-up shop
  fields: [{ id: 'name', label: '이름', type: 'text', required: true, max: 40 }, { id: 'phone', label: '전화번호', type: 'phone', required: true, max: 20 }, { id: 'note', label: '남길 말', type: 'long', required: false, max: 500 }], // 출처: #56598 · sample values of a made-up shop
};
const MEETUP: RequestPart = { id: 'p-2', kind: 'request', title: '모임 신청', timezone: 'Asia/Seoul', opensAt: null, closesAt: '2027-01-10T18:00+09:00', capacity: 2, maxOpenPerVisitor: 1, fields: [{ id: 'name', label: '이름', type: 'text', required: true, max: 40 }] }; // 출처: #56598 · sample values of a made-up shop
const PAGE = '<!doctype html><html lang="ko" data-kit="plum"><head><title>해온 헤어</title></head><body><main><h1>해온 헤어</h1></main><footer>끝</footer></body></html>';
const who = (service: string, name = '손님') => ({ service, fields: { name, phone: '010-0000-0001', other: 'dropped' } });
const file = (...parts: unknown[]) => ({ schema: 'elanous-parts@1', parts });

const dirs: string[] = [];
const root = (): string => { const d = mkdtempSync(join(tmpdir(), 'works-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const inbox = (dir: string) => new WorkInbox(join(dir, 'in', 'inbox.sqlite'));

describe('parts.json', () => {
  test('a good file has no problem; every bad value is named', () => {
    expect(partsProblems(file(BOOKING, MEETUP))).toEqual([]);
    const bad = (change: object): string => partsProblems(file({ ...BOOKING, ...change })).join('\n');
    expect(bad({ hours: { ...BOOKING.hours, tue: [['19:00', '10:00']] } })).toContain('hours.tue');
    expect(bad({ hours: { mon: [], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] } })).toContain('no open time');
    expect(bad({ timezone: 'Seoul' })).toContain('timezone');
    expect(bad({ resources: ['김원장'] })).toContain('not names');
    expect(bad({ closedDates: ['2027-02-30'] })).toContain('closedDates');
    expect(bad({ maxSlots: 2 })).toContain('펌 is longer'); // 출처: #56598 · sample values of a made-up shop
    expect(bad({ fields: [...BOOKING.fields, { id: 'card', label: '카드 번호', type: 'text', required: false, max: 20 }] })).toContain('not allowed'); // 출처: #56598 · sample values of a made-up shop
    expect(partsProblems(file(BOOKING, BOOKING)).join()).toContain('id must be new');
    expect(partsProblems(null)).toHaveLength(1);
  });

  test('accepts the 24:00 boundary but rejects times after midnight', () => {
    const allDay = { ...BOOKING, hours: { ...BOOKING.hours, tue: [['00:00', '24:00']] } };
    const afterMidnight = { ...BOOKING, hours: { ...BOOKING.hours, tue: [['00:00', '24:01']] } };
    expect(partsProblems(file(allDay))).toEqual([]);
    expect(partsProblems(file(afterMidnight)).join('\\n')).toContain('hours.tue');
  });
});

describe('times', () => {
  test('a day has only its open slots; a long service must fit in one piece', () => {
    expect(daySlots(BOOKING, '2027-01-05')).toHaveLength(18);
    expect(daySlots(BOOKING, '2027-01-04')).toEqual([]); // closed on Mondays
    expect(daySlots(BOOKING, '2027-01-07')).toEqual([]); // a closed date
    expect(slotsFor(BOOKING, 'perm', '2027-01-08', '11:00', 'r1')).toEqual(['11:00', '11:30', '12:00', '12:30'].map((t) => `2027-01-08T${t}+09:00/r1`));
    expect(slotsFor(BOOKING, 'perm', '2027-01-08', '11:30', 'r1')).toBeNull(); // over the lunch break
    expect(slotsFor(BOOKING, 'perm', '2027-01-08', '18:30', 'r1')).toBeNull(); // past closing
  });
  test('summer time: the same wall time has the offset of its day', () => {
    const ny: BookingPart = { ...BOOKING, timezone: 'America/New_York', closedDates: [] };
    expect(slotsFor(ny, 'cut', '2027-03-12', '10:00', 'r1')).toEqual(['2027-03-12T10:00-05:00/r1']);
    expect(slotsFor(ny, 'cut', '2027-03-16', '10:00', 'r1')).toEqual(['2027-03-16T10:00-04:00/r1']);
  });
  test('past, too soon, too far, and slots that are not one service are refused', () => {
    const ok = slotsFor(BOOKING, 'perm', '2027-01-05', '14:00', 'r1')!;
    const may = (slots: readonly string[], now = NOW, service = 'perm') => slotsAllowed(BOOKING, who(service), slots, now);
    expect(may(ok)).toBe(true);
    expect(may(ok, Date.parse('2027-01-05T12:30:00+09:00'))).toBe(false);
    expect(may(ok, Date.parse('2026-12-01T12:00:00+09:00'))).toBe(false);
    expect(may(ok.slice(0, 1))).toBe(false); // a perm that books one slot
    expect(may([ok[0]!, ok[1]!, ok[2]!, ok[3]!.replace('r1', 'r2')])).toBe(false);
    expect(may(['2027-01-05T14:10+09:00/r1'], NOW, 'cut')).toBe(false);
    expect(may(['2027-01-05T14:00+00:00/r1'], NOW, 'cut')).toBe(false);
    expect(may([])).toBe(false);
  });
});

describe('inbox', () => {
  const at = (service: string, time: string, r = 'r1') => slotsFor(BOOKING, service, '2027-01-05', time, r)!;
  test('two people, one time: one gets it, and nothing of the other is held', () => {
    const dir = root();
    const a = inbox(dir);
    const b = inbox(dir); // a second open file, as another process has
    expect(a.send(BOOKING, { id: 'send-0001', content: who('perm'), slots: at('perm', '14:00') }, NOW)).toEqual({ answer: 'done' });
    expect(b.send(BOOKING, { id: 'send-0002', content: who('perm'), slots: at('perm', '13:00') }, NOW)).toEqual({ answer: 'taken' });
    expect(b.taken(BOOKING.id, NOW)).toEqual(at('perm', '14:00'));
    expect(b.send(BOOKING, { id: 'send-0003', content: who('perm'), slots: at('perm', '14:00', 'r2') }, NOW)).toEqual({ answer: 'done' });
    expect(a.list().map((e) => e.content.fields)).toEqual([{ name: '손님', phone: '010-0000-0001' }, { name: '손님', phone: '010-0000-0001' }]);
    a.close(); b.close();
  });
  test('the same send again is the same answer; what is missing is named; it is still there after a restart', () => {
    const dir = root();
    const first = inbox(dir);
    const one = { id: 'send-0001', content: who('cut'), slots: at('cut', '10:00') };
    expect(first.send(BOOKING, one, NOW).answer).toBe('done');
    expect(first.send(BOOKING, one, NOW).answer).toBe('done');
    expect(first.send(BOOKING, { id: 'send-0002', content: { service: 'cut', fields: { name: ' ', phone: 'x' } }, slots: at('cut', '11:00') }, NOW)).toEqual({ answer: 'closed', fields: ['name', 'phone'] });
    first.close();
    const again = inbox(dir);
    expect(again.list()).toHaveLength(1);
    expect(again.newCount()).toBe(1);
    again.close();
  });
  test('cancelling gives the time back, and it can be taken up again only while it is free', () => {
    const box = inbox(root());
    box.send(BOOKING, { id: 'send-0001', content: who('cut'), slots: at('cut', '10:00') }, NOW);
    expect(box.setState('send-0001', 'cancelled')).toBe('done');
    expect(box.taken(BOOKING.id, NOW)).toEqual([]);
    expect(box.setState('send-0001', 'confirmed')).toBe('done');
    expect(box.taken(BOOKING.id, NOW)).toHaveLength(1);
    box.setState('send-0001', 'cancelled');
    box.send(BOOKING, { id: 'send-0002', content: who('cut'), slots: at('cut', '10:00') }, NOW);
    expect(box.setState('send-0001', 'new')).toBe('taken');
    expect(box.setState('nobody-01', 'new')).toBe('missing');
    box.close();
  });
  test('the owner closes and opens times; a visitor’s booking is never opened by it', () => {
    const box = inbox(root());
    box.send(BOOKING, { id: 'send-0001', content: who('cut'), slots: at('cut', '10:00') }, NOW);
    expect(box.block(BOOKING.id, at('perm', '10:00'), true)).toBe('taken');
    expect(box.block(BOOKING.id, at('perm', '14:00'), true)).toBe('done');
    expect(box.block(BOOKING.id, at('perm', '14:00'), true)).toBe('done');
    expect(box.send(BOOKING, { id: 'send-0002', content: who('cut'), slots: at('cut', '15:00') }, NOW).answer).toBe('taken');
    expect(box.blocked(BOOKING.id)).toEqual(at('perm', '14:00'));
    box.block(BOOKING.id, [...at('perm', '14:00'), ...at('cut', '10:00')], false);
    expect(box.taken(BOOKING.id, NOW)).toEqual(at('cut', '10:00'));
    box.close();
  });
  test('a fetched row is never refused: a clash is kept and marked, and clears when the other one is cancelled', () => {
    const box = inbox(root());
    box.send(BOOKING, { id: 'send-0001', content: who('cut'), slots: at('cut', '10:00') }, NOW);
    const got = { id: 'page-0001', part: BOOKING.id, slots: at('perm', '10:00'), content: { service: 'perm', fields: { name: '전화 손님' } }, receivedAt: '2027-01-04T01:00:00.000Z' };
    expect(box.receive(got)).toBe(true);
    expect(box.receive(got)).toBe(true);
    expect(box.list().map((e) => [e.id, e.from, e.clash])).toEqual([['send-0001', 'try', false], ['page-0001', 'page', true]]);
    box.setState('send-0001', 'cancelled');
    expect(box.list().find((e) => e.id === 'page-0001')!.clash).toBe(false);
    expect(box.taken(BOOKING.id, NOW)).toEqual(at('perm', '10:00'));
    box.close();
  });
  test('requests stop when full and after the last day', () => {
    const box = inbox(root());
    const go = (id: string, now = NOW) => box.send(MEETUP, { id, content: { fields: { name: id } }, slots: [] }, now).answer;
    expect([go('send-0001'), go('send-0002'), go('send-0003')]).toEqual(['done', 'done', 'closed']);
    box.setState('send-0001', 'cancelled');
    expect(go('send-0004', Date.parse('2027-01-10T18:00:00+09:00'))).toBe('closed');
    expect(go('send-0004')).toBe('done');
    box.close();
  });
});

describe('the folder', () => {
  test('the same page is one folder; its title and look are read from it', () => {
    const r = root();
    const a = workOfPage(r, PAGE);
    expect(workOfPage(r, PAGE).meta).toEqual(a.meta);
    expect(a.meta).toMatchObject({ schema: 'elanous-work@1', title: '해온 헤어', theme: { look: 'plum' }, entry: 'index.html' });
    expect(listWorks(r)).toHaveLength(1);
    expect(() => workOfPage(r, '<div>a piece</div>')).toThrow('not-a-whole-page');
    expect(readWork(r, '../../etc')).toBeNull();
  });
  test('a part goes in once, keeps its id when it is changed, and one step back takes it out but not the bookings', async () => {
    const r = root();
    const { id: _id, ...wanted } = BOOKING;
    const { id } = workOfPage(r, PAGE).meta;
    const put = await putPart(r, id, wanted);
    if (!put.ok) throw new Error(put.problems.join());
    const part = put.work.parts[0]!;
    expect(readPage(r, id)).toContain(`</main><section data-part="${part.id}"`);
    withInbox(r, id, (i) => i.receive({ id: 'page-0001', part: part.id, slots: [], content: { fields: { name: '비밀 이름' } }, receivedAt: '2027-01-04T00:00:00.000Z' }));
    const changed = await putPart(r, id, { ...wanted, title: '예약하기' });
    expect(changed.ok && changed.work.parts.map((p) => [p.id, p.title])).toEqual([[part.id, '예약하기']]);
    expect(readPage(r, id).split('data-part=')).toHaveLength(2);
    expect(await putPart(r, id, { ...wanted, services: [] })).toMatchObject({ ok: false });
    expect(versions(r, id)).toHaveLength(2);
    // nobody's name is in the folder that may be given away
    expect(readdirSync(join(r, 'works', id)).map((f) => readFileSync(join(r, 'works', id, f), 'utf8')).join()).not.toContain('비밀 이름');
    expect(stepBack(r, id)!.parts[0]!.title).toBe('예약');
    expect(stepBack(r, id)!.parts).toEqual([]);
    expect(readPage(r, id)).toBe(PAGE);
    expect(existsSync(join(r, 'works', id, 'parts.json'))).toBe(false);
    expect(stepBack(r, id)).toBeNull();
    expect(withInbox(r, id, (i) => i.list())).toHaveLength(1);
  });
  test('the part takes the place of the kit’s drawn form, and a page without a foot gets it at the end', async () => {
    expect(await placePart('<html><body><section class="ask"><h2>문의</h2><form data-form><input></form></section></body></html>', 'p-1', 'a"b')).toContain('<h2>문의</h2><section data-part="p-1" id="p-1" aria-label="a&#34;b"></section></section>');
    expect(await placePart('<html><body><p>x</p></body></html>', 'p-1', 'x')).toContain('<p>x</p><section data-part="p-1"');
  });
});

describe('the door', () => {
  const call = async (r: string, method: string, path: string, body?: unknown, authorize = () => true) => {
    const res = await handleWorks(new Request(`http://x/v1/works${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), { authorize, root: r });
    return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() as any : await res.text(), headers: res.headers };
  };
  test('nobody but the owner gets anything, the page included', async () => {
    const r = root();
    const { id } = workOfPage(r, PAGE).meta;
    for (const [m, p] of [['GET', ''], ['POST', ''], ['GET', `/${id}`], ['GET', `/${id}/page`], ['GET', `/${id}/entries`], ['PUT', `/${id}/part`], ['POST', `/${id}/back`], ['GET', '/w-nothing']] as const) {
      const a = await call(r, m, p, m === 'GET' ? undefined : {}, () => false);
      expect([a.status, a.body]).toEqual([401, { error: 'unauthorized' }]);
    }
  });
  test('page → booking → sent twice → the owner’s list → cancelled', async () => {
    const r = root();
    const { id: _id, ...wanted } = BOOKING;
    const id = (await call(r, 'POST', '', { html: PAGE })).body.id as string;
    expect((await call(r, 'PUT', `/${id}/part`, { ...wanted, timezone: 'x' })).status).toBe(422);
    // open on every day from today, so the test does not depend on the date it runs
    const all = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => [d, [['00:00', '24:00']]]));
    const work = (await call(r, 'PUT', `/${id}/part`, { ...wanted, hours: all, closedDates: [] })).body;
    const part = work.parts[0] as BookingPart;
    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const slots = slotsFor(part, 'perm', day, '14:00', 'r1')!;
    const send = (sid: string) => call(r, 'POST', `/${id}/parts/${part.id}/send`, { id: sid, content: who('perm'), slots });
    expect((await send('send-0001')).body).toEqual({ answer: 'done' });
    expect((await send('send-0002')).body).toEqual({ answer: 'taken' });
    const taken = (await call(r, 'GET', `/${id}/parts/${part.id}/taken`)).body;
    expect(taken).toEqual({ slots, blocked: [] });
    const list = (await call(r, 'GET', `/${id}/entries`)).body.entries;
    expect(list).toHaveLength(1);
    expect((await call(r, 'GET', '')).body.works[0].newEntries).toBe(1);
    expect((await call(r, 'POST', `/${id}/entries/send-0001`, { state: 'gone' })).status).toBe(400);
    expect((await call(r, 'POST', `/${id}/entries/send-0001`, { state: 'cancelled' })).status).toBe(200);
    expect((await send('send-0003')).body).toEqual({ answer: 'done' });
    expect((await call(r, 'GET', `/${id}/page`)).headers.get('content-security-policy')).toBe('sandbox');
    expect((await call(r, 'GET', `/${id}/parts/p-none/taken`)).status).toBe(404);
    expect((await call(r, 'GET', '/%2e%2e%2f%2e%2e%2fetc/page')).status).toBe(404);
  });
  test('owner closes and reopens a page; non-owner gets no-such-work; entries stay', async () => {
    const r = root();
    const { id: _id, ...wanted } = BOOKING;
    const all = Object.fromEntries(['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((d) => [d, [['00:00', '24:00']]]));
    const id = (await call(r, 'POST', '', { html: PAGE })).body.id as string;
    const work = (await call(r, 'PUT', `/${id}/part`, { ...wanted, hours: all, closedDates: [] })).body;
    const part = work.parts[0] as BookingPart;
    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const slots1 = slotsFor(part, 'cut', day, '10:00', 'r1')!;
    const slots2 = slotsFor(part, 'cut', day, '11:00', 'r1')!;
    expect((await call(r, 'POST', `/${id}/parts/${part.id}/send`, { id: 'send-open-1', content: who('cut'), slots: slots1 })).body).toEqual({ answer: 'done' });
    expect((await call(r, 'POST', `/${id}/close`, undefined, () => false))).toEqual(expect.objectContaining({ status: 404, body: { error: 'no-such-work' } }));
    expect((await call(r, 'POST', `/${id}/open`, undefined, () => false))).toEqual(expect.objectContaining({ status: 404, body: { error: 'no-such-work' } }));
    expect((await call(r, 'POST', `/${id}/close`)).body.closed).toBe(true);
    const refused = await call(r, 'POST', `/${id}/parts/${part.id}/send`, { id: 'send-closed-2', content: who('cut'), slots: slots2 });
    expect(refused.body.answer).toBe('closed');
    expect(typeof refused.body.message).toBe('string');
    expect((await call(r, 'GET', `/${id}/entries`)).body.entries).toHaveLength(1);
    expect((await call(r, 'POST', `/${id}/open`)).body.closed).toBe(false);
    expect((await call(r, 'POST', `/${id}/parts/${part.id}/send`, { id: 'send-reopen-3', content: who('cut'), slots: slots2 })).body).toEqual({ answer: 'done' });
    expect((await call(r, 'GET', `/${id}/entries`)).body.entries).toHaveLength(2);
  });
});
