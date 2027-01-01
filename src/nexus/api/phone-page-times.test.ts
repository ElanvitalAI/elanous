import { expect, test } from 'bun:test';
import { phonePageAsked } from './phone-page-times.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X) AppleWebKit/605.1.15';
function phone(agent = IPHONE, device: string | undefined = `device-${Math.random()}`) {
  const said: [string, Record<string, unknown>][] = [];
  const ask = (path: string, at: number, accept = '*/*', method = 'GET') => phonePageAsked(new Request(`http://hq.test${path}?embed=desktop&q=private`, { method, headers: { 'user-agent': agent, accept } }), path, at, (event, data) => { said.push([event, data]); }, () => device);
  return { said, ask, page: (at: number) => ask('/app/chat/', at, 'text/html,application/xhtml+xml') };
}

test('page, list and typeface of one opening, each once, with the time since the page', () => {
  const p = phone(); p.page(1_000);
  p.ask('/app/chat/', 1_500); // the page looks which version runs
  p.ask('/app/_next/static/chunks/a-0123456789abcdef.js', 2_000); p.ask('/app/_next/static/css/b0123456789abcde.css', 2_100);
  p.ask('/v1/sessions/store', 9_000); p.ask('/v1/sessions/store', 9_500);
  p.ask('/app/_next/static/media/PretendardVariable.9e5dbe9f.woff2', 30_000);
  expect(p.said.map(([event, { ms, files }]) => [event, ms, files])).toEqual([['page', undefined, undefined], ['list', 8_000, 2], ['typeface', 29_000, 2]]);
  expect(JSON.stringify(p.said)).not.toMatch(/private|chunks|store/);
  p.page(40_000); p.ask('/v1/sessions/store', 41_000); const [event, { ms, files }] = p.said.at(-1)!; expect(`${event} ${ms} ${files}`).toBe('list 1000 0');
});
test('nothing for a computer, for a list long after the page, for one without a page, for another method', () => {
  const mac = phone('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'); mac.page(1); mac.ask('/v1/sessions/store', 2); expect(mac.said).toEqual([]);
  const late = phone(IPHONE, 'late-one'); late.ask('/v1/sessions/store', 1); expect(late.said).toEqual([]);
  late.page(10); late.ask('/v1/sessions/store', 10, '*/*', 'POST'); late.ask('/v1/sessions/store', 200_000); expect(late.said.length).toBe(1);
});
test('a request that cannot be read breaks nothing', () => {
  expect(() => phonePageAsked(new Request('http://hq.test/app/chat/', { headers: { 'user-agent': IPHONE, accept: 'text/html' } }), '/app/chat/', 1, () => {}, () => { throw new Error('gate'); })).not.toThrow();
});
