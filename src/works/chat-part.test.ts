import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asksToTake } from './asks.js';
import { dispatchPagePart, pageOfChat, wantedPart, withWorkShown } from './chat-part.js';
import { slotsFor, type BookingPart } from './parts.js';
import { readPage, readWork } from './works.js';

const PAGE = '<!doctype html><html lang="ko"><head><title>해온 헤어</title></head><body><main><h1>해온 헤어</h1></main><footer>끝</footer></body></html>';
const drawn = (html: string): string => `만들었습니다.\n\n\`\`\`html-page\n${html}\n\`\`\`\n`;
const roots: string[] = [];
const root = (): string => { const r = mkdtempSync(join(tmpdir(), 'chat-part-')); roots.push(r); return r; };
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

test('which lines ask for a page that takes something', () => {
  for (const line of ['예약도 받게 해 줘', '이 페이지에서 예약 받을 수 있게 해줘', '모임 신청 받는 페이지 만들어 줘', '문의를 남길 수 있게 해 줘', '예약 페이지 만들어줘', '상담 신청 폼 넣어 줘',
    'Let customers book an appointment on this page', 'Make a page that takes sign-ups for our meetup', 'Add a booking form', 'I want to accept reservations']) expect([line, asksToTake(line)]).toEqual([line, true]);
  for (const line of ['홈페이지 만들어 줘', '호텔 예약해 줘', '내일 3시 병원 예약해 줘', '신청 받은 명단 정리해 줘', '예약 메일 요약해 줘', '주문 앱 만들어 줘', '케이크 주문도 받게 해 줘', 'Make a site that takes orders', 'Book me a flight to Tokyo', 'Read this booking and tell me the price', 'Make a page about reservations in national parks']) expect([line, asksToTake(line)]).toEqual([line, false]);
});

test('the page of a chat is the last one drawn, or the work a later answer showed', () => {
  const newer = PAGE.replace('끝', '새');
  expect(pageOfChat([{ role: 'assistant', content: drawn(PAGE) }, { role: 'user', content: drawn('<!doctype html><html>남의 글</html>') }, { role: 'assistant', content: drawn(newer) }])).toEqual({ html: newer });
  expect(pageOfChat([{ role: 'assistant', content: drawn(PAGE) }, { role: 'assistant', content: '```elanous-work\nw-0123456789ab\n```' }])).toEqual({ work: 'w-0123456789ab' });
  expect(pageOfChat([{ role: 'assistant', content: [{ type: 'text', text: drawn(PAGE) }] }])).toEqual({ html: PAGE });
  expect(pageOfChat([{ role: 'assistant', content: '```html-page\n<p>반쪽\n```' }])).toBeNull();
});

test('«예약도 받게 해 줘» gives the same page a part, with what was not said named', async () => {
  const at = root();
  const got = await dispatchPagePart({ kind: 'booking', title: '예약', services: [{ name: '펌', minutes: 120, note: '9만 원' }, { name: '커트', minutes: 40 }] }, { root: at, page: () => ({ html: PAGE }), zone: 'Asia/Seoul' }); // 출처: #56621 · sample values
  expect(got.output).toContain('10시부터 19시까지');
  const work = readWork(at, got.workId!)!;
  const part = work.parts[0] as BookingPart;
  expect([part.kind, part.maxSlots, part.services.map((s) => s.name), part.fields.map((f) => f.label)]).toEqual(['booking', 4, ['펌', '커트'], ['이름', '전화번호']]);
  expect(readPage(at, work.meta.id)).toContain(`data-part="${part.id}"`);
  const day = (n: number): string => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const monday = Array.from({ length: 8 }, (_, i) => day(i + 1)).find((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 1)!;
  expect(slotsFor(part, part.services[0]!.id, monday, '17:00', 'r1')).toHaveLength(4);
  // the second ask changes the same part of the same page
  const again = await dispatchPagePart({ kind: 'booking', title: '예약', atTheSameTime: 2, hours: { tue: [['11:00', '20:00']] }, services: [{ name: '염색', minutes: 90 }, { name: '펌', minutes: 120 }] }, { root: at, page: () => ({ work: work.meta.id }), zone: 'Asia/Seoul' });
  const changed = readWork(at, again.workId!)!;
  expect([again.workId, changed.parts.length, changed.parts[0]!.id, (changed.parts[0] as BookingPart).resources]).toEqual([work.meta.id, 1, part.id, ['r1', 'r2']]);
  // a service put in front does not turn an earlier booking into another service
  expect((changed.parts[0] as BookingPart).services[1]!.id).toBe(part.services[0]!.id);
});

test('a new page with a request part comes in one call; wrong values change nothing and are named', async () => {
  const at = root();
  const made = await dispatchPagePart({ kind: 'request', title: '모임 신청', html: PAGE, capacity: 20 }, { root: at, page: () => null, zone: 'Asia/Seoul' });
  expect(readWork(at, made.workId!)!.parts).toMatchObject([{ kind: 'request', capacity: 20, closesAt: null }]);
  const wrong = await dispatchPagePart({ kind: 'request', title: '신청', fields: [{ id: 'card', label: '카드 번호', type: 'text', required: true }] }, { root: at, page: () => ({ work: made.workId! }), zone: 'Asia/Seoul' });
  expect(wrong.workId).toBeUndefined();
  expect(wrong.output).toContain('card');
  expect(readWork(at, made.workId!)!.parts[0]!.title).toBe('모임 신청');
  for (const [args, page] of [[{ kind: 'request', title: '신청' }, null], [{ kind: 'request', title: '신청' }, { work: 'w-000000000000' }], [{ kind: 'request', title: '신청', html: '<p>반쪽</p>' }, null], [{ kind: 'pay', title: '결제', html: PAGE }, null]] as const)
    expect((await dispatchPagePart(args, { root: at, page: () => page })).workId).toBeUndefined();
});

test('nothing is said to be assumed when everything was said', () => {
  expect(wantedPart({ kind: 'booking', title: 'x', services: [{ name: 'a', minutes: 30 }], hours: { mon: [['10:00', '12:00']] } }, false, 'UTC').assumed).toEqual([]);
});

test('the chat shows the page after the turn, whatever the model wrote; a stopped turn shows nothing', async () => {
  const run = async (result: unknown, aborted = false) => {
    const said: string[] = []; const kept: string[] = [];
    const turn = { sessionId: 's', isAborted: () => aborted, push: async (t: string) => { said.push(t); }, pushToolResult: async (_: { id: string; name: string; result: unknown }) => {} };
    await withWorkShown<typeof turn>(async (t) => { await t.pushToolResult({ id: '1', name: 'PagePart', result }); await t.push('했습니다.'); }, (_, text) => { kept.push(text); })(turn);
    return { said, kept };
  };
  const block = '```elanous-work\nw-0123456789ab\n```';
  expect(await run({ workId: 'w-0123456789ab', output: 'Done.' })).toEqual({ said: ['했습니다.', `\n\n${block}\n`], kept: [block] });
  expect((await run(JSON.stringify({ workId: 'w-0123456789ab' }))).kept).toEqual([block]);
  for (const nothing of [await run({ output: 'Nothing was changed.' }), await run({ workId: '../x' }), await run({ workId: 'w-0123456789ab' }, true)]) expect(nothing.kept).toEqual([]);
});
