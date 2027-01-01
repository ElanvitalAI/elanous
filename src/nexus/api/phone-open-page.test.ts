import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { phoneCodeLink } from '../../cli/phone.js';
import { PHONE_OPEN_PATH, phoneOpenAddress, phoneOpenPage } from './phone-open-page.js';
import { isPublicRoute } from './public-routes.js';

const page = async () => await phoneOpenPage(new Request(`http://x${PHONE_OPEN_PATH}`)).text();
const inside = (text: string, tag: string) => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'u').exec(text)![1]!;
const link = (ms: number) => phoneCodeLink('https://mac.example.ts.net:31415', { code: 'elc_a-b_c', expiresAt: new Date(Date.now() + ms).toISOString() }, '대표 맥 <b>');

/** The script of the page with a page around it; says what a person would then see. */
async function open(hash: string) {
  const parts: Record<string, Record<string, unknown>> = {}, bar: string[] = [], copied: string[] = [];
  const by = (id: string) => (parts[id] ??= { hidden: id === 'open' || id === 'help', textContent: '', removeAttribute(name: string) { delete this[name]; } });
  new Function('location', 'history', 'document', 'navigator', 'setTimeout', inside(await page(), 'script'))(
    { hash, pathname: PHONE_OPEN_PATH }, { replaceState: (_: unknown, __: string, to: string) => bar.push(to) }, { getElementById: by },
    { clipboard: { writeText: async (text: string) => { copied.push(text); } } }, () => 0);
  return { button: by('open'), help: by('help'), here: by('here'), title: by('title'), copy: by('copy'), bar, copied };
}

test('the address carries the link behind the #, and the page puts the same link on its button', async () => {
  const app = link(600_000), address = new URL(phoneOpenAddress('https://mac.example.ts.net:31415', app));
  expect(address.origin + address.pathname + address.search).toBe('https://mac.example.ts.net:31415/phone/open');
  const seen = await open(address.hash);
  expect(seen.button).toMatchObject({ href: app, hidden: false });
  expect(seen.here.href).toBe(`/app/#connect=${app.slice('elanous://connect?'.length)}`);
  expect(seen.bar).toEqual([PHONE_OPEN_PATH]);
  (seen.copy.onclick as () => void)();
  expect(seen.copied).toEqual([app]);
  expect(() => phoneOpenAddress('https://mac.example.ts.net', 'https://elsewhere.example/')).toThrow();
});

test.each([['nothing', ''], ['no code', '#host=a&port=1'], ['no host', '#code=elc_a'], ['a mark-up', '#host=a&code="><img>'], ['another address', '#//elsewhere.example/?host=a&code=b']])('%s: no button', async (_, hash) => {
  const seen = await open(hash);
  expect(seen.button.hidden).toBe(true);
  expect(seen.button.href).toBeUndefined();
});

test('after its ten minutes the button is gone and the page says so', async () => {
  const seen = await open(new URL(phoneOpenAddress('https://a.example', link(-1_000))).hash);
  expect(seen.button.hidden).toBe(true);
  expect(seen.title.textContent).toBe('시간이 지난 링크입니다');
});

test('one fixed page: only its own style and script run, nothing from outside, nothing kept, no computer named', async () => {
  const answer = phoneOpenPage(new Request(`http://x${PHONE_OPEN_PATH}`)), text = await answer.text(), rules = answer.headers.get('content-security-policy')!;
  const hash = (tag: string) => `'sha256-${createHash('sha256').update(inside(text, tag)).digest('base64')}'`;
  expect(rules).toBe(`default-src 'none'; style-src ${hash('style')}; script-src ${hash('script')}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
  expect([answer.headers.get('cache-control'), answer.headers.get('referrer-policy')]).toEqual(['no-store', 'no-referrer']);
  expect(text.replaceAll('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:|\ssrc=|style=|\son[a-z]+=/u);
  expect(text).not.toContain(hostname().split('.')[0]!);
  expect(isPublicRoute('GET', PHONE_OPEN_PATH, { setupMode: false })).toBe(true);
  expect(isPublicRoute('POST', PHONE_OPEN_PATH, { setupMode: false })).toBe(false);
});
