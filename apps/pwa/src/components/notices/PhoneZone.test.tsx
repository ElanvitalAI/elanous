import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { PhoneZone } from './PhoneZone';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const kept = { window: globalThis.window, navigator: globalThis.navigator, document: globalThis.document, fetch: globalThis.fetch };
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
let tree: ReactTestRenderer | undefined;
afterEach(async () => { await act(async () => { tree?.unmount(); }); tree = undefined; for (const [name, value] of Object.entries(kept)) put(name, value); });

const PHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15';
async function open(userAgent: string, lines?: () => unknown[]) {
  const said: { url: string; body: unknown; key: string | undefined }[] = [], page = Object.assign(new EventTarget(), { visibilityState: 'visible', querySelector: () => null });
  put('navigator', { userAgent }); put('document', page);
  put('fetch', async (url: string, init: { body: string; headers: Record<string, string> }) => { said.push({ url, body: JSON.parse(init.body), key: init.headers.authorization }); return Response.json({ ok: true, ...(lines ? { lines: lines() } : {}) }); });
  await act(async () => { tree = create(<DaemonContext.Provider value={{ config: { baseUrl: 'https://hq.example.test', token: 'phone-key' } } as never}><PhoneZone /></DaemonContext.Provider>); });
  return { said, turn: (state: string) => { page.visibilityState = state; page.dispatchEvent(new Event('visibilitychange')); } };
}

test('a page inside the phone app tells the zone when it opens and when the person comes back, and only the zone', async () => {
  const { said, turn } = await open(PHONE);
  const one = { url: 'https://hq.example.test/v1/notices/zone', body: { zone: Intl.DateTimeFormat().resolvedOptions().timeZone }, key: 'Bearer phone-key' };
  expect(said).toEqual([one]);
  turn('hidden'); expect(said).toHaveLength(1);
  turn('visible'); expect(said).toEqual([one, one]);
});

test('the same bare page in the app on a computer says nothing', async () => {
  const { said, turn } = await open('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Electron/40');
  turn('visible');
  expect(said).toEqual([]);
});

test('a result that came back stands in the page until it is opened or put away; the page opened for it says that it was seen', async () => {
  const line = (more: object = {}) => ({ key: 'exec-1', kind: 'event_rule_result', name: '하루 정리', n: 1, url: '/app/automations/?rule=r1', at: Date.now() - 60_000, waits: false, over: false, answers: false, ...more });
  const parts = (el: string) => tree!.root.findAll((one) => typeof one.type === 'string' && one.props['data-el'] === el), standing = () => parts('notices.line').length, settle = () => act(async () => { await Bun.sleep(5); });
  const assigned: string[] = [], at = (href: string) => put('window', { location: { href, assign: (to: string) => assigned.push(to) }, localStorage: { getItem: () => null, setItem: () => undefined } });
  const first = line(), second = line({ key: 'exec-2' }), asks = line({ key: 'ask-1', kind: 'event_rule_asks', waits: true });
  let lines = [first];
  at('https://hq.example.test/app/chat/');
  const { said, turn } = await open(PHONE, () => lines); await settle();
  expect(standing()).toBe(1); expect(parts('notices.lines-away')).toHaveLength(0);
  const [see, away] = parts('notices.line')[0]!.findAllByType('button');
  await act(async () => { see!.props.onClick(); });
  expect(assigned).toEqual(['/app/automations/?rule=r1']);
  await act(async () => { away!.props.onClick(); }); await settle();
  expect(said.filter((one) => one.url.endsWith('/v1/notices/open')).map((one) => one.body)).toEqual([{ key: 'exec-1' }, { key: 'exec-1' }]);
  expect(standing()).toBe(0); // also when the computer has not heard it yet
  lines = [asks, second]; turn('visible'); await settle();
  expect(standing()).toBe(2);
  await act(async () => { parts('notices.lines-away')[0]!.props.onClick(); }); await settle();
  expect(said.some((one) => one.url.endsWith('/v1/notices/put-away'))).toBe(true); expect(standing()).toBe(0);
  lines = [line({ key: 'exec-5' })]; turn('visible'); await settle(); expect(standing()).toBe(1);
  lines = []; turn('visible'); await settle(); expect(standing()).toBe(0); // opened in another page
  await act(async () => { tree?.unmount(); });

  at('https://hq.example.test/app/automations/?rule=r1&embed=desktop');
  // An end from before this page was opened is on it. One that came later is not, and a page behind another one may not take it away.
  lines = [line({ key: 'exec-3' }), line({ key: 'exec-4', at: Date.now() + 60_000 })];
  const there = await open(PHONE, () => lines); await settle();
  expect(there.said.filter((one) => one.url.endsWith('/open')).map((one) => one.body)).toEqual([{ key: 'exec-3' }]);
  expect(standing()).toBe(1);
});
