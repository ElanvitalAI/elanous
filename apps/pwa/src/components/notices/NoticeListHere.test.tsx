// The list of notices inside the phone app: it opens only when the address asks for it, and it never says where the person is.
import { afterEach, expect, test } from 'bun:test';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { DaemonContext } from '@/components/providers/DaemonProvider';
import { setNotices } from '@/lib/notices';
import { NoticeListHere } from './NoticeCenter';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const kept = { window: globalThis.window, navigator: globalThis.navigator, document: globalThis.document, fetch: globalThis.fetch, HTMLElement: globalThis.HTMLElement };
class Box { tagName = 'BUTTON'; focus(): void {} contains(): boolean { return true; } }
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
let tree: ReactTestRenderer | undefined;
afterEach(async () => { await act(async () => { tree?.unmount(); setNotices({ open: false, items: [] }); }); tree = undefined; for (const [name, value] of Object.entries(kept)) put(name, value); });

async function open(search: string) {
  const asked: string[] = [], page = Object.assign(new EventTarget(), { visibilityState: 'visible', querySelector: () => null, querySelectorAll: () => [], activeElement: null });
  put('HTMLElement', Box); put('window', Object.assign(new EventTarget(), { HTMLElement: Box, location: { search, href: `https://hq.example.test/app/${search}` }, innerWidth: 400, localStorage: { getItem: () => null, setItem: () => undefined } }));
  put('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 17) Mobile', language: 'ko' }); put('document', page);
  put('fetch', async (url: string) => { asked.push(new URL(url).pathname); return Response.json({ waiting: 1, items: [{ key: 'q1', kind: 'owner_decision', name: '', n: 1, url: '/app/hq/', at: Date.now(), waits: true, over: false, answers: false }], settings: null }); });
  await act(async () => { tree = create(<DaemonContext.Provider value={{ config: { baseUrl: 'https://hq.example.test', token: 'phone-key' } } as never}><NoticeListHere /></DaemonContext.Provider>, { createNodeMock: () => new Box() }); });
  await act(async () => { await Bun.sleep(5); });
  return { asked, panel: tree!.root.findAll((one) => one.type === 'section' && one.props['data-el'] === 'notices.panel').length };
}

test('a page of the phone app without that address shows no list and asks nothing', async () => {
  expect(await open('?embed=desktop')).toEqual({ asked: [], panel: 0 });
});

test('a pressed notice leads to the list, which is asked for and nothing else is said', async () => {
  const { asked, panel } = await open('?notices=open&embed=desktop');
  expect(panel).toBe(1);
  expect([...new Set(asked)]).toEqual(['/v1/notices']);
});
