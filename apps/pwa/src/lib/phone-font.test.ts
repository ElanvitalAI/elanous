import { afterEach, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { fetchPhoneFont, PHONE_FONT, PHONE_FONT_BOOT_SCRIPT, PHONE_FONT_KEY, whenQuiet } from './phone-font';

const names = ['document', 'localStorage', 'performance'] as const, kept = names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
afterEach(() => { for (const [name, was] of kept) if (was) Object.defineProperty(globalThis, name, was); else Reflect.deleteProperty(globalThis, name); });
function phone(load: () => Promise<unknown[]>) {
  const { window } = new JSDOM('<!doctype html><html data-phone-app></html>', { url: 'http://hq.test/app/chat/' }), seen = { asked: 0, entries: [] as unknown[] };
  Object.defineProperty(window.document, 'fonts', { value: { load: () => { seen.asked += 1; return load(); } } });
  for (const [name, value] of [['document', window.document], ['localStorage', window.localStorage], ['performance', { now: () => 0, getEntriesByType: () => seen.entries }]] as const) Object.defineProperty(globalThis, name, { value, configurable: true });
  const boot = (): boolean => { delete window.document.documentElement.dataset.phoneFont; new Function('localStorage', 'document', PHONE_FONT_BOOT_SCRIPT)(window.localStorage, window.document); return 'phoneFont' in window.document.documentElement.dataset; };
  return { window, seen, boot, html: window.document.documentElement };
}
const never = new AbortController().signal, now = async (): Promise<void> => {};

test('the first page keeps the letters of the phone, the next one opens with the typeface, and it is fetched once', async () => {
  const p = phone(async () => [{}]);
  expect(p.boot()).toBe(false);
  await fetchPhoneFont(never, now);
  expect([p.seen.asked, 'phoneFont' in p.html.dataset]).toEqual([1, false]);
  expect(p.boot()).toBe(true);
  await fetchPhoneFont(never, now); expect(p.seen.asked).toBe(1);
  p.window.localStorage.setItem(PHONE_FONT_KEY, 'older'); expect(p.boot()).toBe(false);
  await fetchPhoneFont(never, now); expect([p.seen.asked, p.window.localStorage.getItem(PHONE_FONT_KEY)]).toEqual([2, PHONE_FONT]);
});

test('a typeface that did not come is not said to be there', async () => {
  const lost = phone(async () => { throw new Error('network'); }); await fetchPhoneFont(never, now); expect(lost.boot()).toBe(false);
  const none = phone(async () => []); await fetchPhoneFont(never, now); expect(none.boot()).toBe(false);
});

test('it waits for the first screen, then until nothing new comes', async () => {
  const p = phone(async () => [{}]); let done = false;
  void whenQuiet(never, 60, 5).then(() => { done = true; });
  await Bun.sleep(120); expect(done).toBe(false);
  p.html.dataset.elanousStarted = '1';
  for (let i = 0; i < 6; i += 1) { p.seen.entries.push(i); await Bun.sleep(20); expect(done).toBe(false); }
  await Bun.sleep(150); expect(done).toBe(true);
});

test('a page that is left asks for nothing', async () => {
  const p = phone(async () => [{}]), stop = new AbortController(), asked = fetchPhoneFont(stop.signal, (signal) => whenQuiet(signal, 10_000, 5));
  stop.abort(); await asked; expect(p.seen.asked).toBe(0);
});
